import os
import re
import uuid
import math
import zipfile
import io
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import List, Dict, Any, Optional, Callable, Tuple
import fitz  # PyMuPDF
import numpy as np
from PIL import Image, ImageFilter

from icanscan.paths import get_compress_cache_dir
from icanscan.doc_cache import DOCUMENT_HUB

logger = logging.getLogger(__name__)

COMPRESS_DIR = get_compress_cache_dir()

# In-memory registry of uploaded/compressed files during the session
COMPRESS_REGISTRY: Dict[str, Dict[str, Any]] = {}

# Controlled stepped ladder (always re-encoded from original_path -> zero JPEG generation loss)
STEP_LADDER: List[Tuple[int, int, int]] = [
    (2200, 82, 0),  # Step 1: Balanced Crisp (4:4:4 chroma, ~210 DPI)
    (1920, 76, 1),  # Step 2: -15..22% tighter (~180 DPI, 4:2:2 + subtle UnsharpMask)
    (1650, 69, 1),  # Step 3: Compact Readable (~155 DPI, 4:2:2 + subtle UnsharpMask)
    (1380, 61, 2),  # Step 4: Floor Readable (~130 DPI, 4:2:0 + subtle UnsharpMask)
]


def _fast_xref_stream_length(doc: fitz.Document, xref: int) -> int:
    """Reads raw stream byte length from the PDF XRef dictionary in O(1) without decoding pixels."""
    try:
        kind, val = doc.xref_get_key(xref, "Length")
        if kind == "int":
            return max(0, int(val))
        if kind == "xref":
            m = re.match(r"(\d+)", val or "")
            if m:
                k2, v2 = doc.xref_get_key(int(m.group(1)), "")
                if k2 == "int":
                    return max(0, int(v2))
        raw = doc.xref_stream_raw(xref)
        return len(raw) if raw else 0
    except Exception:
        return 0


def _decode_xref_pil_fast(doc: fitz.Document, xref: int, target_max_dim: int = 2400) -> Optional[Tuple[Image.Image, int]]:
    """
    Fast stream extractor & decoder supporting JPEG-2000 (/JPXDecode wavelet pyramid reduce)
    and JPEG (/DCTDecode draft) directly from raw XRef stream bytes without MuPDF's costly
    full-resolution intermediate PNG conversion. Falls back to doc.extract_image(xref).
    Returns (pil_image_rgb_or_L, orig_stream_len) or None.
    """
    try:
        flt = doc.xref_get_key(xref, "Filter")[1]
        if ("JPXDecode" in flt or "DCTDecode" in flt) and "Crypt" not in flt:
            raw = doc.xref_stream_raw(xref)
            if raw and len(raw) >= 16384:
                orig_len = len(raw)
                with Image.open(io.BytesIO(raw)) as im:
                    orig_w, orig_h = im.size
                    if im.format == "JPEG2000":
                        max_orig = max(orig_w, orig_h)
                        if max_orig >= target_max_dim * 4:
                            im.reduce = 2
                        elif max_orig >= int(target_max_dim * 2.1):
                            im.reduce = 1
                    elif im.format == "JPEG":
                        im.draft("RGB", (target_max_dim * 2, target_max_dim * 2))
                    im.load()
                    pil_copy = im.convert("RGB") if im.mode not in ("RGB", "L") else im.copy()
                return pil_copy, orig_len
    except Exception:
        pass

    base_img = doc.extract_image(xref)
    if not base_img or not base_img.get("image"):
        return None
    image_bytes = base_img["image"]
    if len(image_bytes) < 16384 or base_img.get("bpc") == 1:
        return None
    with Image.open(io.BytesIO(image_bytes)) as opened:
        pil_copy = opened.convert("RGB") if opened.mode not in ("RGB", "L") else opened.copy()
    return pil_copy, len(image_bytes)


def get_file_info(file_path: str, original_filename: str = "") -> Dict[str, Any]:
    """
    O(P + U) fast PDF metadata & physical floor inspection (~20 ms for 140+ MB / 280-page PDFs),
    backed by the cross-tab DOCUMENT_HUB O(1) cache.
    """
    if not os.path.exists(file_path):
        raise FileNotFoundError(f"File not found: {file_path}")

    abs_path = os.path.abspath(file_path)
    # Deduplicate if this exact file path is already loaded in COMPRESS_REGISTRY
    for existing in COMPRESS_REGISTRY.values():
        if os.path.abspath(existing["original_path"]) == abs_path:
            DOCUMENT_HUB.register_recent_file(abs_path, source_tab="compressor")
            return existing

    fast_meta = DOCUMENT_HUB.inspect_pdf_fast(abs_path, source_tab="compressor")
    size_bytes = fast_meta["size_bytes"]
    size_mb = fast_meta["size_mb"]
    estimated_min_mb = fast_meta["estimated_min_mb"]
    image_ratio_pct = fast_meta["image_ratio_pct"]
    page_count = fast_meta["page_count"]
    encrypted = fast_meta["encrypted"]

    default_target_mb = round(
        max(estimated_min_mb, min(size_mb * 0.95, size_mb * 0.65 if size_mb > 1.0 else size_mb * 0.75)),
        1,
    )

    file_id = uuid.uuid4().hex[:8]
    filename = original_filename or os.path.basename(abs_path)

    info = {
        "id": file_id,
        "token": fast_meta["token"],
        "filename": filename,
        "original_path": abs_path,
        "original_size_bytes": size_bytes,
        "original_size_mb": size_mb,
        "estimated_min_mb": estimated_min_mb,
        "default_target_mb": default_target_mb,
        "image_ratio_pct": image_ratio_pct,
        "exceeds_drive_25mb": size_mb > 25.0,
        "page_count": page_count,
        "encrypted": encrypted,
        "compressed_path": None,
        "compressed_size_bytes": None,
        "compressed_size_mb": None,
        "compression_step": 0,
        "max_compression_steps": len(STEP_LADDER),
        "last_mode": None,
        "target_mb_requested": None,
        "diagnostic_code": None,
        "diagnostic_params": None,
        "status": "ready",
    }
    COMPRESS_REGISTRY[file_id] = info
    return info


def remove_file(file_id: str) -> None:
    """Removes a file from COMPRESS_REGISTRY and deletes its temporary compressed copy from disk."""
    info = COMPRESS_REGISTRY.pop(file_id, None)
    if not info:
        return
    comp_path = info.get("compressed_path")
    if comp_path and os.path.exists(comp_path):
        try:
            os.remove(comp_path)
        except Exception as e:
            logger.warning(f"Failed deleting compressed file {comp_path}: {e}")


def _is_effectively_grayscale(pil_img: Image.Image) -> bool:
    if pil_img.mode == "L":
        return True
    if pil_img.mode != "RGB":
        return False
    small = pil_img.resize((64, 64), Image.Resampling.NEAREST)
    arr = np.asarray(small, dtype=np.int16)
    rg = np.abs(arr[:, :, 0] - arr[:, :, 1])
    rb = np.abs(arr[:, :, 0] - arr[:, :, 2])
    return bool(np.mean((rg <= 10) & (rb <= 10)) >= 0.98)


# ---------------------------------------------------------------------------
# IJG libjpeg Quantization Scale S(Q) & Joint Pareto Curve (DPI(theta), Q(theta))
# ---------------------------------------------------------------------------

def _ijg_scale_from_q(q: float) -> float:
    q_clamped = max(1.0, min(100.0, float(q)))
    if q_clamped < 50.0:
        return 5000.0 / q_clamped
    return max(1.0, 200.0 - 2.0 * q_clamped)


def _ijg_q_from_scale(scale_s: float) -> int:
    s = max(1.0, float(scale_s))
    if s > 100.0:
        q = 5000.0 / s
    else:
        q = (200.0 - s) / 2.0
    return int(round(max(45.0, min(94.0, q))))


def _theta_to_pareto_params(theta: float) -> Tuple[float, int, int]:
    t = max(0.0, min(1.0, float(theta)))
    s_0 = _ijg_scale_from_q(58)   # 84.0
    s_mid = _ijg_scale_from_q(78) # 44.0
    s_1 = _ijg_scale_from_q(90)   # 20.0

    if t <= 0.5:
        u = t / 0.5
        dpi = 115.0 + u * (185.0 - 115.0)
        s_val = s_0 + u * (s_mid - s_0)
    else:
        u = (t - 0.5) / 0.5
        dpi = 185.0 + u * (300.0 - 185.0)
        s_val = s_mid + u * (s_1 - s_mid)

    q = _ijg_q_from_scale(s_val)
    subsampling = 2 if t < 0.28 else (1 if t < 0.72 else 0)
    return dpi, q, subsampling


def _encode_pil_for_pdf(
    base_pil: Image.Image,
    is_gray: bool,
    max_w: int,
    max_h: int,
    jpg_quality: int,
    subsampling: int,
    sharpen_on_resize: bool = True,
) -> bytes:
    """Resizes (never upscaling) + converts grayscale + sharpens typography + encodes JPEG in RAM."""
    w, h = base_pil.size
    ratio = min(1.0, max_w / max(1, w), max_h / max(1, h))
    if ratio < 0.985:
        new_w = max(1, int(round(w * ratio)))
        new_h = max(1, int(round(h * ratio)))
        work = base_pil.resize((new_w, new_h), Image.Resampling.LANCZOS)
        if is_gray and work.mode != "L":
            work = work.convert("L")
        elif not is_gray and work.mode not in ("RGB", "L"):
            work = work.convert("RGB")
        if sharpen_on_resize:
            work = work.filter(ImageFilter.UnsharpMask(radius=0.8, percent=55, threshold=3))
    else:
        work = base_pil
        if is_gray and work.mode != "L":
            work = work.convert("L")
        elif not is_gray and work.mode not in ("RGB", "L"):
            work = work.convert("RGB")

    out_buf = io.BytesIO()
    q_clamped = max(48, min(95, int(jpg_quality)))
    save_kwargs: Dict[str, Any] = {"format": "JPEG", "quality": q_clamped, "optimize": True}
    if work.mode == "RGB":
        save_kwargs["subsampling"] = subsampling
    work.save(out_buf, **save_kwargs)
    return out_buf.getvalue()


def _transcode_raw_worker(args: Tuple[bytes, str, int, int, int, int, bool]) -> Optional[bytes]:
    """Multi-core worker: decodes raw JPX/DCT bytes in Pillow (GIL-released) and encodes target JPEG."""
    raw_bytes, fmt_hint, max_w, max_h, jpg_q, subs, sharpen = args
    try:
        pil_img = None
        with Image.open(io.BytesIO(raw_bytes)) as im:
            ow, oh = im.size
            target_dim = max(max_w, max_h)
            if im.format == "JPEG2000":
                max_orig = max(ow, oh)
                red = 2 if max_orig >= target_dim * 4 else (1 if max_orig >= int(target_dim * 2.1) else 0)
                if red > 0:
                    try:
                        im.reduce = red
                        im.load()
                        pil_img = im.convert("RGB") if im.mode not in ("RGB", "L") else im.copy()
                    except Exception:
                        pil_img = None
                if pil_img is None:
                    with Image.open(io.BytesIO(raw_bytes)) as im2:
                        im2.load()
                        pil_img = im2.convert("RGB") if im2.mode not in ("RGB", "L") else im2.copy()
            else:
                if im.format == "JPEG":
                    im.draft("RGB", (max_w * 2, max_h * 2))
                im.load()
                pil_img = im.convert("RGB") if im.mode not in ("RGB", "L") else im.copy()
        is_gray = _is_effectively_grayscale(pil_img)
        return _encode_pil_for_pdf(
            base_pil=pil_img,
            is_gray=is_gray,
            max_w=max_w,
            max_h=max_h,
            jpg_quality=jpg_q,
            subsampling=subs,
            sharpen_on_resize=sharpen,
        )
    except Exception:
        return None


def _collect_eligible_xrefs_fast(doc: fitz.Document) -> List[Dict[str, Any]]:
    """
    O(P + U) scan of eligible compressible image XObjects WITHOUT calling page.get_image_rects().
    Eliminates the 67-second fz_run_page bottleneck on 270+ page textbooks!
    """
    eligible: Dict[int, Dict[str, Any]] = {}
    for p_idx in range(len(doc)):
        page = doc[p_idx]
        pw = float(page.rect.width or 612.0)
        ph = float(page.rect.height or 792.0)
        imgs = page.get_images(full=False)
        n_on_page = max(1, len(imgs))
        area_scale = 1.0 if n_on_page == 1 else max(0.25, 1.0 / (n_on_page ** 0.5))
        w_pt = pw * area_scale
        h_pt = ph * area_scale

        for img_info in imgs:
            xref = img_info[0]
            smask = img_info[1] if len(img_info) > 1 else 0
            bpc = int(img_info[4] or 8)
            if (smask and smask > 0) or bpc == 1:
                continue
            if xref not in eligible:
                slen = _fast_xref_stream_length(doc, xref)
                if slen >= 16384:
                    flt = doc.xref_get_key(xref, "Filter")[1]
                    eligible[xref] = {
                        "xref": xref,
                        "orig_len": slen,
                        "w_pt": w_pt,
                        "h_pt": h_pt,
                        "page_idx": p_idx,
                        "filter": flt,
                    }
            else:
                if w_pt * h_pt > eligible[xref]["w_pt"] * eligible[xref]["h_pt"]:
                    eligible[xref]["w_pt"] = w_pt
                    eligible[xref]["h_pt"] = h_pt
    return list(eligible.values())


def _lossless_structural_pass(input_path: str, output_path: str) -> int:
    doc = fitz.open(input_path)
    if doc.needs_pass:
        doc.close()
        raise ValueError("El documento PDF está protegido con contraseña y no se puede comprimir.")
    try:
        try:
            doc.scrub(
                attached_files=False,
                clean_pages=True,
                embedded_files=False,
                hidden_text=False,
                javascript=False,
                metadata=False,
                redactions=False,
                redact_images=0,
                remove_links=False,
                reset_fields=False,
                reset_responses=False,
                thumbnails=True,
                xml_metadata=True,
            )
        except Exception:
            pass
        try:
            doc.subset_fonts()
        except Exception:
            pass
        doc.save(
            output_path,
            garbage=4,
            deflate=True,
            deflate_images=True,
            deflate_fonts=True,
            clean=True,
        )
    finally:
        doc.close()

    if not os.path.exists(output_path):
        raise RuntimeError("Output file was not generated by PyMuPDF")
    return os.path.getsize(output_path)


def _compress_pass(
    input_path: str,
    output_path: str,
    jpg_quality: int,
    max_dimension: int,
    subsampling: int = 0,
    sharpen_on_resize: bool = True,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> int:
    """
    Multi-core accelerated image-recompression + structural cleanup pass:
    Processes batches of 16 images in parallel across CPU threads (GIL-free Pillow/OpenJPEG/libjpeg-turbo),
    cutting 270-page PDF compression time by 3x-5x while keeping per-batch cancellation instant!
    """
    doc = fitz.open(input_path)
    if doc.needs_pass:
        doc.close()
        raise ValueError("El documento PDF está protegido con contraseña y no se puede comprimir.")

    try:
        try:
            doc.subset_fonts()
        except Exception:
            pass

        items = sorted(_collect_eligible_xrefs_fast(doc), key=lambda x: (x["page_idx"], x["xref"]))
        total_imgs = max(1, len(items))
        total_pages = max(1, len(doc))
        workers = min(4, max(1, os.cpu_count() or 2))
        batch_size = 16

        with ThreadPoolExecutor(max_workers=workers) as pool:
            for b_start in range(0, len(items), batch_size):
                batch = items[b_start : b_start + batch_size]
                if progress_cb:
                    p_num = batch[0]["page_idx"] + 1
                    progress_cb(
                        b_start,
                        total_imgs + 4,
                        f"Optimizando páginas ~{p_num}/{total_pages} ({b_start + 1}/{total_imgs} imágenes)",
                    )

                # Extract raw streams on main thread (fast metadata/memcpy, <2 ms per batch)
                parallel_jobs = []
                parallel_meta = []
                fallback_meta = []
                for it in batch:
                    flt = it["filter"]
                    if ("JPXDecode" in flt or "DCTDecode" in flt) and "Crypt" not in flt:
                        raw_b = doc.xref_stream_raw(it["xref"])
                        if raw_b:
                            parallel_jobs.append((raw_b, flt, max_dimension, max_dimension, jpg_quality, subsampling, sharpen_on_resize))
                            parallel_meta.append((it, len(raw_b)))
                            continue
                    fallback_meta.append(it)

                if parallel_jobs:
                    encoded_list = list(pool.map(_transcode_raw_worker, parallel_jobs))
                    for (it, orig_len), comp_bytes in zip(parallel_meta, encoded_list):
                        if comp_bytes and len(comp_bytes) < int(orig_len * 0.96):
                            doc[it["page_idx"]].replace_image(it["xref"], stream=comp_bytes)

                for it in fallback_meta:
                    try:
                        dec = _decode_xref_pil_fast(doc, it["xref"], target_max_dim=max_dimension)
                        if not dec:
                            continue
                        pil_img, orig_len = dec
                        comp_bytes = _encode_pil_for_pdf(
                            base_pil=pil_img,
                            is_gray=_is_effectively_grayscale(pil_img),
                            max_w=max_dimension,
                            max_h=max_dimension,
                            jpg_quality=jpg_quality,
                            subsampling=subsampling,
                            sharpen_on_resize=sharpen_on_resize,
                        )
                        if len(comp_bytes) < int(orig_len * 0.96):
                            doc[it["page_idx"]].replace_image(it["xref"], stream=comp_bytes)
                    except Exception as img_err:
                        logger.warning(f"Could not recompress xref {it['xref']}: {img_err}")

        if progress_cb:
            progress_cb(total_imgs + 1, total_imgs + 4, "Empaquetando y limpiando objetos PDF...")
        doc.save(
            output_path,
            garbage=4,
            deflate=True,
            deflate_images=True,
            deflate_fonts=True,
            clean=True,
        )
        if progress_cb:
            progress_cb(total_imgs + 4, total_imgs + 4, "Completado")
    finally:
        doc.close()

    if not os.path.exists(output_path):
        raise RuntimeError("Output file was not generated by PyMuPDF")
    return os.path.getsize(output_path)


def _compress_target_mb_engine(
    input_path: str,
    output_path: str,
    target_bytes: int,
    image_ratio_pct: float = 0.0,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[int, Optional[str]]:
    """
    O(P + U/C) Hybrid Rate-Controlled PDF Compression Engine:
      - Skips redundant full-file lossless disk rewrite upfront when image_ratio_pct >= 92%
        and file is far larger than target_bytes (saves writing 140 MB twice!).
      - Uses O(P + U) XRef collection (zero page.get_image_rects calls -> saves 67s on 273-page books).
      - Uses Stratified Pilot Sampling (k <= 8 images) + Secant search in RAM.
      - Uses Multi-core batch transcoding (16 images per batch across 4 threads) with live budget feedback!
    """
    orig_file_bytes = os.path.getsize(input_path)
    lossless_tmp = f"{output_path}.lossless.tmp"
    skip_upfront_lossless_write = (image_ratio_pct >= 92.0 and orig_file_bytes > int(target_bytes * 1.12))

    try:
        if not skip_upfront_lossless_write:
            if progress_cb:
                progress_cb(3, 100, "Paso 1/3: Limpieza estructural sin pérdida...")
            base_bytes = _lossless_structural_pass(input_path, lossless_tmp)
            if base_bytes <= target_bytes:
                os.replace(lossless_tmp, output_path)
                if progress_cb:
                    progress_cb(100, 100, "Objetivo alcanzado sin pérdida de calidad")
                return base_bytes, "target_met_lossless"
            working_source = lossless_tmp
        else:
            if progress_cb:
                progress_cb(4, 100, "Paso 1/3: Mapeando flujos de imagen en O(P)...")
            base_bytes = orig_file_bytes
            working_source = input_path

        doc = fitz.open(working_source)
        try:
            try:
                doc.subset_fonts()
            except Exception:
                pass

            total_pages = max(1, len(doc))
            eligible_list = _collect_eligible_xrefs_fast(doc)
            if not eligible_list:
                doc.close()
                if working_source == lossless_tmp:
                    os.replace(lossless_tmp, output_path)
                    return base_bytes, "no_compressible_images"
                comp_b = _lossless_structural_pass(input_path, output_path)
                return comp_b, "no_compressible_images"

            items_by_weight = sorted(eligible_list, key=lambda x: x["orig_len"], reverse=True)
            total_img_bytes = sum(it["orig_len"] for it in items_by_weight)
            fixed_bytes = int(max(0, base_bytes - total_img_bytes) * (0.88 if skip_upfront_lossless_write else 1.0))

            desired_total = int(target_bytes * 0.95)
            img_budget = max(int(total_img_bytes * 0.03), desired_total - fixed_bytes)

            if progress_cb:
                progress_cb(12, 100, "Paso 2/3: Calibración piloto en memoria (Secante)...")

            # Stratified Pilot Sample of k <= 8 images
            n_imgs = len(items_by_weight)
            k_pilot = min(8, n_imgs)
            if k_pilot == n_imgs:
                pilot_indices = list(range(n_imgs))
            else:
                pilot_indices = sorted(
                    list({int(round(j * (n_imgs - 1) / max(1, k_pilot - 1))) for j in range(k_pilot)})
                )

            pilot_decoded: List[Dict[str, Any]] = []
            for idx in pilot_indices:
                meta = items_by_weight[idx]
                dec = _decode_xref_pil_fast(doc, meta["xref"], target_max_dim=2500)
                if not dec:
                    continue
                pil_copy, orig_len = dec
                pilot_decoded.append({
                    "pil": pil_copy,
                    "is_gray": _is_effectively_grayscale(pil_copy),
                    "orig_len": orig_len,
                    "w_pt": meta["w_pt"],
                    "h_pt": meta["h_pt"],
                })

            theta_star = 0.5
            if pilot_decoded:
                pilot_orig_sum = max(1, sum(p["orig_len"] for p in pilot_decoded))
                proj_factor = total_img_bytes / float(pilot_orig_sum)
                eval_cache: Dict[float, float] = {}

                def _predict_total_bytes(theta_val: float) -> float:
                    t_key = round(max(0.0, min(1.0, theta_val)), 4)
                    if t_key in eval_cache:
                        return eval_cache[t_key]
                    dpi_t, q_t, subs_t = _theta_to_pareto_params(t_key)
                    pilot_new_sum = 0
                    for p_item in pilot_decoded:
                        mw = max(64, int(round((p_item["w_pt"] / 72.0) * dpi_t)))
                        mh = max(64, int(round((p_item["h_pt"] / 72.0) * dpi_t)))
                        enc = _encode_pil_for_pdf(
                            base_pil=p_item["pil"],
                            is_gray=p_item["is_gray"],
                            max_w=mw,
                            max_h=mh,
                            jpg_quality=q_t,
                            subsampling=subs_t,
                        )
                        pilot_new_sum += min(p_item["orig_len"], len(enc))
                    projected = float(fixed_bytes) + proj_factor * float(pilot_new_sum)
                    eval_cache[t_key] = projected
                    return projected

                ratio_needed = max(0.03, min(0.98, img_budget / float(max(1, total_img_bytes))))
                t0 = max(0.0, min(1.0, math.pow(ratio_needed, 0.42)))
                b0 = _predict_total_bytes(t0)

                if b0 > desired_total and t0 <= 0.03:
                    theta_star = 0.0
                else:
                    t1 = max(0.0, t0 - 0.28) if b0 > desired_total else min(1.0, t0 + 0.24)
                    if abs(t1 - t0) < 0.04:
                        t1 = 0.0 if t0 > 0.5 else 1.0
                    b1 = _predict_total_bytes(t1)

                    best_t = t1 if abs(b1 - desired_total) < abs(b0 - desired_total) else t0
                    for _ in range(2):
                        if abs(b1 - desired_total) <= target_bytes * 0.022 and b1 <= target_bytes * 0.985:
                            best_t = t1
                            break
                        denom = b1 - b0
                        if abs(denom) < 1024.0:
                            break
                        t_next = max(0.0, min(1.0, t1 + (desired_total - b1) * (t1 - t0) / denom))
                        b_next = _predict_total_bytes(t_next)
                        t0, b0 = t1, b1
                        t1, b1 = t_next, b_next
                        if b_next <= target_bytes * 0.99:
                            best_t = t_next
                        elif abs(b_next - desired_total) < abs(_predict_total_bytes(best_t) - desired_total):
                            best_t = t_next

                    if _predict_total_bytes(best_t) > target_bytes * 0.985 and best_t > 0.0:
                        best_t = max(0.0, best_t - 0.12)
                    theta_star = best_t

                pilot_decoded.clear()

            base_dpi, base_q, base_subs = _theta_to_pareto_params(theta_star)
            logger.info(
                f"Target MB Pilot Calibration -> theta*={theta_star:.3f} (DPI={base_dpi:.0f}, Q={base_q}, subs={base_subs})"
            )

            # Step 3: Multi-core Batched Pass (16 images per batch across CPU threads) + Live Budget Feedback!
            items_page_order = sorted(eligible_list, key=lambda x: (x["page_idx"], x["xref"]))
            cum_orig = 0
            cum_new = 0
            delta_q = 0
            dpi_mult = 1.0
            n_total_imgs = len(items_page_order)
            workers = min(4, max(1, os.cpu_count() or 2))
            batch_size = 16

            with ThreadPoolExecutor(max_workers=workers) as pool:
                for b_start in range(0, n_total_imgs, batch_size):
                    batch = items_page_order[b_start : b_start + batch_size]
                    if progress_cb:
                        pct = 20 + int((b_start / max(1, n_total_imgs)) * 72)
                        progress_cb(
                            pct,
                            100,
                            f"Paso 3/3: Optimizando páginas ~{batch[0]['page_idx'] + 1}/{total_pages} ({b_start + 1}/{n_total_imgs})",
                        )

                    eff_dpi = max(110.0, min(320.0, base_dpi * dpi_mult))
                    eff_q = max(52, min(92, base_q + delta_q))
                    eff_subs = 2 if eff_q < 64 else base_subs

                    parallel_jobs = []
                    parallel_meta = []
                    fallback_items = []
                    for item in batch:
                        flt = item["filter"]
                        max_w = max(64, int(round((item["w_pt"] / 72.0) * eff_dpi)))
                        max_h = max(64, int(round((item["h_pt"] / 72.0) * eff_dpi)))
                        if ("JPXDecode" in flt or "DCTDecode" in flt) and "Crypt" not in flt:
                            raw_b = doc.xref_stream_raw(item["xref"])
                            if raw_b:
                                parallel_jobs.append((raw_b, flt, max_w, max_h, eff_q, eff_subs, True))
                                parallel_meta.append((item, len(raw_b)))
                                continue
                        fallback_items.append((item, max_w, max_h))

                    if parallel_jobs:
                        encoded_results = list(pool.map(_transcode_raw_worker, parallel_jobs))
                        for (item, orig_len), new_bytes in zip(parallel_meta, encoded_results):
                            if new_bytes and len(new_bytes) < int(orig_len * 0.97):
                                doc[item["page_idx"]].replace_image(item["xref"], stream=new_bytes)
                                cum_new += len(new_bytes)
                            else:
                                cum_new += orig_len
                            cum_orig += orig_len

                    for item, max_w, max_h in fallback_items:
                        try:
                            dec = _decode_xref_pil_fast(doc, item["xref"], target_max_dim=max(max_w, max_h))
                            if not dec:
                                continue
                            pil_img, orig_len = dec
                            new_bytes = _encode_pil_for_pdf(
                                base_pil=pil_img,
                                is_gray=_is_effectively_grayscale(pil_img),
                                max_w=max_w,
                                max_h=max_h,
                                jpg_quality=eff_q,
                                subsampling=eff_subs,
                            )
                            if len(new_bytes) < int(orig_len * 0.97):
                                doc[item["page_idx"]].replace_image(item["xref"], stream=new_bytes)
                                cum_new += len(new_bytes)
                            else:
                                cum_new += orig_len
                            cum_orig += orig_len
                        except Exception as img_err:
                            logger.warning(f"Target MB skipped xref {item['xref']}: {img_err}")

                    # Update live proportional budget feedback after each batch
                    if cum_orig >= total_img_bytes * 0.10:
                        expected_spent = img_budget * (cum_orig / float(total_img_bytes))
                        drift = (cum_new - expected_spent) / max(1.0, expected_spent)
                        delta_q = int(round(max(-8.0, min(4.0, -drift * 18.0))))
                        dpi_mult = max(0.84, min(1.06, 1.0 - drift * 0.22))

            if progress_cb:
                progress_cb(94, 100, "Empaquetando PDF optimizado...")

            doc.save(
                output_path,
                garbage=4 if skip_upfront_lossless_write else 3,
                deflate=True,
                deflate_images=True,
                deflate_fonts=True,
                clean=True,
            )
        finally:
            doc.close()

        comp_bytes = os.path.getsize(output_path)

        if comp_bytes > target_bytes and theta_star > 0.04:
            tighter_theta = max(0.0, theta_star - 0.24)
            t_dpi, t_q, t_subs = _theta_to_pareto_params(tighter_theta)
            max_dim_fallback = max(1250, int(round(11.0 * t_dpi)))
            comp_bytes = _compress_pass(
                input_path,
                output_path,
                jpg_quality=t_q,
                max_dimension=max_dim_fallback,
                subsampling=t_subs,
            )

        if progress_cb:
            progress_cb(100, 100, "Completado")

        diag = "target_floor_reached" if comp_bytes > target_bytes else None
        return comp_bytes, diag
    finally:
        if os.path.exists(lossless_tmp):
            try:
                os.remove(lossless_tmp)
            except Exception:
                pass


def compress_pdf(
    file_id: str,
    mode: str = "drive_25mb",
    target_mb: Optional[float] = None,
    step_down: bool = False,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Dict[str, Any]:
    if file_id not in COMPRESS_REGISTRY:
        raise KeyError(f"File ID {file_id} not found in registry")

    info = COMPRESS_REGISTRY[file_id]
    input_path = info["original_path"]
    if not os.path.exists(input_path):
        raise FileNotFoundError("Original PDF file missing on disk")

    orig_bytes = int(info["original_size_bytes"])
    orig_mb = float(info["original_size_mb"])
    min_mb = float(info.get("estimated_min_mb") or 0.15)
    img_pct = float(info.get("image_ratio_pct") or 0.0)

    compressed_filename = f"{info['id']}_compressed_{info['filename']}"
    output_path = os.path.join(COMPRESS_DIR, compressed_filename)
    tmp_output_path = f"{output_path}.part"
    prev_status = "compressed" if info.get("compressed_path") or info.get("status") == "compressed" else "ready"

    logger.info(f"Compressing {info['filename']} (Mode: {mode}, target_mb={target_mb}, step_down={step_down})...")
    info["status"] = "compressing"
    info["diagnostic_code"] = None
    info["diagnostic_params"] = None

    try:
        applied_step = info.get("compression_step", 0)

        if step_down:
            next_step = min(len(STEP_LADDER), max(2, applied_step + 1))
            max_dim, q_val, subs = STEP_LADDER[next_step - 1]
            comp_bytes = _compress_pass(
                input_path,
                tmp_output_path,
                jpg_quality=q_val,
                max_dimension=max_dim,
                subsampling=subs,
                progress_cb=progress_cb,
            )
            applied_step = next_step
            info["last_mode"] = "step_down"

        elif mode == "lossless":
            if progress_cb:
                progress_cb(10, 100, "Purgando metadatos, miniaturas y fuentes duplicadas...")
            comp_bytes = _lossless_structural_pass(input_path, tmp_output_path)
            if progress_cb:
                progress_cb(100, 100, "Completado")
            applied_step = 0
            info["last_mode"] = "lossless"

            if comp_bytes >= int(orig_bytes * 0.995):
                if os.path.exists(tmp_output_path):
                    os.remove(tmp_output_path)
                if info.get("compressed_path") and os.path.exists(info["compressed_path"]):
                    try:
                        os.remove(info["compressed_path"])
                    except Exception:
                        pass
                info["compressed_path"] = None
                info["compressed_size_bytes"] = orig_bytes
                info["compressed_size_mb"] = orig_mb
                info["compression_step"] = 0
                info["diagnostic_code"] = "lossless_already_optimal"
                info["diagnostic_params"] = {"img_pct": img_pct or 95}
                info["status"] = "compressed"
                return info

        elif mode == "target_mb":
            raw_req = float(target_mb) if target_mb is not None else round(orig_mb * 0.65, 2)
            max_allowed = round(max(min_mb, orig_mb * 0.99), 2)
            was_clamped_low = raw_req < min_mb
            clamped_mb = max(min_mb, min(raw_req, max_allowed))
            info["target_mb_requested"] = round(clamped_mb, 2)

            target_bytes = int(clamped_mb * 1024 * 1024)
            comp_bytes, engine_diag = _compress_target_mb_engine(
                input_path=input_path,
                output_path=tmp_output_path,
                target_bytes=target_bytes,
                image_ratio_pct=img_pct,
                progress_cb=progress_cb,
            )
            applied_step = 1
            info["last_mode"] = "target_mb"
            if was_clamped_low:
                info["diagnostic_code"] = "target_clamped_to_floor"
                info["diagnostic_params"] = {"min_mb": min_mb}
            elif engine_diag:
                info["diagnostic_code"] = engine_diag
                info["diagnostic_params"] = {"min_mb": min_mb, "target_mb": round(clamped_mb, 2)}

        elif mode == "medium":
            max_dim, q_val, subs = STEP_LADDER[0]
            comp_bytes = _compress_pass(
                input_path,
                tmp_output_path,
                jpg_quality=q_val,
                max_dimension=max_dim,
                subsampling=subs,
                progress_cb=progress_cb,
            )
            applied_step = 1
            info["last_mode"] = "medium"

        elif mode == "extreme":
            max_dim, q_val, subs = STEP_LADDER[2]
            comp_bytes = _compress_pass(
                input_path,
                tmp_output_path,
                jpg_quality=q_val,
                max_dimension=max_dim,
                subsampling=subs,
                progress_cb=progress_cb,
            )
            applied_step = 3
            info["last_mode"] = "extreme"

        else:
            info["last_mode"] = "drive_25mb"
            if orig_mb > 25.0:
                drive_target_bytes = int(max(min_mb, 24.4) * 1024 * 1024)
                comp_bytes, engine_diag = _compress_target_mb_engine(
                    input_path=input_path,
                    output_path=tmp_output_path,
                    target_bytes=drive_target_bytes,
                    image_ratio_pct=img_pct,
                    progress_cb=progress_cb,
                )
                applied_step = 2
                if engine_diag:
                    info["diagnostic_code"] = engine_diag
                    info["diagnostic_params"] = {"min_mb": min_mb, "target_mb": 24.4}
            else:
                if progress_cb:
                    progress_cb(5, 100, "Análisis estructural sin pérdida...")
                comp_bytes = _lossless_structural_pass(input_path, tmp_output_path)
                if comp_bytes > int(orig_bytes * 0.94):
                    comp_bytes = _compress_pass(
                        input_path,
                        tmp_output_path,
                        jpg_quality=84,
                        max_dimension=2400,
                        subsampling=0,
                        progress_cb=progress_cb,
                    )
                applied_step = 1

        if comp_bytes >= orig_bytes:
            if os.path.exists(tmp_output_path):
                os.remove(tmp_output_path)
            info["compressed_path"] = None
            info["compressed_size_bytes"] = orig_bytes
            info["compressed_size_mb"] = orig_mb
            info["compression_step"] = applied_step
            if not info["diagnostic_code"]:
                info["diagnostic_code"] = "already_compact"
                info["diagnostic_params"] = {"img_pct": img_pct}
            info["status"] = "compressed"
            return info

        os.replace(tmp_output_path, output_path)
        comp_mb = round(comp_bytes / (1024 * 1024), 2)
        info["compressed_path"] = output_path
        info["compressed_size_bytes"] = comp_bytes
        info["compressed_size_mb"] = comp_mb
        info["compression_step"] = applied_step
        info["status"] = "compressed"
        # Register compressed output in recent files hub too if user wants to inspect/diff it!
        logger.info(f"Compressed {info['filename']}: {orig_mb} MB -> {comp_mb} MB (step={applied_step})")
        return info

    except BaseException as e:
        if os.path.exists(tmp_output_path):
            try:
                os.remove(tmp_output_path)
            except Exception:
                pass
        if e.__class__.__name__ == "JobCancelledError":
            info["status"] = prev_status
            raise
        logger.error(f"Compression failed for {info['filename']}: {e}", exc_info=True)
        info["status"] = "error"
        raise


def create_zip_archive(file_ids: List[str], archive_name: str = "Documentos_Comprimidos.zip") -> str:
    if not file_ids:
        raise ValueError("No file IDs provided for ZIP creation")

    zip_path = os.path.join(COMPRESS_DIR, archive_name)
    used_names = set()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for fid in file_ids:
            if fid in COMPRESS_REGISTRY:
                info = COMPRESS_REGISTRY[fid]
                target_file = info.get("compressed_path") or info.get("original_path")
                if target_file and os.path.exists(target_file):
                    arcname = f"comprimido_{info['filename']}" if info.get("compressed_path") else info["filename"]
                    if arcname in used_names:
                        stem, ext = os.path.splitext(arcname)
                        arcname = f"{stem}_{fid}{ext}"
                    used_names.add(arcname)
                    zf.write(target_file, arcname)

    if os.path.exists(zip_path):
        return zip_path
    raise RuntimeError("Failed to generate ZIP archive")

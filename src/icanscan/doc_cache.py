"""
Unified Cross-Tab Workspace Document Hub & O(1) Fingerprint Cache.

Eliminates redundant disk reads, structural PDF inspections, page thumbnail renders,
and text extractions when the user reuses the same file across Drive Compression,
PDF Tools, Diff Studio, and the Scanning Table.
"""

import os
import io
import sys
import time
import shutil
import ctypes
import hashlib
import logging
import threading
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
from PIL import Image

from icanscan.paths import get_scans_cache_dir

logger = logging.getLogger(__name__)


def _detect_system_ram_gb() -> float:
    """Detects total physical system RAM in GiB using Win32 GlobalMemoryStatusEx (0 external dependencies)."""
    if sys.platform == "win32":
        try:
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024.0 ** 3), 1)
        except Exception:
            pass
    return 16.0


def _compute_hardware_cache_budget() -> Dict[str, Any]:
    """
    Derives hardware-normalized 3-tier session cache limits (File Count + Python RAM MB + Disk Thumbs MB)
    calibrated against mainstream consumer/office Windows hardware distributions (8 GB / 16 GB / 32 GB+ RAM):
      - <= 9.5 GB RAM (8 GB Office/Student tier): 12 session files, 64 MB RAM cache, 150 MB disk thumbs
      - <= 24.0 GB RAM (16 GB Mainstream tier):   20 session files, 128 MB RAM cache, 300 MB disk thumbs
      - >  24.0 GB RAM (32 GB+ Workstation tier): 30 session files, 256 MB RAM cache, 500 MB disk thumbs
    """
    ram_gb = _detect_system_ram_gb()
    if ram_gb <= 9.5:
        return {
            "ram_gb": ram_gb,
            "tier": "8gb_light",
            "max_recent": 12,
            "max_meta_cache": 16,
            "max_diff_side_cache": 6,
            "max_ram_mb": 64.0,
            "max_disk_thumbs_mb": 150.0,
        }
    if ram_gb <= 24.0:
        return {
            "ram_gb": ram_gb,
            "tier": "16gb_standard",
            "max_recent": 20,
            "max_meta_cache": 32,
            "max_diff_side_cache": 10,
            "max_ram_mb": 128.0,
            "max_disk_thumbs_mb": 300.0,
        }
    return {
        "ram_gb": ram_gb,
        "tier": "32gb_pro",
        "max_recent": 30,
        "max_meta_cache": 48,
        "max_diff_side_cache": 16,
        "max_ram_mb": 256.0,
        "max_disk_thumbs_mb": 500.0,
    }


def _estimate_payload_bytes(obj: Any) -> int:
    """Fast O(1)/bounded memory footprint heuristic for cached metadata and parsed Diff sides."""
    if obj is None:
        return 0
    if isinstance(obj, (bytes, bytearray)):
        return len(obj)
    if isinstance(obj, str):
        return len(obj) * 2 + 48
    if isinstance(obj, dict):
        total = 240
        lines = obj.get("lines")
        if isinstance(lines, list):
            # Sample up to 64 lines to keep estimation O(1) even on 20,000-line books
            n = len(lines)
            if n > 0:
                step = max(1, n // 64)
                sample = lines[::step][:64]
                avg_len = sum(len(s) if isinstance(s, str) else 32 for s in sample) / max(1, len(sample))
                total += int(n * (avg_len * 2 + 64))
        raw_t = obj.get("raw_text")
        if isinstance(raw_t, str):
            total += len(raw_t) * 2
        pdims = obj.get("page_dims")
        if isinstance(pdims, list):
            total += len(pdims) * 72
        imgs = obj.get("line_images")
        if isinstance(imgs, dict):
            total += len(imgs) * 512
        return total
    return 256


def _get_shared_thumbs_dir() -> str:
    d = os.path.join(get_scans_cache_dir(), "shared_thumbs")
    os.makedirs(d, exist_ok=True)
    return d


class WorkspaceDocumentHub:
    """
    Thread-safe O(1) session registry keyed by deterministic file fingerprint
    (abspath + byte_size + mtime_ns -> 16-char token) with hardware-normalized LRU budgets.
    """

    def __init__(self) -> None:
        budget = _compute_hardware_cache_budget()
        self.system_ram_gb: float = budget["ram_gb"]
        self.hardware_tier: str = budget["tier"]
        self.MAX_RECENT: int = budget["max_recent"]
        self.MAX_META_CACHE: int = budget["max_meta_cache"]
        self.MAX_DIFF_SIDE_CACHE: int = budget["max_diff_side_cache"]
        self.MAX_RAM_BYTES: int = int(budget["max_ram_mb"] * 1024 * 1024)
        self.MAX_DISK_THUMBS_BYTES: int = int(budget["max_disk_thumbs_mb"] * 1024 * 1024)

        self._lock = threading.Lock()
        self._token_to_path: Dict[str, str] = {}
        self._recent_files: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
        self._pdf_inspection_cache: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
        self._diff_side_cache: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
        self._entry_ram_bytes: Dict[str, int] = {}
        self._total_ram_bytes: int = 0
        self._writes_since_disk_prune: int = 0
        # Per-(token, page_or_xref) locks so concurrent browser<img> requests for the same page render once
        self._render_locks: Dict[str, threading.Lock] = {}

    def compute_token(self, file_path: str) -> Tuple[str, os.stat_result, str]:
        abs_p = os.path.abspath(file_path)
        st = os.stat(abs_p)
        sig = f"{abs_p}|{st.st_size}|{st.st_mtime_ns}"
        token = hashlib.sha256(sig.encode("utf-8", errors="ignore")).hexdigest()[:16]
        with self._lock:
            self._token_to_path[token] = abs_p
        return token, st, abs_p

    def resolve_token_path(self, token: str) -> Optional[str]:
        with self._lock:
            p = self._token_to_path.get(token)
        if p and os.path.exists(p):
            return p
        return None

    def register_recent_file(
        self,
        file_path: str,
        source_tab: str = "workspace",
        display_name: Optional[str] = None,
        extra_meta: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        if not file_path or not os.path.exists(file_path):
            return None
        try:
            token, st, abs_p = self.compute_token(file_path)
            fname = display_name or os.path.basename(abs_p)
            ext = os.path.splitext(fname)[1].lower().lstrip(".")
            size_mb = round(st.st_size / (1024.0 * 1024.0), 2)

            entry: Dict[str, Any] = {
                "token": token,
                "path": abs_p,
                "filename": fname,
                "ext": ext,
                "size_bytes": st.st_size,
                "size_mb": size_mb,
                "source_tab": source_tab,
                "updated_at": time.time(),
            }
            if extra_meta:
                entry.update(extra_meta)

            # Attach cached PDF metadata in O(1) if already inspected
            with self._lock:
                cached_pdf = self._pdf_inspection_cache.get(token)
                if cached_pdf:
                    entry.setdefault("page_count", cached_pdf.get("page_count"))
                    entry.setdefault("estimated_min_mb", cached_pdf.get("estimated_min_mb"))

                # Keep existing page_count if previously registered
                prev = self._recent_files.get(token)
                if prev:
                    for k in ("page_count", "estimated_min_mb", "image_ratio_pct"):
                        if k in prev and entry.get(k) is None:
                            entry[k] = prev[k]

                self._recent_files[token] = entry
                self._recent_files.move_to_end(token)
                while len(self._recent_files) > self.MAX_RECENT:
                    self._recent_files.popitem(last=False)
            return entry
        except Exception as ex:
            logger.warning(f"Could not register recent file {file_path}: {ex}")
            return None

    def list_recent_files(self) -> List[Dict[str, Any]]:
        with self._lock:
            items = list(self._recent_files.values())
        valid = [it for it in reversed(items) if os.path.exists(it["path"])]
        return valid

    def inspect_pdf_fast(self, file_path: str, source_tab: str = "workspace") -> Dict[str, Any]:
        """
        O(P + U) ultra-fast PDF structural & readability-floor inspection (~15-30 ms even on 150 MB / 300-page PDFs).
        Never calls page.get_image_rects() (which triggers MuPDF's slow fz_run_page pixel stream decoder).
        Cached in O(1) across all tabs!
        """
        token, st, abs_p = self.compute_token(file_path)
        with self._lock:
            if token in self._pdf_inspection_cache:
                self._pdf_inspection_cache.move_to_end(token)
                hit = dict(self._pdf_inspection_cache[token])
                return hit

        size_bytes = st.st_size
        size_mb = round(size_bytes / (1024.0 * 1024.0), 2)
        page_count = 0
        encrypted = False
        estimated_min_mb = round(max(0.10, size_mb * 0.25), 2)
        image_ratio_pct = 0.0
        page_dims: List[Tuple[int, int]] = []

        doc = fitz.open(abs_p)
        try:
            encrypted = bool(doc.needs_pass)
            if not encrypted:
                page_count = len(doc)
                # Map unique image xref -> (w_px, h_px, bpc, cs_name, est_w_pt, est_h_pt)
                seen_xrefs: Dict[int, Tuple[int, int, int, str, float, float]] = {}

                for page in doc:
                    pw = float(page.rect.width or 612.0)
                    ph = float(page.rect.height or 792.0)
                    page_dims.append((int(round(pw)), int(round(ph))))
                    try:
                        imgs = page.get_images(full=False)
                    except Exception:
                        continue
                    n_on_page = max(1, len(imgs))
                    area_scale = 1.0 if n_on_page == 1 else max(0.25, 1.0 / (n_on_page ** 0.5))
                    est_w_pt = pw * area_scale
                    est_h_pt = ph * area_scale

                    for img_info in imgs:
                        xref = img_info[0]
                        if xref in seen_xrefs:
                            old = seen_xrefs[xref]
                            if est_w_pt * est_h_pt > old[4] * old[5]:
                                seen_xrefs[xref] = (old[0], old[1], old[2], old[3], est_w_pt, est_h_pt)
                            continue
                        w_px = int(img_info[2] or 0)
                        h_px = int(img_info[3] or 0)
                        bpc = int(img_info[4] or 8)
                        cs_name = str(img_info[5] or "DeviceRGB")
                        seen_xrefs[xref] = (w_px, h_px, bpc, cs_name, est_w_pt, est_h_pt)

                total_img_bytes = 0
                min_img_bytes = 0.0
                for xref, (w_px, h_px, bpc, cs_name, w_pt, h_pt) in seen_xrefs.items():
                    b_orig = 0
                    try:
                        kind, val = doc.xref_get_key(xref, "Length")
                        if kind == "int":
                            b_orig = max(0, int(val))
                        else:
                            raw = doc.xref_stream_raw(xref)
                            b_orig = len(raw) if raw else 0
                    except Exception:
                        b_orig = 0

                    total_img_bytes += b_orig
                    if b_orig <= 0 or w_px <= 0 or h_px <= 0:
                        continue
                    if bpc == 1 or b_orig < 16384:
                        min_img_bytes += float(b_orig)
                        continue

                    w_min = min(float(w_px), max(32.0, (w_pt / 72.0) * 115.0))
                    h_min = min(float(h_px), max(32.0, (h_pt / 72.0) * 115.0))
                    is_gray = "gray" in cs_name.lower()
                    bpp_floor = 0.22 if is_gray else 0.35
                    min_img_bytes += min(float(b_orig), (w_min * h_min * bpp_floor) / 8.0)

                total_img_bytes = min(size_bytes, total_img_bytes)
                fixed_bytes = max(0, size_bytes - total_img_bytes)
                est_min_bytes = 0.80 * fixed_bytes + min_img_bytes
                raw_min_mb = est_min_bytes / (1024.0 * 1024.0)
                estimated_min_mb = round(max(0.10, min(raw_min_mb, max(0.10, size_mb * 0.96))), 2)
                if size_mb <= 0.15:
                    estimated_min_mb = round(max(0.05, size_mb * 0.90), 2)
                image_ratio_pct = round((total_img_bytes / max(1, size_bytes)) * 100.0, 1)
        finally:
            doc.close()

        result = {
            "token": token,
            "path": abs_p,
            "filename": os.path.basename(abs_p),
            "size_bytes": size_bytes,
            "size_mb": size_mb,
            "page_count": page_count,
            "encrypted": encrypted,
            "estimated_min_mb": estimated_min_mb,
            "image_ratio_pct": image_ratio_pct,
            "page_dims": page_dims,
        }

        with self._lock:
            mem_key = f"meta:{token}"
            old_b = self._entry_ram_bytes.pop(mem_key, 0)
            est_b = _estimate_payload_bytes(result)
            self._entry_ram_bytes[mem_key] = est_b
            self._total_ram_bytes = max(0, self._total_ram_bytes - old_b + est_b)

            self._pdf_inspection_cache[token] = result
            self._pdf_inspection_cache.move_to_end(token)
            while len(self._pdf_inspection_cache) > self.MAX_META_CACHE:
                ev_tok, _ = self._pdf_inspection_cache.popitem(last=False)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"meta:{ev_tok}", 0))
            self._enforce_ram_budget_locked()

        self.register_recent_file(
            abs_p,
            source_tab=source_tab,
            extra_meta={
                "page_count": page_count,
                "estimated_min_mb": estimated_min_mb,
                "image_ratio_pct": image_ratio_pct,
            },
        )
        return dict(result)

    def _get_key_lock(self, key: str) -> threading.Lock:
        with self._lock:
            lk = self._render_locks.get(key)
            if lk is None:
                lk = threading.Lock()
                if len(self._render_locks) > 512:
                    self._render_locks.clear()
                self._render_locks[key] = lk
            return lk

    def get_or_render_page_thumb(self, token: str, page_num: int, max_dim: int = 340) -> str:
        """
        Renders a single 1-indexed PDF page thumbnail on demand and caches it on disk.
        Uses JPEG-2000 wavelet pyramid (reduce=3) and JPEG DCT (draft 1/8) fast-paths for
        single-image scanned pages (~3x-8x faster than full MuPDF rasterization), falling back
        cleanly to PyMuPDF 72 DPI rasterization for vector/composite pages.
        """
        pdf_path = self.resolve_token_path(token)
        if not pdf_path:
            raise FileNotFoundError("Documento no encontrado en caché de sesión.")

        token_dir = os.path.join(_get_shared_thumbs_dir(), token)
        os.makedirs(token_dir, exist_ok=True)
        out_path = os.path.join(token_dir, f"p_{page_num}.jpg")
        if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            return out_path

        lk = self._get_key_lock(f"p:{token}:{page_num}")
        with lk:
            if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
                return out_path

            doc = fitz.open(pdf_path)
            try:
                idx = max(0, min(len(doc) - 1, page_num - 1))
                page = doc[idx]

                # Fast-path for full-page scanned books (JPXDecode wavelet reduce=3 or DCTDecode draft)
                rendered_fast = False
                try:
                    imgs = page.get_images(full=False)
                    if len(imgs) == 1 and int(imgs[0][2] or 0) >= 900 and int(imgs[0][3] or 0) >= 900 and int(imgs[0][1] or 0) == 0:
                        xref = imgs[0][0]
                        flt = doc.xref_get_key(xref, "Filter")[1]
                        if "JPXDecode" in flt or "DCTDecode" in flt:
                            raw = doc.xref_stream_raw(xref)
                            if raw:
                                rgb = None
                                if "JPXDecode" in flt:
                                    for red in (3, 1, 0):
                                        try:
                                            with Image.open(io.BytesIO(raw)) as im:
                                                if red > 0 and im.format == "JPEG2000":
                                                    im.reduce = red
                                                im.load()
                                                rgb = im.convert("RGB")
                                                break
                                        except Exception:
                                            rgb = None
                                else:
                                    with Image.open(io.BytesIO(raw)) as im:
                                        if im.format == "JPEG":
                                            im.draft("RGB", (max_dim, max_dim))
                                        im.load()
                                        rgb = im.convert("RGB")

                                if rgb is not None:
                                    if rgb.width > max_dim or rgb.height > max_dim:
                                        rgb.thumbnail((max_dim, max_dim), Image.Resampling.BILINEAR)
                                    tmp_p = os.path.join(token_dir, f".tmp_p_{page_num}.jpg")
                                    rgb.save(tmp_p, format="JPEG", quality=78)
                                    os.replace(tmp_p, out_path)
                                    rendered_fast = True
                except Exception:
                    rendered_fast = False

                if not rendered_fast:
                    pix = page.get_pixmap(dpi=72, alpha=False, annots=False)
                    tmp_p = os.path.join(token_dir, f".tmp_p_{page_num}.jpg")
                    pix.save(tmp_p, output="jpeg", jpg_quality=78)
                    os.replace(tmp_p, out_path)
            finally:
                doc.close()

            should_prune = False
            with self._lock:
                self._writes_since_disk_prune += 1
                if self._writes_since_disk_prune >= 40:
                    self._writes_since_disk_prune = 0
                    should_prune = True
            if should_prune:
                self.prune_disk_thumbs_if_needed()

        return out_path

    def get_or_render_xref_image(self, token: str, xref: int, max_dim: int = 960) -> str:
        """
        On-demand lazy decoder for embedded PDF XRef figures in Diff Studio.
        Decodes ONLY when an image is actually visible in the user's viewport or Lightbox!
        """
        pdf_path = self.resolve_token_path(token)
        if not pdf_path:
            raise FileNotFoundError("Documento PDF no disponible.")

        token_dir = os.path.join(_get_shared_thumbs_dir(), token)
        os.makedirs(token_dir, exist_ok=True)
        out_path = os.path.join(token_dir, f"xref_{xref}.jpg")
        if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            return out_path

        lk = self._get_key_lock(f"x:{token}:{xref}")
        with lk:
            if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
                return out_path

            doc = fitz.open(pdf_path)
            try:
                rendered = False
                try:
                    flt = doc.xref_get_key(xref, "Filter")[1]
                    if "JPXDecode" in flt or "DCTDecode" in flt:
                        raw = doc.xref_stream_raw(xref)
                        if raw:
                            with Image.open(io.BytesIO(raw)) as im:
                                if im.format == "JPEG2000" and (im.width > max_dim * 2 or im.height > max_dim * 2):
                                    im.reduce = 1
                                elif im.format == "JPEG":
                                    im.draft("RGB", (max_dim, max_dim))
                                im.load()
                                rgb = im.convert("RGB")
                                if rgb.width > max_dim or rgb.height > max_dim:
                                    rgb.thumbnail((max_dim, max_dim), Image.Resampling.BILINEAR)
                                tmp_p = os.path.join(token_dir, f".tmp_xref_{xref}.jpg")
                                rgb.save(tmp_p, format="JPEG", quality=84)
                                os.replace(tmp_p, out_path)
                                rendered = True
                except Exception:
                    rendered = False

                if not rendered:
                    raw_dict = doc.extract_image(xref)
                    if not raw_dict or not raw_dict.get("image"):
                        raise ValueError(f"XRef {xref} no contiene imagen decodificable")
                    with Image.open(io.BytesIO(raw_dict["image"])) as im:
                        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
                            rgba = im.convert("RGBA")
                            bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                            rgb = Image.alpha_composite(bg, rgba).convert("RGB")
                        else:
                            rgb = im.convert("RGB")
                        if rgb.width > max_dim or rgb.height > max_dim:
                            rgb.thumbnail((max_dim, max_dim), Image.Resampling.BILINEAR)
                        tmp_p = os.path.join(token_dir, f".tmp_xref_{xref}.jpg")
                        rgb.save(tmp_p, format="JPEG", quality=84)
                        os.replace(tmp_p, out_path)
            finally:
                doc.close()

            should_prune = False
            with self._lock:
                self._writes_since_disk_prune += 1
                if self._writes_since_disk_prune >= 40:
                    self._writes_since_disk_prune = 0
                    should_prune = True
            if should_prune:
                self.prune_disk_thumbs_if_needed()

        return out_path

    def get_cached_diff_side(self, cache_key: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            if cache_key in self._diff_side_cache:
                self._diff_side_cache.move_to_end(cache_key)
                return self._diff_side_cache[cache_key]
        return None

    def put_cached_diff_side(self, cache_key: str, side_data: Dict[str, Any]) -> None:
        est_b = _estimate_payload_bytes(side_data)
        with self._lock:
            mem_key = f"diff:{cache_key}"
            old_b = self._entry_ram_bytes.pop(mem_key, 0)
            self._entry_ram_bytes[mem_key] = est_b
            self._total_ram_bytes = max(0, self._total_ram_bytes - old_b + est_b)

            self._diff_side_cache[cache_key] = side_data
            self._diff_side_cache.move_to_end(cache_key)
            while len(self._diff_side_cache) > self.MAX_DIFF_SIDE_CACHE:
                ev_k, _ = self._diff_side_cache.popitem(last=False)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"diff:{ev_k}", 0))
            self._enforce_ram_budget_locked()

    def _enforce_ram_budget_locked(self) -> None:
        """Evicts oldest parsed Diff sides first, then PDF metadata, if RAM budget is exceeded."""
        while self._total_ram_bytes > self.MAX_RAM_BYTES and (self._diff_side_cache or self._pdf_inspection_cache):
            if self._diff_side_cache:
                ev_k, _ = self._diff_side_cache.popitem(last=False)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"diff:{ev_k}", 0))
            elif self._pdf_inspection_cache:
                ev_tok, _ = self._pdf_inspection_cache.popitem(last=False)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"meta:{ev_tok}", 0))

    def prune_disk_thumbs_if_needed(self) -> None:
        """Caps shared_thumbs disk folder to MAX_DISK_THUMBS_BYTES using folder mtime LRU."""
        try:
            base = _get_shared_thumbs_dir()
            if not os.path.isdir(base):
                return
            folders: List[Tuple[float, int, str]] = []
            total_disk = 0
            for entry in os.scandir(base):
                if entry.is_dir():
                    f_bytes = 0
                    latest_m = entry.stat().st_mtime
                    for sub in os.scandir(entry.path):
                        if sub.is_file():
                            st = sub.stat()
                            f_bytes += st.st_size
                            if st.st_mtime > latest_m:
                                latest_m = st.st_mtime
                    total_disk += f_bytes
                    folders.append((latest_m, f_bytes, entry.path))
            if total_disk <= self.MAX_DISK_THUMBS_BYTES:
                return
            folders.sort(key=lambda x: x[0])  # oldest first
            for _, f_bytes, f_path in folders:
                if total_disk <= int(self.MAX_DISK_THUMBS_BYTES * 0.8):
                    break
                shutil.rmtree(f_path, ignore_errors=True)
                total_disk -= f_bytes
        except Exception as ex:
            logger.debug(f"Disk thumb prune skipped: {ex}")

    def remove_recent_file(self, token: str) -> None:
        with self._lock:
            self._recent_files.pop(token, None)
            if token in self._pdf_inspection_cache:
                self._pdf_inspection_cache.pop(token, None)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"meta:{token}", 0))
            diff_keys = [k for k in self._diff_side_cache if k.startswith(f"{token}|") or token in k]
            for dk in diff_keys:
                self._diff_side_cache.pop(dk, None)
                self._total_ram_bytes = max(0, self._total_ram_bytes - self._entry_ram_bytes.pop(f"diff:{dk}", 0))
        token_dir = os.path.join(_get_shared_thumbs_dir(), token)
        if os.path.isdir(token_dir):
            shutil.rmtree(token_dir, ignore_errors=True)

    def clear_recent_only(self) -> None:
        with self._lock:
            self._recent_files.clear()

    def get_cache_budget_status(self) -> Dict[str, Any]:
        with self._lock:
            active_count = sum(1 for it in self._recent_files.values() if os.path.exists(it["path"]))
            ram_used_mb = round(self._total_ram_bytes / (1024.0 * 1024.0), 2)
        return {
            "system_ram_gb": self.system_ram_gb,
            "hardware_tier": self.hardware_tier,
            "current_files": active_count,
            "max_files": self.MAX_RECENT,
            "ram_used_mb": ram_used_mb,
            "max_ram_mb": round(self.MAX_RAM_BYTES / (1024.0 * 1024.0), 0),
            "max_disk_thumbs_mb": round(self.MAX_DISK_THUMBS_BYTES / (1024.0 * 1024.0), 0),
        }

    def clear_all(self) -> None:
        with self._lock:
            self._pdf_inspection_cache.clear()
            self._diff_side_cache.clear()
            self._recent_files.clear()
            self._entry_ram_bytes.clear()
            self._total_ram_bytes = 0
        shutil.rmtree(_get_shared_thumbs_dir(), ignore_errors=True)


DOCUMENT_HUB = WorkspaceDocumentHub()

import os
import io
import logging
import tempfile
from concurrent.futures import ThreadPoolExecutor
from typing import List, Tuple, Optional, Callable
from PIL import Image, ImageEnhance
import img2pdf

logger = logging.getLogger(__name__)


def generate_thumbnail(
    image_path: str,
    thumb_path: str,
    max_dim: int = 400,
    img_obj: Optional[Image.Image] = None,
) -> str:
    """
    Generates a fast, lightweight thumbnail image for grid display.
    Accepts an optional in-memory Image object to avoid re-reading from disk.
    """
    try:
        if img_obj is not None:
            img = img_obj.copy()
            if img.mode != "RGB":
                img = img.convert("RGB")
        else:
            if not os.path.exists(image_path):
                return thumb_path
            with Image.open(image_path) as opened:
                img = opened.convert("RGB")

        w, h = img.size
        if w > max_dim or h > max_dim:
            img.thumbnail((max_dim, max_dim), Image.Resampling.BILINEAR)
        img.save(thumb_path, format="JPEG", quality=82, optimize=False)
    except Exception as e:
        logger.warning(f"Could not generate thumbnail {thumb_path}: {e}")
    return thumb_path


def apply_adjustments(
    original_path: str,
    output_path: str,
    rotation: int = 0,
    brightness: float = 0.0,
    contrast: float = 0.0,
    bw_filter: bool = False,
    thumb_path: Optional[str] = None,
) -> Tuple[str, int, int]:
    """
    Applies non-destructive visual adjustments to the original scan image
    and saves the processed preview image.
    Uses lossless orthogonal transposes for 90/180/270 deg rotations and fast PNG compression.
    """
    if not os.path.exists(original_path):
        raise FileNotFoundError(f"Original image not found: {original_path}")

    with Image.open(original_path) as opened:
        img = opened.convert("RGB")

    # 1. Rotation — use lossless O(n) transpose for exact 90/180/270 degrees (10x faster, zero blur)
    norm_rot = int(rotation) % 360
    if norm_rot == 90:
        img = img.transpose(Image.Transpose.ROTATE_270)
    elif norm_rot == 180:
        img = img.transpose(Image.Transpose.ROTATE_180)
    elif norm_rot == 270:
        img = img.transpose(Image.Transpose.ROTATE_90)
    elif norm_rot != 0:
        img = img.rotate(-norm_rot, expand=True, resample=Image.Resampling.BICUBIC)

    # 2. Brightness (-100 to +100 -> factor 0.0 to 2.0 where 1.0 is original)
    if brightness != 0.0:
        factor = max(0.0, min(3.0, 1.0 + (brightness / 100.0)))
        img = ImageEnhance.Brightness(img).enhance(factor)

    # 3. Contrast (-100 to +100 -> factor 0.0 to 2.0 where 1.0 is original)
    if contrast != 0.0:
        factor = max(0.0, min(3.0, 1.0 + (contrast / 100.0)))
        img = ImageEnhance.Contrast(img).enhance(factor)

    # 4. B&W Threshold filter (Ultra sharp black and white text document mode)
    if bw_filter:
        gray = img.convert("L")
        threshold = 140
        lut = [255 if i > threshold else 0 for i in range(256)]
        img = gray.point(lut).convert("RGB")

    # Save processed image with fast lossless PNG compression (compress_level=1 is ~4-5x faster than default 6)
    img.save(output_path, format="PNG", compress_level=1)

    # Generate thumbnail from in-memory image (avoids redundant disk re-read)
    if thumb_path:
        generate_thumbnail(output_path, thumb_path, img_obj=img)

    return output_path, img.width, img.height


def _encode_single_jpeg(args: Tuple[str, str]) -> str:
    src_path, dst_path = args
    with Image.open(src_path) as opened:
        rgb = opened.convert("RGB")
        rgb.save(dst_path, format="JPEG", quality=92, optimize=False)
    return dst_path


def export_to_pdf(
    page_paths: List[str],
    output_pdf_path: str,
    quality_mode: str = "lossless",
    dpis: Optional[List[int]] = None,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> str:
    """
    Export an ordered list of image file paths into a multi-page PDF document.
    Uses img2pdf for exact lossless embedding or parallel optimized JPEG conversion.
    """
    if not page_paths:
        raise ValueError("No pages provided for PDF export")

    valid_paths = [p for p in page_paths if os.path.exists(p)]
    if not valid_paths:
        raise ValueError("None of the specified page image paths exist on disk")

    total = len(valid_paths)
    os.makedirs(os.path.dirname(os.path.abspath(output_pdf_path)), exist_ok=True)
    tmp_out = f"{output_pdf_path}.part"

    try:
        if quality_mode == "lossless":
            logger.info(f"Generating Lossless PDF with {total} pages using img2pdf...")
            if progress_cb:
                progress_cb(0, total, f"Empaquetando {total} hojas sin pérdida...")
            pdf_bytes = img2pdf.convert(valid_paths)
            if progress_cb:
                progress_cb(total, total, "Guardando archivo PDF...")
            with open(tmp_out, "wb") as f_out:
                f_out.write(pdf_bytes)
        else:
            logger.info(f"Generating High Quality (Optimized) PDF with {total} pages...")
            with tempfile.TemporaryDirectory(prefix="icanscan_export_") as tmp_dir:
                tasks = [
                    (p, os.path.join(tmp_dir, f"page_{idx:05d}.jpg"))
                    for idx, p in enumerate(valid_paths)
                ]
                jpeg_paths: List[str] = []
                workers = min(4, max(1, os.cpu_count() or 2), len(tasks))
                if workers > 1 and not progress_cb:
                    with ThreadPoolExecutor(max_workers=workers) as ex:
                        jpeg_paths = list(ex.map(_encode_single_jpeg, tasks))
                else:
                    for idx, task in enumerate(tasks, start=1):
                        if progress_cb:
                            progress_cb(idx - 1, total + 1, f"Optimizando hoja {idx} de {total}")
                        jpeg_paths.append(_encode_single_jpeg(task))

                if progress_cb:
                    progress_cb(total, total + 1, "Ensamblando documento PDF...")
                with open(tmp_out, "wb") as f_out:
                    f_out.write(img2pdf.convert(jpeg_paths))
                if progress_cb:
                    progress_cb(total + 1, total + 1, "Completado")

        os.replace(tmp_out, output_pdf_path)
    except BaseException:
        if os.path.exists(tmp_out):
            try:
                os.remove(tmp_out)
            except Exception:
                pass
        raise

    return output_pdf_path

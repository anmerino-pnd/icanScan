import os
import shutil
import uuid
import zipfile
from collections import OrderedDict
from typing import List, Tuple, Dict, Any, Optional, Callable
import fitz  # PyMuPDF
from PIL import Image
import img2pdf


from icanscan.paths import get_tools_cache_dir as _get_tools_cache_dir
from icanscan.doc_cache import DOCUMENT_HUB


def _open_pdf_checked(pdf_path: str) -> fitz.Document:
    if not os.path.exists(pdf_path):
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")
    doc = fitz.open(pdf_path)
    if doc.needs_pass:
        doc.close()
        raise ValueError("El archivo PDF está protegido con contraseña y no se puede procesar.")
    return doc


def parse_page_range(range_spec: str, total_pages: int) -> List[int]:
    """
    Parses a string like '1-3, 5, 7-10' or 'all'/'todas' into a sorted list of 1-indexed page numbers.
    """
    spec = (range_spec or "").strip().lower()
    if not spec or spec in ["all", "todas", "todo", "*"]:
        return list(range(1, total_pages + 1))

    pages = set()
    parts = spec.split(",")
    for part in parts:
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            bounds = part.split("-")
            if len(bounds) == 2:
                try:
                    start = max(1, int(bounds[0].strip()))
                    end = min(total_pages, int(bounds[1].strip()))
                    if start <= end:
                        for p in range(start, end + 1):
                            pages.add(p)
                except ValueError:
                    continue
        else:
            try:
                p = int(part)
                if 1 <= p <= total_pages:
                    pages.add(p)
            except ValueError:
                continue
    return sorted(list(pages))


def parse_multi_ranges(range_spec: str, total_pages: int) -> List[Tuple[str, List[int]]]:
    """
    Parses a string like '1-3, 4, 5-10' into distinct range groups:
    [('1-3', [1, 2, 3]), ('4', [4]), ('5-10', [5, 6, 7, 8, 9, 10])]
    """
    spec = (range_spec or "").strip()
    if not spec:
        return [("1-" + str(total_pages), list(range(1, total_pages + 1)))]

    results = []
    parts = spec.split(",")
    for part in parts:
        part_clean = part.strip()
        if not part_clean:
            continue
        if "-" in part_clean:
            bounds = part_clean.split("-")
            if len(bounds) == 2:
                try:
                    start = max(1, int(bounds[0].strip()))
                    end = min(total_pages, int(bounds[1].strip()))
                    if start <= end:
                        pages = list(range(start, end + 1))
                        results.append((f"{start}-{end}", pages))
                except ValueError:
                    continue
        else:
            try:
                p = int(part_clean)
                if 1 <= p <= total_pages:
                    results.append((str(p), [p]))
            except ValueError:
                continue
    return results


def extract_pdf_pages_to_images(
    pdf_path: str,
    range_spec: str,
    format_type: str = "PNG",
    dpi: int = 300,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[List[Dict[str, Any]], str, str]:
    """
    Extracts specified pages from a PDF as PNG/JPG images using PyMuPDF's native C encoders.
    Returns: (list_of_image_info, zip_path, task_id)
    """
    doc = _open_pdf_checked(pdf_path)

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    try:
        total_pages = len(doc)
        page_nums = parse_page_range(range_spec, total_pages)
        if not page_nums:
            raise ValueError("No se encontraron páginas válidas en el rango especificado.")

        ext = format_type.lower()
        is_jpeg = ext in ("jpg", "jpeg")
        scale = dpi / 72.0
        matrix = fitz.Matrix(scale, scale)

        extracted_items = []
        zip_path = os.path.join(task_dir, f"imagenes_extraidas_{task_id}.zip")
        total_to_extract = len(page_nums)

        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, pnum in enumerate(page_nums, start=1):
                if progress_cb:
                    progress_cb(idx - 1, total_to_extract, f"Extrayendo página {pnum} ({idx}/{total_to_extract})")
                page = doc.load_page(pnum - 1)
                pix = page.get_pixmap(matrix=matrix, alpha=(not is_jpeg))

                filename = f"pagina_{pnum}.{format_type.lower()}"
                filepath = os.path.join(task_dir, filename)

                if is_jpeg:
                    pix.save(filepath, jpg_quality=94)
                else:
                    pix.save(filepath)

                size_bytes = os.path.getsize(filepath)
                extracted_items.append({
                    "page_num": pnum,
                    "filename": filename,
                    "url": f"/cache/tools/{task_id}/{filename}",
                    "size_mb": round(size_bytes / (1024 * 1024), 2),
                    "size_kb": round(size_bytes / 1024, 1),
                    "width": pix.width,
                    "height": pix.height,
                })
                zf.write(filepath, arcname=filename)
                if progress_cb:
                    progress_cb(idx, total_to_extract, f"Página {pnum} extraída ({idx}/{total_to_extract})")
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        doc.close()

    return extracted_items, zip_path, task_id


def images_to_pdf(
    image_paths: List[str],
    output_filename: str = "Imagenes_Unidas.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """
    Concatenates multiple image files (PNG/JPG/WEBP/BMP) into a single PDF.
    Returns: (output_pdf_path, url, size_mb)
    """
    if not image_paths:
        raise ValueError("No se proporcionaron imágenes para convertir a PDF.")

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    if not output_filename.lower().endswith(".pdf"):
        output_filename += ".pdf"
    output_path = os.path.join(task_dir, output_filename)
    total = len(image_paths)

    try:
        try:
            clean_paths = []
            for idx, p in enumerate(image_paths):
                if progress_cb:
                    progress_cb(idx, total + 1, f"Preparando imagen {idx + 1} de {total}")
                if not os.path.exists(p):
                    continue
                try:
                    with Image.open(p) as img:
                        ext = os.path.splitext(p)[1].lower()
                        if img.mode in ("RGBA", "LA", "P") or ext in (".webp", ".bmp"):
                            rgb_img = img.convert("RGB")
                            clean_p = os.path.join(task_dir, f"clean_{idx}_{uuid.uuid4().hex[:6]}.jpg")
                            rgb_img.save(clean_p, "JPEG", quality=95)
                            clean_paths.append(clean_p)
                        else:
                            clean_paths.append(p)
                except Exception:
                    clean_paths.append(p)

            if clean_paths:
                if progress_cb:
                    progress_cb(total, total + 1, "Ensamblando PDF final...")
                with open(output_path, "wb") as f:
                    f.write(img2pdf.convert(clean_paths))
        except Exception as inner_ex:
            if inner_ex.__class__.__name__ == "JobCancelledError":
                raise
            doc = fitz.open()
            for idx, p in enumerate(image_paths):
                if progress_cb:
                    progress_cb(idx, total, f"Insertando imagen {idx + 1} de {total}")
                if not os.path.exists(p):
                    continue
                with Image.open(p) as img:
                    rgb = img.convert("RGB") if img.mode != "RGB" else img
                    temp_jpg = os.path.join(task_dir, f"temp_{idx}_{uuid.uuid4().hex[:6]}.jpg")
                    rgb.save(temp_jpg, "JPEG", quality=95)

                    img_doc = fitz.open(temp_jpg)
                    pdf_bytes = img_doc.convert_to_pdf()
                    img_doc.close()

                    temp_pdf = fitz.open("pdf", pdf_bytes)
                    doc.insert_pdf(temp_pdf)
                    temp_pdf.close()
                    if os.path.exists(temp_jpg):
                        os.remove(temp_jpg)
            doc.save(output_path)
            doc.close()
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def split_or_extract_pdf_ranges(
    pdf_path: str,
    range_spec: str,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[List[Dict[str, Any]], str, str]:
    """
    Splits a PDF into multiple PDFs based on range specifications like '1-3, 4, 5-10'.
    Returns: (list_of_pdf_info, zip_path, task_id)
    """
    doc = _open_pdf_checked(pdf_path)

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    try:
        total_pages = len(doc)
        range_groups = parse_multi_ranges(range_spec, total_pages)
        if not range_groups:
            raise ValueError("No se especificaron rangos válidos para extraer.")

        extracted_pdfs = []
        base_name = os.path.splitext(os.path.basename(pdf_path))[0]
        zip_path = os.path.join(task_dir, f"Extractos_{task_id}.zip")
        total_groups = len(range_groups)

        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for g_idx, (label, page_nums) in enumerate(range_groups, start=1):
                if progress_cb:
                    progress_cb(g_idx - 1, total_groups, f"Generando extracto {g_idx} de {total_groups} (págs. {label})")
                if not page_nums:
                    continue
                new_doc = fitz.open()
                if page_nums[-1] - page_nums[0] + 1 == len(page_nums):
                    new_doc.insert_pdf(doc, from_page=page_nums[0] - 1, to_page=page_nums[-1] - 1)
                else:
                    for pnum in page_nums:
                        new_doc.insert_pdf(doc, from_page=pnum - 1, to_page=pnum - 1)

                filename = f"{base_name}_paginas_{label}.pdf"
                filepath = os.path.join(task_dir, filename)
                new_doc.save(filepath)
                new_doc.close()

                size_bytes = os.path.getsize(filepath)
                extracted_pdfs.append({
                    "label": f"Páginas {label}",
                    "filename": filename,
                    "url": f"/cache/tools/{task_id}/{filename}",
                    "size_mb": round(size_bytes / (1024 * 1024), 2),
                    "size_kb": round(size_bytes / 1024, 1),
                    "page_count": len(page_nums),
                })
                zf.write(filepath, arcname=filename)
                if progress_cb:
                    progress_cb(g_idx, total_groups, f"Extracto {g_idx} de {total_groups} listo")
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        doc.close()

    return extracted_pdfs, zip_path, task_id


def merge_pdfs(
    pdf_paths: List[str],
    output_filename: str = "Documentos_Combinados.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float, int]:
    """
    Merges multiple PDF files into a single PDF using PyMuPDF.
    Returns: (output_path, url, size_mb, page_count)
    """
    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    if not output_filename.lower().endswith(".pdf"):
        output_filename += ".pdf"

    output_path = os.path.join(task_dir, output_filename)

    merged_doc = fitz.open()
    total_pages = 0
    total_docs = len(pdf_paths)
    try:
        for idx, p in enumerate(pdf_paths, start=1):
            if progress_cb:
                progress_cb(idx - 1, total_docs + 1, f"Combinando documento {idx} de {total_docs}")
            if not os.path.exists(p):
                continue
            sub_doc = _open_pdf_checked(p)
            try:
                merged_doc.insert_pdf(sub_doc)
                total_pages += len(sub_doc)
            finally:
                sub_doc.close()

        if total_pages == 0:
            raise ValueError("No se encontraron páginas válidas para combinar.")
        if progress_cb:
            progress_cb(total_docs, total_docs + 1, "Guardando PDF combinado...")
        merged_doc.save(output_path)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        merged_doc.close()

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb, total_pages


THUMBNAIL_CACHE_MAX = 32
THUMBNAIL_CACHE: "OrderedDict[str, Tuple[List[Dict[str, Any]], str]]" = OrderedDict()


def clear_thumbnail_cache() -> None:
    THUMBNAIL_CACHE.clear()


def get_pdf_pages_thumbnails(pdf_path: str) -> Tuple[List[Dict[str, Any]], str]:
    """
    O(P) instant metadata skeleton (~20 ms even on 150 MB / 300-page PDFs) backed by DOCUMENT_HUB.
    Instead of rasterizing all P pages upfront in a blocking 68-second loop, returns lazy
    on-demand thumbnail URLs (/api/workspace/page-thumb/{token}/{page_num}) that decode only
    the visible viewport pages via JPEG-2000 wavelet pyramid (reduce=3) / JPEG DCT draft.
    """
    chk = _open_pdf_checked(pdf_path)
    chk.close()

    meta = DOCUMENT_HUB.inspect_pdf_fast(pdf_path, source_tab="tools")
    token = meta["token"]
    page_dims = meta.get("page_dims") or []
    n_pages = meta["page_count"]

    pages: List[Dict[str, Any]] = []
    for i in range(n_pages):
        pw, ph = page_dims[i] if i < len(page_dims) else (612, 792)
        pages.append({
            "id": f"p_{i + 1}_{token[:6]}",
            "original_index": i + 1,
            "page_num": i + 1,
            "url": f"/api/workspace/page-thumb/{token}/{i + 1}",
            "rotation": 0,
            "width": pw,
            "height": ph,
        })
    return pages, token


def reorder_and_rotate_pdf(
    pdf_path: str,
    page_items: List[Dict[str, Any]],
    output_filename: str = "Documento_Reordenado.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float, int]:
    """
    Reorders and rotates specific pages of a PDF document into a new PDF output.
    page_items is a list of dicts with keys: {'original_index': int, 'rotation': int}
    """
    doc = _open_pdf_checked(pdf_path)

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    if not output_filename.lower().endswith(".pdf"):
        output_filename += ".pdf"

    output_path = os.path.join(task_dir, output_filename)
    new_doc = fitz.open()
    total_items = len(page_items)
    try:
        for idx, item in enumerate(page_items, start=1):
            if progress_cb and (idx == 1 or idx % 3 == 0 or idx == total_items):
                progress_cb(idx - 1, total_items + 1, f"Reordenando página {idx} de {total_items}")
            orig_idx = int(item.get("original_index", 1)) - 1
            rot_add = int(item.get("rotation", 0)) % 360

            if 0 <= orig_idx < len(doc):
                new_doc.insert_pdf(doc, from_page=orig_idx, to_page=orig_idx)
                if rot_add != 0:
                    current_rot = new_doc[-1].rotation
                    new_doc[-1].set_rotation((current_rot + rot_add) % 360)

        if progress_cb:
            progress_cb(total_items, total_items + 1, "Guardando PDF reordenado...")
        new_doc.save(output_path)
        total_pages = len(new_doc)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        new_doc.close()
        doc.close()

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb, total_pages


def _clean_output_filename(source_path: str, output_filename: Optional[str], target_ext: str) -> str:
    """Ensures output filename has target_ext without duplicating extensions (e.g. file.xlsx.pdf -> file.pdf)."""
    target_ext = target_ext.lower()
    if not target_ext.startswith("."):
        target_ext = f".{target_ext}"

    if not output_filename:
        stem = os.path.splitext(os.path.basename(source_path))[0]
        return f"{stem}{target_ext}"

    base = os.path.basename(output_filename)
    for ext in [".pdf", ".xlsx", ".xls", ".docx", ".doc", ".pptx", ".ppt"]:
        if base.lower().endswith(ext):
            base = base[:-len(ext)]
            break

    return f"{base}{target_ext}"


# --- Format Conversions (PDF ↔ Office) ---


def convert_pdf_to_word(
    pdf_path: str,
    output_filename: str = "Documento.docx",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Converts a PDF document to Microsoft Word (.docx) with per-page progress and instant cancellation."""
    chk = _open_pdf_checked(pdf_path)
    total_pdf_pages = max(1, len(chk))
    chk.close()

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(pdf_path, output_filename, ".docx")
    output_path = os.path.join(task_dir, output_filename)

    try:
        try:
            import docx as py_docx
            from pdf2docx import Converter

            cv = Converter(pdf_path)
            try:
                settings = cv.default_settings
                total_steps = total_pdf_pages * 2 + 2
                if progress_cb:
                    progress_cb(0, total_steps, f"Cargando {total_pdf_pages} páginas del PDF...")
                cv.load_pages(0, None, None)
                if progress_cb:
                    progress_cb(1, total_steps, "Analizando estructura, márgenes y tablas...")
                cv.parse_document(**settings)

                pages_to_parse = [p for p in cv._pages if not p.skip_parsing]
                n_parse = max(1, len(pages_to_parse))
                total_steps = n_parse * 2 + 2
                for idx, page_obj in enumerate(pages_to_parse, start=1):
                    if progress_cb:
                        progress_cb(
                            1 + idx,
                            total_steps,
                            f"Interpretando página {page_obj.id + 1} de {total_pdf_pages}",
                        )
                    try:
                        page_obj.parse(**settings)
                    except Exception as page_err:
                        if not settings.get("ignore_page_error", True):
                            raise page_err

                parsed_pages = [p for p in cv._pages if p.finalized]
                if not parsed_pages:
                    raise RuntimeError("No parsed pages produced by pdf2docx")

                docx_file = py_docx.Document()
                for idx, page_obj in enumerate(parsed_pages, start=1):
                    if progress_cb:
                        progress_cb(
                            1 + n_parse + idx,
                            total_steps,
                            f"Maquetando Word: página {page_obj.id + 1} de {total_pdf_pages}",
                        )
                    try:
                        page_obj.make_docx(docx_file)
                    except Exception as mk_err:
                        if not settings.get("ignore_page_error", True):
                            raise mk_err

                if progress_cb:
                    progress_cb(total_steps - 1, total_steps, "Guardando documento Word (.docx)...")
                docx_file.save(output_path)
            finally:
                cv.close()
        except Exception as conv_err:
            if conv_err.__class__.__name__ == "JobCancelledError":
                raise
            import docx
            doc_word = docx.Document()
            pdf_doc = fitz.open(pdf_path)
            try:
                tot = max(1, len(pdf_doc))
                for p_idx, page in enumerate(pdf_doc, start=1):
                    if progress_cb:
                        progress_cb(p_idx - 1, tot + 1, f"Extrayendo texto de página {p_idx} de {tot}")
                    text = page.get_text()
                    if text.strip():
                        doc_word.add_paragraph(text)
            finally:
                pdf_doc.close()
            if progress_cb:
                progress_cb(tot, tot + 1, "Guardando documento Word (.docx)...")
            doc_word.save(output_path)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def _render_paragraphs_multipage_pdf(paragraphs: List[str], output_path: str) -> None:
    """Multi-page PyMuPDF text renderer so fallback Word-to-PDF never truncates long documents."""
    pdf_doc = fitz.open()
    try:
        page_w, page_h = 612, 792
        margin = 50
        usable_w = page_w - 2 * margin
        fontsize = 11
        line_h = 15

        page = pdf_doc.new_page(width=page_w, height=page_h)
        y = margin

        if not paragraphs:
            paragraphs = ["Documento Word"]

        for para in paragraphs:
            words = para.split()
            if not words:
                y += line_h
                continue
            lines = []
            curr = ""
            for w in words:
                candidate = f"{curr} {w}".strip()
                if fitz.get_text_length(candidate, fontsize=fontsize) <= usable_w:
                    curr = candidate
                else:
                    if curr:
                        lines.append(curr)
                    curr = w
            if curr:
                lines.append(curr)

            for line in lines:
                if y + line_h > page_h - margin:
                    page = pdf_doc.new_page(width=page_w, height=page_h)
                    y = margin
                page.insert_text((margin, y + fontsize), line, fontsize=fontsize, color=(0.12, 0.12, 0.12))
                y += line_h
            y += 6

        pdf_doc.save(output_path)
    finally:
        pdf_doc.close()


def convert_word_to_pdf(
    word_path: str,
    output_filename: str = "Documento.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Converts a Microsoft Word (.docx) document to PDF with safe COM cleanup and multi-page fallback."""
    if not os.path.exists(word_path):
        raise FileNotFoundError(f"Word file not found: {word_path}")

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(word_path, output_filename, ".pdf")
    output_path = os.path.join(task_dir, output_filename)

    try:
        if progress_cb:
            progress_cb(1, 4, "Abriendo documento Word...")
        converted = False
        word = None
        doc = None
        com_inited = False
        try:
            import pythoncom
            import win32com.client
            pythoncom.CoInitialize()
            com_inited = True
            word = win32com.client.Dispatch("Word.Application")
            word.Visible = False
            word.DisplayAlerts = 0
            if progress_cb:
                progress_cb(2, 4, "Renderizando páginas a PDF...")
            doc = word.Documents.Open(os.path.abspath(word_path), ReadOnly=True)
            doc.SaveAs(os.path.abspath(output_path), FileFormat=17)
            converted = True
        except Exception as ex:
            if ex.__class__.__name__ == "JobCancelledError":
                raise
        finally:
            if doc is not None:
                try:
                    doc.Close(False)
                except Exception:
                    pass
            if word is not None:
                try:
                    word.Quit()
                except Exception:
                    pass
            if com_inited:
                try:
                    import pythoncom
                    pythoncom.CoUninitialize()
                except Exception:
                    pass

        if progress_cb:
            progress_cb(3, 4, "Verificando archivo PDF generado...")

        if not converted or not os.path.exists(output_path):
            import docx
            doc_word = docx.Document(word_path)
            paragraphs = [p.text for p in doc_word.paragraphs if p.text.strip()]
            for table in doc_word.tables:
                for row in table.rows:
                    row_text = " | ".join(cell.text.strip() for cell in row.cells)
                    if row_text.strip(" |"):
                        paragraphs.append(row_text)
            _render_paragraphs_multipage_pdf(paragraphs, output_path)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def convert_pdf_to_pptx(
    pdf_path: str,
    output_filename: str = "Presentacion.pptx",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Converts PDF pages into PowerPoint (.pptx) presentation slides."""
    doc = _open_pdf_checked(pdf_path)

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(pdf_path, output_filename, ".pptx")
    output_path = os.path.join(task_dir, output_filename)

    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    prs.slide_width = Inches(13.33)
    prs.slide_height = Inches(7.5)
    blank_slide_layout = prs.slide_layouts[6]
    total_pages = len(doc)

    try:
        for i in range(total_pages):
            if progress_cb:
                progress_cb(i, total_pages + 1, f"Renderizando diapositiva {i + 1} de {total_pages}")
            page = doc[i]
            pix = page.get_pixmap(dpi=150, alpha=False)
            img_path = os.path.join(task_dir, f"temp_page_{i}.jpg")
            pix.save(img_path, jpg_quality=90)

            slide = prs.slides.add_slide(blank_slide_layout)
            slide.shapes.add_picture(img_path, Inches(0), Inches(0), width=prs.slide_width)

            if os.path.exists(img_path):
                os.remove(img_path)
        if progress_cb:
            progress_cb(total_pages, total_pages + 1, "Guardando presentación PPTX...")
        prs.save(output_path)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        doc.close()

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def convert_pptx_to_pdf(
    pptx_path: str,
    output_filename: str = "Presentacion.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Converts a PowerPoint (.pptx) presentation to PDF with guaranteed COM cleanup."""
    if not os.path.exists(pptx_path):
        raise FileNotFoundError(f"PowerPoint file not found: {pptx_path}")

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(pptx_path, output_filename, ".pdf")
    output_path = os.path.join(task_dir, output_filename)

    try:
        if progress_cb:
            progress_cb(1, 4, "Abriendo presentación PowerPoint...")
        converted = False
        ppt = None
        pres = None
        com_inited = False
        try:
            import pythoncom
            import win32com.client
            pythoncom.CoInitialize()
            com_inited = True
            ppt = win32com.client.Dispatch("PowerPoint.Application")
            if progress_cb:
                progress_cb(2, 4, "Exportando diapositivas a PDF...")
            pres = ppt.Presentations.Open(os.path.abspath(pptx_path), WithWindow=False)
            pres.SaveAs(os.path.abspath(output_path), 32)
            converted = True
        except Exception as ex:
            if ex.__class__.__name__ == "JobCancelledError":
                raise
        finally:
            if pres is not None:
                try:
                    pres.Close()
                except Exception:
                    pass
            if ppt is not None:
                try:
                    ppt.Quit()
                except Exception:
                    pass
            if com_inited:
                try:
                    import pythoncom
                    pythoncom.CoUninitialize()
                except Exception:
                    pass

        if progress_cb:
            progress_cb(3, 4, "Finalizando documento PDF...")

        if not converted or not os.path.exists(output_path):
            from pptx import Presentation
            prs = Presentation(pptx_path)
            pdf_doc = fitz.open()
            try:
                slides_list = list(prs.slides)
                tot_s = max(1, len(slides_list))
                for s_idx, slide in enumerate(slides_list, start=1):
                    if progress_cb:
                        progress_cb(s_idx, tot_s + 1, f"Renderizando diapositiva {s_idx} de {tot_s}")
                    slide_text = []
                    for shape in slide.shapes:
                        if hasattr(shape, "text") and shape.text.strip():
                            slide_text.append(shape.text.strip())
                    text = "\n".join(slide_text) or "Diapositiva PowerPoint"

                    page = pdf_doc.new_page(width=792, height=612)
                    rect = fitz.Rect(40, 40, 750, 570)
                    page.insert_textbox(rect, text, fontsize=12)

                if len(pdf_doc) == 0:
                    page = pdf_doc.new_page()
                    page.insert_text((50, 50), "Presentacion PowerPoint")

                pdf_doc.save(output_path)
            finally:
                pdf_doc.close()
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def convert_pdf_to_excel(
    pdf_path: str,
    output_filename: str = "HojaDeCalculo.xlsx",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Extracts tables and text from PDF into an Excel (.xlsx) workbook."""
    doc = _open_pdf_checked(pdf_path)

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(pdf_path, output_filename, ".xlsx")
    output_path = os.path.join(task_dir, output_filename)

    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Datos Extraídos"

    current_row = 1
    total_pages = len(doc)
    try:
        for p_idx, page in enumerate(doc, start=1):
            if progress_cb:
                progress_cb(p_idx - 1, total_pages + 1, f"Analizando tablas de página {p_idx} de {total_pages}")
            extracted_table = False
            try:
                tabs = page.find_tables()
                if tabs and len(tabs.tables) > 0:
                    for table in tabs.tables:
                        for r in table.extract():
                            clean_r = [str(val or "").replace("|", "").strip() for val in r]
                            if any(clean_r):
                                for col_idx, val in enumerate(clean_r, start=1):
                                    ws.cell(row=current_row, column=col_idx, value=val)
                                current_row += 1
                        current_row += 1
                    extracted_table = True
            except Exception:
                pass

            if extracted_table:
                continue

            text_lines = page.get_text("text").splitlines()
            for line in text_lines:
                line_str = line.strip()
                if line_str:
                    if "|" in line_str:
                        raw_cells = [c.replace("|", "").strip() for c in line_str.split("|")]
                    else:
                        raw_cells = [c.strip() for c in line_str.split("   ")]

                    cells = [c for c in raw_cells if c]
                    if cells:
                        for col_idx, val in enumerate(cells, start=1):
                            ws.cell(row=current_row, column=col_idx, value=val)
                        current_row += 1
            current_row += 1
        if progress_cb:
            progress_cb(total_pages, total_pages + 1, "Guardando libro Excel...")
        wb.save(output_path)
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise
    finally:
        doc.close()

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb


def convert_excel_to_pdf(
    excel_path: str,
    output_filename: str = "HojaDeCalculo.pdf",
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, str, float]:
    """Converts an Excel (.xlsx) workbook to PDF with clean filename handling and guaranteed COM cleanup."""
    if not os.path.exists(excel_path):
        raise FileNotFoundError(f"Excel file not found: {excel_path}")

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)

    output_filename = _clean_output_filename(excel_path, output_filename, ".pdf")
    output_path = os.path.join(task_dir, output_filename)

    try:
        if progress_cb:
            progress_cb(1, 4, "Abriendo libro Excel...")
        converted = False
        excel = None
        wb_com = None
        com_inited = False
        try:
            import pythoncom
            import win32com.client
            pythoncom.CoInitialize()
            com_inited = True
            excel = win32com.client.Dispatch("Excel.Application")
            excel.Visible = False
            excel.DisplayAlerts = False
            if progress_cb:
                progress_cb(2, 4, "Exportando hojas Excel a PDF...")
            wb_com = excel.Workbooks.Open(os.path.abspath(excel_path), ReadOnly=True)
            wb_com.ExportAsFixedFormat(0, os.path.abspath(output_path))
            converted = True
        except Exception as ex:
            if ex.__class__.__name__ == "JobCancelledError":
                raise
        finally:
            if wb_com is not None:
                try:
                    wb_com.Close(False)
                except Exception:
                    pass
            if excel is not None:
                try:
                    excel.Quit()
                except Exception:
                    pass
            if com_inited:
                try:
                    import pythoncom
                    pythoncom.CoUninitialize()
                except Exception:
                    pass

        if progress_cb:
            progress_cb(3, 4, "Verificando PDF generado...")

        if not converted or not os.path.exists(output_path):
            import openpyxl
            wb = openpyxl.load_workbook(excel_path, data_only=True)
            pdf_doc = fitz.open()
            try:
                sheets = list(wb.worksheets)
                tot_sh = max(1, len(sheets))
                for sh_idx, sheet in enumerate(sheets, start=1):
                    if progress_cb:
                        progress_cb(sh_idx, tot_sh + 1, f"Renderizando hoja {sh_idx} de {tot_sh}: {sheet.title}")
                    raw_rows = list(sheet.iter_rows(values_only=True))
                    rows = []
                    for r in raw_rows:
                        row_vals = [str(v).strip() if v is not None else "" for v in r]
                        if any(row_vals):
                            rows.append(row_vals)

                    if not rows:
                        page = pdf_doc.new_page(width=792, height=612)
                        page.insert_text((40, 50), f"Hoja: {sheet.title} (Vacía)", fontsize=14)
                        continue

                    max_cols = max(len(r) for r in rows)
                    for r in rows:
                        while len(r) < max_cols:
                            r.append("")

                    page_width, page_height = 792, 612
                    margin_left, margin_top = 40, 40
                    usable_width = page_width - (margin_left * 2)
                    col_width = usable_width / max_cols
                    row_height = 26

                    current_y = margin_top
                    page = pdf_doc.new_page(width=page_width, height=page_height)

                    page.insert_text((margin_left, current_y + 14), f"Hoja: {sheet.title}", fontsize=14, color=(0.18, 0.18, 0.18))
                    current_y += 30

                    for row_idx, row_data in enumerate(rows):
                        if current_y + row_height > page_height - 40:
                            page = pdf_doc.new_page(width=page_width, height=page_height)
                            current_y = margin_top

                        is_header = (row_idx == 0)
                        bg_color = (0.18, 0.36, 0.63) if is_header else ((0.97, 0.96, 0.94) if row_idx % 2 == 1 else (1.0, 1.0, 1.0))
                        text_color = (1.0, 1.0, 1.0) if is_header else (0.18, 0.18, 0.18)
                        border_color = (0.18, 0.18, 0.18) if is_header else (0.75, 0.75, 0.75)

                        for col_idx, cell_val in enumerate(row_data):
                            cell_x = margin_left + (col_idx * col_width)
                            cell_rect = fitz.Rect(cell_x, current_y, cell_x + col_width, current_y + row_height)
                            page.draw_rect(cell_rect, color=border_color, fill=bg_color, width=1.0 if is_header else 0.5)
                            text_rect = fitz.Rect(cell_x + 6, current_y + 4, cell_x + col_width - 6, current_y + row_height - 4)
                            page.insert_textbox(text_rect, cell_val, fontsize=10 if not is_header else 10.5, color=text_color, align=0)

                        current_y += row_height

                if len(pdf_doc) == 0:
                    page = pdf_doc.new_page()
                    page.insert_text((50, 50), "Documento Excel")

                pdf_doc.save(output_path)
            finally:
                pdf_doc.close()
    except BaseException:
        shutil.rmtree(task_dir, ignore_errors=True)
        raise

    size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
    url = f"/cache/tools/{task_id}/{output_filename}"
    return output_path, url, size_mb

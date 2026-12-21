"""
Private, 100% offline Document & Structured File Diff Engine for iCanScan Studio.

Supports:
- Word (.docx): Paragraphs, headings, structured tables, headers/footers, and core metadata
- PDF (.pdf): Page-delimited text extraction + Visual Pixel-Diff overlay (PyMuPDF + OpenCV/NumPy)
- JSON (.json): Pretty-printing, key canonicalization (sort_keys), and recursive JSONPath semantic diff
- XML (.xml): Canonical formatting (lxml/ElementTree), comment stripping, and XPath + attribute semantic diff
- Plain Text (.txt, .md, .csv, .log, etc.) + Direct pasted text in any mode
- Cross-format comparison (e.g., Word .docx draft vs. signed .pdf)
- Moved-block detection, intra-line word/character granularity, and offline HTML / PDF Redline / Patch / Markdown export
"""

import difflib
import html
import io
import json
import logging
import os
import re
import uuid
import xml.etree.ElementTree as ET
import hashlib
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
from icanscan.paths import get_diff_cache_dir as _get_diff_cache_dir
from icanscan.doc_cache import DOCUMENT_HUB

logger = logging.getLogger(__name__)

# Bounded LRU cache (max 8 recent diff computations) so exporting reports (HTML/PDF/MD/Patch)
# reuses the already-computed diff in <50 ms instead of re-reading and re-parsing Word/PDF files.
DIFF_RESULT_CACHE_MAX = 8
DIFF_RESULT_CACHE: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()


# ---------------------------------------------------------------------------
# Format Detection & Content Extractors
# ---------------------------------------------------------------------------

CODE_EXTENSIONS = {
    ".py": "py", ".pyw": "py", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx",
    ".ts": "ts", ".tsx": "tsx", ".java": "java", ".kt": "kt", ".swift": "swift",
    ".c": "c", ".h": "c", ".cpp": "cpp", ".hpp": "cpp", ".cc": "cpp",
    ".cs": "cs", ".go": "go", ".rs": "rs", ".rb": "rb", ".php": "php",
    ".sql": "sql", ".sh": "sh", ".bash": "sh", ".zsh": "sh", ".ps1": "ps1", ".bat": "bat", ".cmd": "bat",
    ".html": "html", ".htm": "html", ".css": "css", ".scss": "scss", ".less": "less",
    ".yaml": "yaml", ".yml": "yaml", ".toml": "toml", ".ini": "ini", ".cfg": "ini", ".env": "env",
    ".md": "md", ".csv": "csv", ".tsv": "tsv", ".log": "log", ".r": "r", ".dart": "dart",
    ".vue": "vue", ".svelte": "svelte", ".dockerfile": "docker", ".tf": "tf",
}


def detect_format(filename: str = "", content: str = "", hint: str = "auto") -> str:
    if hint and hint != "auto":
        return hint.lower()

    lower_name = (filename or "").lower()
    ext = os.path.splitext(lower_name)[1]
    if ext == ".pdf":
        return "pdf"
    if ext in (".docx", ".doc"):
        return "docx"
    if ext == ".ipynb":
        return "ipynb"
    if ext == ".json":
        return "json"
    if ext in (".xml", ".xhtml", ".svg", ".xsd", ".cfdi"):
        return "xml"
    if ext in CODE_EXTENSIONS:
        return CODE_EXTENSIONS[ext]
    if os.path.basename(lower_name) in ("dockerfile", "makefile", ".gitignore", ".env"):
        return "code"
    if ext == ".txt":
        return "txt"

    stripped = (content or "").lstrip()
    if stripped.startswith("{") or stripped.startswith("["):
        try:
            obj = json.loads(stripped)
            if isinstance(obj, dict) and "cells" in obj and "nbformat" in obj:
                return "ipynb"
            return "json"
        except Exception:
            pass
    if stripped.startswith("<") and ">" in stripped:
        try:
            ET.fromstring(stripped)
            return "xml"
        except Exception:
            pass
    return "txt"


def _read_text_file(path: str) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            with open(path, "r", encoding=enc) as f:
                return f.read()
        except UnicodeDecodeError:
            continue
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


MAX_DIFF_IMAGES_PER_DOC = 120


def _save_diff_media_blob(blob: bytes, label_hint: str) -> Optional[Dict[str, Any]]:
    """
    Decodes an embedded document image (from Word .docx or PDF), skips tiny decorative bullets,
    computes both exact SHA-256 and a 64-bit perceptual dHash (so DOCX <-> PDF cross-format comparisons
    recognize identical figures), and caches a crisp web preview under /cache/diff/media/.
    """
    if not blob or len(blob) < 120:
        return None
    try:
        from PIL import Image
        import numpy as np

        with Image.open(io.BytesIO(blob)) as opened:
            orig_w, orig_h = opened.size
            if orig_w < 28 or orig_h < 28 or (orig_w * orig_h) < 1200:
                return None

            if opened.mode in ("RGBA", "LA") or (opened.mode == "P" and "transparency" in opened.info):
                rgba = opened.convert("RGBA")
                white_bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                rgb = Image.alpha_composite(white_bg, rgba).convert("RGB")
            else:
                rgb = opened.convert("RGB")

            # Perceptual 64-bit dHash + coarse color signature for robust cross-format matching
            gray_small = np.asarray(rgb.convert("L").resize((9, 8), Image.Resampling.BILINEAR), dtype=np.int16)
            bits = (gray_small[:, 1:] > gray_small[:, :-1]).flatten()
            dhash_int = 0
            for b in bits:
                dhash_int = (dhash_int << 1) | (1 if b else 0)

            mean_rgb = np.asarray(rgb.resize((16, 16), Image.Resampling.BILINEAR), dtype=np.int32).mean(axis=(0, 1))
            color_sig = f"{int(mean_rgb[0]) // 28}_{int(mean_rgb[1]) // 28}_{int(mean_rgb[2]) // 28}"

            byte_sha = hashlib.sha256(blob).hexdigest()[:16]
            media_dir = os.path.join(_get_diff_cache_dir(), "media")
            os.makedirs(media_dir, exist_ok=True)
            out_fname = f"img_{byte_sha}.jpg"
            out_path = os.path.join(media_dir, out_fname)

            if not os.path.exists(out_path):
                preview = rgb
                max_dim = 1100
                if orig_w > max_dim or orig_h > max_dim:
                    preview = rgb.copy()
                    preview.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                preview.save(out_path, format="JPEG", quality=86, optimize=True)

            return {
                "url": f"/cache/diff/media/{out_fname}",
                "byte_hash": byte_sha,
                "dhash": dhash_int,
                "color_sig": color_sig,
                "width": orig_w,
                "height": orig_h,
                "label": label_hint,
            }
    except Exception:
        return None


def _fast_pdf_xref_lazy_descriptor(
    doc: fitz.Document, token: str, xref: int, w_px: int, h_px: int, label_hint: str
) -> Optional[Dict[str, Any]]:
    """
    O(1) zero-decode image descriptor for large PDFs / JPEG-2000 (/JPXDecode) textbooks.
    Hashes compressed stream header/tail bytes in ~0.02 ms without decoding pixels and points
    to the lazy on-demand endpoint /api/workspace/pdf-xref-img/{token}/{xref}.
    """
    if w_px < 32 or h_px < 32 or (w_px * h_px) < 1500:
        return None
    try:
        raw = doc.xref_stream_raw(xref)
        if not raw or len(raw) < 180:
            return None
        slen = len(raw)
        # Fast deterministic digest: dimensions + length + first 4 KB + last 4 KB
        h = hashlib.sha256()
        h.update(f"{w_px}x{h_px}:{slen}:".encode("ascii"))
        if slen <= 8192:
            h.update(raw)
        else:
            h.update(raw[:4096])
            h.update(raw[-4096:])
        byte_sha = h.hexdigest()[:16]
        return {
            "url": f"/api/workspace/pdf-xref-img/{token}/{xref}",
            "byte_hash": byte_sha,
            "dhash": 0,
            "color_sig": f"lazy_{byte_sha}",
            "width": w_px,
            "height": h_px,
            "label": label_hint,
        }
    except Exception:
        return None


def _extract_pdf(path: str) -> Dict[str, Any]:
    doc = fitz.open(path)
    if doc.needs_pass:
        doc.close()
        raise ValueError(f"El archivo PDF '{os.path.basename(path)}' está protegido con contraseña.")

    token, _, abs_p = DOCUMENT_HUB.compute_token(path)
    DOCUMENT_HUB.register_recent_file(abs_p, source_tab="diff")

    lines: List[str] = []
    line_images: Dict[int, List[Dict[str, Any]]] = {}
    total_chars = 0
    total_images = 0
    try:
        page_count = len(doc)
        meta = doc.metadata or {}
        # Use eager perceptual dHash ONLY on short manuals (<= 25 pages) so DOCX <-> PDF cross-format
        # perceptual matching works, while large books (> 25 pages or JPXDecode) use O(1) zero-decode lazy URLs!
        allow_eager_perceptual = page_count <= 25

        for idx, page in enumerate(doc):
            page_num = idx + 1
            lines.append(f"=== Página {page_num} ===")
            anchor_line = len(lines)

            txt = page.get_text("text", sort=True) or ""
            page_lines = [ln for ln in txt.splitlines()]
            if any(ln.strip() for ln in page_lines):
                for bl in page_lines:
                    total_chars += len(bl.strip())
                    lines.append(bl)
                anchor_line = len(lines)
            else:
                lines.append("[Página sin capa de texto — posible escaneo/imagen]")
                anchor_line = len(lines)

            if total_images < MAX_DIFF_IMAGES_PER_DOC:
                seen_page_xrefs = set()
                for img_info in page.get_images(full=False):
                    if total_images >= MAX_DIFF_IMAGES_PER_DOC:
                        break
                    xref = img_info[0]
                    if xref in seen_page_xrefs:
                        continue
                    seen_page_xrefs.add(xref)

                    w_px = int(img_info[2] or 0)
                    h_px = int(img_info[3] or 0)
                    if w_px < 28 or h_px < 28:
                        continue

                    label = f"Pág. {page_num} · Figura #{total_images + 1}"
                    media_item = None

                    if allow_eager_perceptual:
                        try:
                            flt = doc.xref_get_key(xref, "Filter")[1]
                            lk, lv = doc.xref_get_key(xref, "Length")
                            slen = int(lv) if lk == "int" else 0
                            if "JPXDecode" not in flt and slen < 260_000:
                                raw_dict = doc.extract_image(xref)
                                if raw_dict and raw_dict.get("image"):
                                    media_item = _save_diff_media_blob(raw_dict["image"], label)
                        except Exception:
                            media_item = None

                    if media_item is None:
                        media_item = _fast_pdf_xref_lazy_descriptor(doc, token, xref, w_px, h_px, label)

                    if media_item:
                        total_images += 1
                        line_images.setdefault(anchor_line, []).append(media_item)
    finally:
        doc.close()

    is_scanned_likely = page_count > 0 and (total_chars / max(1, page_count)) < 25
    warnings = []
    if is_scanned_likely:
        warnings.append(
            f"'{os.path.basename(path)}' contiene muy poco texto extraíble (posible PDF escaneado). "
            "Usa la vista 'Documento + Imágenes' o 'Visual PDF (Píxeles)' para revisar el contenido gráfico."
        )

    return {
        "format": "pdf",
        "filename": os.path.basename(path),
        "path": path,
        "lines": lines,
        "line_images": line_images,
        "image_count": total_images,
        "page_count": page_count,
        "is_scanned_likely": is_scanned_likely,
        "metadata": {k: str(v) for k, v in meta.items() if v},
        "warnings": warnings,
        "tables": [],
        "parsed": None,
    }


def _extract_docx_element_images(xml_el: Any, doc_part: Any, counter: List[int]) -> List[Dict[str, Any]]:
    """Extracts inline and anchored DrawingML (<a:blip>) or VML (<v:imagedata>) images from a Word XML element."""
    found: List[Dict[str, Any]] = []
    if counter[0] >= MAX_DIFF_IMAGES_PER_DOC:
        return found
    seen_rids = set()
    for node in xml_el.iter():
        if counter[0] >= MAX_DIFF_IMAGES_PER_DOC:
            break
        tag_name = node.tag.split("}")[-1] if "}" in node.tag else node.tag
        if tag_name not in ("blip", "imagedata"):
            continue
        r_id = None
        for attr_k, attr_v in node.attrib.items():
            short_k = attr_k.split("}")[-1] if "}" in attr_k else attr_k
            if short_k in ("embed", "id") and attr_v:
                r_id = attr_v
                break
        if not r_id or r_id in seen_rids:
            continue
        seen_rids.add(r_id)
        rel_part = doc_part.related_parts.get(r_id)
        if rel_part is not None and getattr(rel_part, "blob", None):
            media_item = _save_diff_media_blob(rel_part.blob, f"Figura #{counter[0] + 1}")
            if media_item:
                counter[0] += 1
                found.append(media_item)
    return found


def _extract_docx(path: str) -> Dict[str, Any]:
    import docx

    doc = docx.Document(path)
    lines: List[str] = []
    line_images: Dict[int, List[Dict[str, Any]]] = {}
    img_counter = [0]
    tables_data: List[List[List[str]]] = []

    # Extract headers if present
    header_texts = []
    for section in doc.sections:
        for p in section.header.paragraphs:
            t = p.text.strip()
            if t and t not in header_texts:
                header_texts.append(t)
    if header_texts:
        lines.append("=== Encabezado ===")
        lines.extend(header_texts)

    # Walk body elements in true document order (paragraphs, figures & tables interleaved)
    from docx.oxml.text.paragraph import CT_P
    from docx.oxml.table import CT_Tbl
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    table_idx = 0
    for child in doc.element.body.iterchildren():
        if isinstance(child, CT_P):
            p = Paragraph(child, doc)
            text = p.text
            style_name = (p.style.name or "") if p.style else ""
            imgs = _extract_docx_element_images(child, doc.part, img_counter)

            if text.strip() or not imgs:
                if style_name.startswith("Heading") and text.strip():
                    lines.append(f"[{style_name}] {text}")
                else:
                    lines.append(text)
            elif imgs and not lines:
                lines.append("")

            if imgs:
                anchor = max(1, len(lines))
                line_images.setdefault(anchor, []).extend(imgs)

        elif isinstance(child, CT_Tbl):
            table_idx += 1
            tbl = Table(child, doc)
            grid: List[List[str]] = []
            lines.append(f"--- Tabla #{table_idx} ---")
            for r_idx, row in enumerate(tbl.rows, start=1):
                row_vals = [cell.text.replace("\n", " ").strip() for cell in row.cells]
                grid.append(row_vals)
                lines.append(f"[T{table_idx}·F{r_idx}] " + " | ".join(row_vals))
                row_imgs = _extract_docx_element_images(row._tr, doc.part, img_counter)
                if row_imgs:
                    line_images.setdefault(len(lines), []).extend(row_imgs)
            tables_data.append(grid)

    # Extract footers if present
    footer_texts = []
    for section in doc.sections:
        for p in section.footer.paragraphs:
            t = p.text.strip()
            if t and t not in footer_texts:
                footer_texts.append(t)
    if footer_texts:
        lines.append("=== Pie de página ===")
        lines.extend(footer_texts)

    core = doc.core_properties
    meta = {}
    for attr in ("title", "author", "subject", "last_modified_by", "revision"):
        val = getattr(core, attr, None)
        if val:
            meta[attr] = str(val)

    return {
        "format": "docx",
        "filename": os.path.basename(path),
        "path": path,
        "lines": lines,
        "line_images": line_images,
        "image_count": img_counter[0],
        "page_count": None,
        "is_scanned_likely": False,
        "metadata": meta,
        "warnings": [],
        "tables": tables_data,
        "parsed": None,
    }


def _extract_ipynb(raw_text: str, filename: str, path: Optional[str] = None) -> Dict[str, Any]:
    """
    Smart Jupyter Notebook (.ipynb) extractor:
    Unescapes code & markdown cells cleanly while stripping noisy execution_count and base64 image outputs.
    """
    warnings = []
    cells_list: List[Dict[str, str]] = []
    lines: List[str] = []
    meta: Dict[str, str] = {}

    try:
        nb = json.loads(raw_text)
        kernel = (nb.get("metadata") or {}).get("kernelspec") or {}
        if kernel.get("display_name"):
            meta["kernel"] = str(kernel["display_name"])
        lang_info = (nb.get("metadata") or {}).get("language_info") or {}
        if lang_info.get("name"):
            meta["language"] = str(lang_info["name"])

        raw_cells = nb.get("cells") or []
        for idx, cell in enumerate(raw_cells, start=1):
            ctype = str(cell.get("cell_type") or "code").upper()
            src = cell.get("source") or []
            src_str = "".join(src) if isinstance(src, list) else str(src)
            lines.append(f"=== [Celda #{idx} · {ctype}] ===")
            cell_lines = src_str.splitlines()
            if cell_lines:
                lines.extend(cell_lines)
            else:
                lines.append("")
            cells_list.append({"index": str(idx), "type": ctype, "source": src_str})
    except Exception as e:
        warnings.append(f"Notebook .ipynb inválido en '{filename}': {e}. Se comparará como texto plano.")
        lines = raw_text.splitlines()

    return {
        "format": "ipynb",
        "filename": filename,
        "path": path,
        "lines": lines,
        "page_count": len(cells_list) if cells_list else None,
        "is_scanned_likely": False,
        "metadata": meta,
        "warnings": warnings,
        "tables": [],
        "parsed": cells_list if cells_list else None,
    }


def _extract_json(raw_text: str, filename: str, sort_keys: bool = True, path: Optional[str] = None) -> Dict[str, Any]:
    warnings = []
    parsed = None
    try:
        parsed = json.loads(raw_text)
        formatted = json.dumps(parsed, indent=2, ensure_ascii=False, sort_keys=sort_keys)
        lines = formatted.splitlines()
    except Exception as e:
        warnings.append(f"JSON inválido en '{filename}': {e}. Se comparará como texto plano.")
        lines = raw_text.splitlines()

    return {
        "format": "json",
        "filename": filename,
        "path": path,
        "lines": lines,
        "page_count": None,
        "is_scanned_likely": False,
        "metadata": {},
        "warnings": warnings,
        "tables": [],
        "parsed": parsed,
    }


def _canonicalize_xml_element(elem: ET.Element, sort_attrs: bool = True) -> None:
    if sort_attrs and elem.attrib:
        sorted_items = sorted(elem.attrib.items(), key=lambda kv: kv[0])
        elem.attrib.clear()
        for k, v in sorted_items:
            elem.attrib[k] = v
    for child in elem:
        _canonicalize_xml_element(child, sort_attrs=sort_attrs)


def _strip_ns(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _extract_xml(
    raw_text: str,
    filename: str,
    sort_keys: bool = True,
    ignore_comments: bool = True,
    path: Optional[str] = None,
) -> Dict[str, Any]:
    warnings = []
    parsed_root = None
    lines: List[str] = []

    try:
        from lxml import etree as lxml_et

        parser = lxml_et.XMLParser(remove_blank_text=True, remove_comments=ignore_comments)
        lroot = lxml_et.fromstring(raw_text.encode("utf-8"), parser=parser)

        if sort_keys:
            for el in lroot.iter():
                if el.attrib:
                    items = sorted(el.attrib.items(), key=lambda kv: kv[0])
                    el.attrib.clear()
                    for k, v in items:
                        el.attrib[k] = v

        pretty_bytes = lxml_et.tostring(lroot, pretty_print=True, encoding="utf-8", xml_declaration=False)
        lines = pretty_bytes.decode("utf-8", errors="replace").splitlines()
        parsed_root = ET.fromstring(pretty_bytes)
    except Exception:
        try:
            root = ET.fromstring(raw_text)
            _canonicalize_xml_element(root, sort_attrs=sort_keys)
            ET.indent(root, space="  ")
            formatted = ET.tostring(root, encoding="unicode")
            lines = formatted.splitlines()
            parsed_root = root
        except Exception as e:
            warnings.append(f"XML inválido en '{filename}': {e}. Se comparará como texto plano.")
            lines = raw_text.splitlines()

    return {
        "format": "xml",
        "filename": filename,
        "path": path,
        "lines": lines,
        "page_count": None,
        "is_scanned_likely": False,
        "metadata": {},
        "warnings": warnings,
        "tables": [],
        "parsed": parsed_root,
    }


def load_side(
    file_path: Optional[str] = None,
    raw_text: Optional[str] = None,
    filename: str = "Documento",
    format_hint: str = "auto",
    sort_keys: bool = True,
    ignore_comments: bool = True,
) -> Dict[str, Any]:
    if file_path and os.path.exists(file_path):
        token, _, abs_p = DOCUMENT_HUB.compute_token(file_path)
        DOCUMENT_HUB.register_recent_file(abs_p, source_tab="diff")
        side_cache_key = f"{token}|{format_hint}|{sort_keys}|{ignore_comments}"
        cached_side = DOCUMENT_HUB.get_cached_diff_side(side_cache_key)
        if cached_side is not None:
            return cached_side

        actual_name = os.path.basename(abs_p)
        fname = actual_name if (not filename or filename in ("Original", "Modificado", "Documento")) else filename
        fmt = detect_format(actual_name, "", format_hint)
        if fmt == "pdf":
            res = _extract_pdf(abs_p)
        elif fmt == "docx":
            res = _extract_docx(abs_p)
        else:
            text = _read_text_file(abs_p)
            if fmt == "ipynb":
                res = _extract_ipynb(text, fname, path=abs_p)
            elif fmt == "json":
                res = _extract_json(text, fname, sort_keys=sort_keys, path=abs_p)
            elif fmt == "xml":
                res = _extract_xml(text, fname, sort_keys=sort_keys, ignore_comments=ignore_comments, path=abs_p)
            else:
                res = {
                    "format": fmt,
                    "filename": fname,
                    "path": abs_p,
                    "lines": text.splitlines(),
                    "page_count": None,
                    "is_scanned_likely": False,
                    "metadata": {},
                    "warnings": [],
                    "tables": [],
                    "parsed": None,
                }
        DOCUMENT_HUB.put_cached_diff_side(side_cache_key, res)
        return res

    text = raw_text or ""
    fmt = detect_format(filename, text, format_hint)
    if fmt == "ipynb":
        return _extract_ipynb(text, filename or "Notebook.ipynb")
    if fmt == "json":
        return _extract_json(text, filename or "Texto.json", sort_keys=sort_keys)
    if fmt == "xml":
        return _extract_xml(text, filename or "Texto.xml", sort_keys=sort_keys, ignore_comments=ignore_comments)
    return {
        "format": fmt,
        "filename": filename or "Texto.txt",
        "path": None,
        "lines": text.splitlines(),
        "page_count": None,
        "is_scanned_likely": False,
        "metadata": {},
        "warnings": [],
        "tables": [],
        "parsed": None,
    }


# ---------------------------------------------------------------------------
# Semantic Diffs (JSONPath, XPath, Word Tables & Metadata)
# ---------------------------------------------------------------------------

def _diff_json_semantic(obj_a: Any, obj_b: Any, path: str = "$", out: Optional[List[Dict[str, Any]]] = None, limit: int = 500) -> List[Dict[str, Any]]:
    if out is None:
        out = []
    if len(out) >= limit:
        return out

    if type(obj_a) is not type(obj_b):
        out.append({
            "kind": "type_changed",
            "path": path,
            "old_value": json.dumps(obj_a, ensure_ascii=False)[:300],
            "new_value": json.dumps(obj_b, ensure_ascii=False)[:300],
        })
        return out

    if isinstance(obj_a, dict):
        keys = sorted(set(obj_a.keys()) | set(obj_b.keys()))
        for k in keys:
            if len(out) >= limit:
                break
            child_path = f"{path}.{k}" if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", str(k)) else f'{path}["{k}"]'
            if k not in obj_a:
                out.append({"kind": "added", "path": child_path, "old_value": "", "new_value": json.dumps(obj_b[k], ensure_ascii=False)[:300]})
            elif k not in obj_b:
                out.append({"kind": "removed", "path": child_path, "old_value": json.dumps(obj_a[k], ensure_ascii=False)[:300], "new_value": ""})
            else:
                _diff_json_semantic(obj_a[k], obj_b[k], child_path, out, limit)
    elif isinstance(obj_a, list):
        max_len = max(len(obj_a), len(obj_b))
        for idx in range(max_len):
            if len(out) >= limit:
                break
            child_path = f"{path}[{idx}]"
            if idx >= len(obj_a):
                out.append({"kind": "added", "path": child_path, "old_value": "", "new_value": json.dumps(obj_b[idx], ensure_ascii=False)[:300]})
            elif idx >= len(obj_b):
                out.append({"kind": "removed", "path": child_path, "old_value": json.dumps(obj_a[idx], ensure_ascii=False)[:300], "new_value": ""})
            else:
                _diff_json_semantic(obj_a[idx], obj_b[idx], child_path, out, limit)
    else:
        if obj_a != obj_b:
            out.append({
                "kind": "modified",
                "path": path,
                "old_value": json.dumps(obj_a, ensure_ascii=False)[:300],
                "new_value": json.dumps(obj_b, ensure_ascii=False)[:300],
            })
    return out


def _diff_xml_semantic(el_a: ET.Element, el_b: ET.Element, path: str = "", out: Optional[List[Dict[str, Any]]] = None, limit: int = 500) -> List[Dict[str, Any]]:
    if out is None:
        out = []
    if len(out) >= limit:
        return out

    tag_a = _strip_ns(el_a.tag)
    tag_b = _strip_ns(el_b.tag)
    curr_path = path or f"/{tag_a}"

    if tag_a != tag_b:
        out.append({"kind": "modified", "path": curr_path, "old_value": f"<{tag_a}>", "new_value": f"<{tag_b}>"})
        return out

    # Attributes diff (crucial for XML configs & CFDI invoices)
    attrs_a = {_strip_ns(k): v for k, v in el_a.attrib.items()}
    attrs_b = {_strip_ns(k): v for k, v in el_b.attrib.items()}
    for k in sorted(set(attrs_a.keys()) | set(attrs_b.keys())):
        if len(out) >= limit:
            break
        if k not in attrs_a:
            out.append({"kind": "added", "path": f"{curr_path}/@{k}", "old_value": "", "new_value": attrs_b[k][:300]})
        elif k not in attrs_b:
            out.append({"kind": "removed", "path": f"{curr_path}/@{k}", "old_value": attrs_a[k][:300], "new_value": ""})
        elif attrs_a[k] != attrs_b[k]:
            out.append({"kind": "modified", "path": f"{curr_path}/@{k}", "old_value": attrs_a[k][:300], "new_value": attrs_b[k][:300]})

    # Text content diff
    txt_a = (el_a.text or "").strip()
    txt_b = (el_b.text or "").strip()
    if txt_a != txt_b:
        kind = "added" if not txt_a else ("removed" if not txt_b else "modified")
        out.append({"kind": kind, "path": f"{curr_path}/text()", "old_value": txt_a[:300], "new_value": txt_b[:300]})

    # Children diff grouped by tag occurrence
    children_a = list(el_a)
    children_b = list(el_b)
    max_len = max(len(children_a), len(children_b))
    tag_counts: Dict[str, int] = {}
    for idx in range(max_len):
        if len(out) >= limit:
            break
        ca = children_a[idx] if idx < len(children_a) else None
        cb = children_b[idx] if idx < len(children_b) else None
        ref_tag = _strip_ns((ca if ca is not None else cb).tag)
        tag_counts[ref_tag] = tag_counts.get(ref_tag, 0) + 1
        child_path = f"{curr_path}/{ref_tag}[{tag_counts[ref_tag]}]"
        if ca is None and cb is not None:
            out.append({"kind": "added", "path": child_path, "old_value": "", "new_value": ((cb.text or "").strip() or f"<{ref_tag} ...>")[:300]})
        elif cb is None and ca is not None:
            out.append({"kind": "removed", "path": child_path, "old_value": ((ca.text or "").strip() or f"<{ref_tag} ...>")[:300], "new_value": ""})
        elif ca is not None and cb is not None:
            _diff_xml_semantic(ca, cb, child_path, out, limit)

    return out


def _diff_word_tables_and_meta(side_a: Dict[str, Any], side_b: Dict[str, Any]) -> List[Dict[str, Any]]:
    changes: List[Dict[str, Any]] = []

    # Metadata diff
    meta_a = side_a.get("metadata") or {}
    meta_b = side_b.get("metadata") or {}
    for k in sorted(set(meta_a.keys()) | set(meta_b.keys())):
        va = meta_a.get(k, "")
        vb = meta_b.get(k, "")
        if va != vb:
            kind = "added" if not va else ("removed" if not vb else "modified")
            changes.append({"kind": kind, "path": f"Metadata.{k}", "old_value": va[:200], "new_value": vb[:200]})

    # Word Tables cell-by-cell diff
    tables_a = side_a.get("tables") or []
    tables_b = side_b.get("tables") or []
    max_tables = max(len(tables_a), len(tables_b))
    for t_idx in range(max_tables):
        if len(changes) >= 400:
            break
        ta = tables_a[t_idx] if t_idx < len(tables_a) else []
        tb = tables_b[t_idx] if t_idx < len(tables_b) else []
        max_rows = max(len(ta), len(tb))
        for r_idx in range(max_rows):
            ra = ta[r_idx] if r_idx < len(ta) else []
            rb = tb[r_idx] if r_idx < len(tb) else []
            max_cols = max(len(ra), len(rb))
            for c_idx in range(max_cols):
                va = ra[c_idx] if c_idx < len(ra) else ""
                vb = rb[c_idx] if c_idx < len(rb) else ""
                if va != vb:
                    kind = "added" if not va else ("removed" if not vb else "modified")
                    changes.append({
                        "kind": kind,
                        "path": f"Tabla #{t_idx + 1} • Fila {r_idx + 1}, Col {c_idx + 1}",
                        "old_value": va[:250],
                        "new_value": vb[:250],
                    })
                    if len(changes) >= 400:
                        break
    return changes


# ---------------------------------------------------------------------------
# Line-Level, Intra-Line (Word/Char) & Moved-Block Diff Core
# ---------------------------------------------------------------------------

def _normalize_line(line: str, ignore_whitespace: bool, ignore_case: bool) -> str:
    s = line
    if ignore_whitespace:
        s = re.sub(r"\s+", " ", s.strip())
    if ignore_case:
        s = s.lower()
    return s


def _inline_spans(old_str: str, new_str: str, granularity: str = "word") -> Tuple[List[Dict[str, str]], List[Dict[str, str]]]:
    """Computes token-level inline highlight spans for a modified pair of lines."""
    if granularity == "char":
        tokens_a = list(old_str)
        tokens_b = list(new_str)
    else:
        # Preserve whitespace tokens so reconstruction is exact
        tokens_a = re.findall(r"\w+|[^\w\s]|\s+", old_str)
        tokens_b = re.findall(r"\w+|[^\w\s]|\s+", new_str)

    sm = difflib.SequenceMatcher(None, tokens_a, tokens_b, autojunk=False)
    left_spans: List[Dict[str, str]] = []
    right_spans: List[Dict[str, str]] = []

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        a_seg = "".join(tokens_a[i1:i2])
        b_seg = "".join(tokens_b[j1:j2])
        if tag == "equal":
            if a_seg:
                left_spans.append({"t": "equal", "v": a_seg})
                right_spans.append({"t": "equal", "v": b_seg})
        elif tag == "delete":
            if a_seg:
                left_spans.append({"t": "delete", "v": a_seg})
        elif tag == "insert":
            if b_seg:
                right_spans.append({"t": "insert", "v": b_seg})
        elif tag == "replace":
            if a_seg:
                left_spans.append({"t": "delete", "v": a_seg})
            if b_seg:
                right_spans.append({"t": "insert", "v": b_seg})

    return left_spans, right_spans


def _detect_moved_rows(rows: List[Dict[str, Any]], ignore_whitespace: bool, ignore_case: bool) -> int:
    """
    Scans deleted and inserted rows to identify relocated/moved lines or blocks.
    Returns total number of moved lines detected.
    """
    deleted_indices: Dict[str, List[int]] = {}
    for idx, r in enumerate(rows):
        if r["type"] == "delete" and r["left_text"].strip():
            norm = _normalize_line(r["left_text"], True, ignore_case)
            if len(norm) >= 18:  # Only meaningful content lines (avoid matching "}" or short boilerplate)
                deleted_indices.setdefault(norm, []).append(idx)

    move_counter = 0
    for idx, r in enumerate(rows):
        if r["type"] == "insert" and r["right_text"].strip():
            norm = _normalize_line(r["right_text"], True, ignore_case)
            if norm in deleted_indices and deleted_indices[norm]:
                del_idx = deleted_indices[norm].pop(0)
                move_counter += 1
                rows[del_idx]["type"] = "moved_from"
                rows[del_idx]["move_id"] = move_counter
                rows[del_idx]["move_peer_line"] = r["right_line"]
                r["type"] = "moved_to"
                r["move_id"] = move_counter
                r["move_peer_line"] = rows[del_idx]["left_line"]
    return move_counter


def compare_documents(
    left_path: Optional[str] = None,
    right_path: Optional[str] = None,
    left_text: Optional[str] = None,
    right_text: Optional[str] = None,
    left_name: str = "Original",
    right_name: str = "Modificado",
    format_hint: str = "auto",
    granularity: str = "word",
    ignore_whitespace: bool = False,
    ignore_case: bool = False,
    ignore_blank_lines: bool = False,
    sort_keys: bool = True,
    ignore_comments: bool = True,
    progress_cb: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Core entry point for comparing two documents or text payloads.
    Uses parallel side loading, O(1) DOCUMENT_HUB side caching, and adaptive autojunk
    sub-quadratic SequenceMatcher (~31 ms on 38,000 lines instead of 48.6 seconds!).
    """
    def _side_sig(p: Optional[str], txt: Optional[str], nm: str) -> str:
        if p and os.path.exists(p):
            st = os.stat(p)
            return f"file:{p}:{st.st_size}:{st.st_mtime_ns}"
        h = hashlib.sha256((txt or "").encode("utf-8", errors="ignore")).hexdigest()[:20]
        return f"text:{nm}:{len(txt or '')}:{h}"

    cache_key = "|".join([
        _side_sig(left_path, left_text, left_name),
        _side_sig(right_path, right_text, right_name),
        format_hint, granularity,
        str(ignore_whitespace), str(ignore_case), str(ignore_blank_lines), str(sort_keys), str(ignore_comments),
    ])
    if cache_key in DIFF_RESULT_CACHE:
        DIFF_RESULT_CACHE.move_to_end(cache_key)
        if progress_cb:
            progress_cb(100, 100, "Resultado recuperado de caché instantánea")
        return DIFF_RESULT_CACHE[cache_key]

    if progress_cb:
        progress_cb(10, 100, "Extrayendo documentos A y B en paralelo...")

    if left_path and right_path:
        with ThreadPoolExecutor(max_workers=2) as ex:
            fut_a = ex.submit(load_side, left_path, left_text, left_name, format_hint, sort_keys, ignore_comments)
            fut_b = ex.submit(load_side, right_path, right_text, right_name, format_hint, sort_keys, ignore_comments)
            side_a = fut_a.result()
            side_b = fut_b.result()
    else:
        side_a = load_side(left_path, left_text, left_name, format_hint, sort_keys=sort_keys, ignore_comments=ignore_comments)
        side_b = load_side(right_path, right_text, right_name, format_hint, sort_keys=sort_keys, ignore_comments=ignore_comments)

    if progress_cb:
        progress_cb(55, 100, "Alineando bloques y detectando cambios...")

    raw_a = side_a["lines"]
    raw_b = side_b["lines"]
    raw_imgs_a: Dict[int, List[Dict[str, Any]]] = side_a.get("line_images") or {}
    raw_imgs_b: Dict[int, List[Dict[str, Any]]] = side_b.get("line_images") or {}

    all_imgs_a = [img for imgs in raw_imgs_a.values() for img in imgs]
    all_imgs_b = [img for imgs in raw_imgs_b.values() for img in imgs]

    def _matches_any_image(candidate: Dict[str, Any], pool: List[Dict[str, Any]]) -> bool:
        c_sha = candidate.get("byte_hash")
        c_dh = int(candidate.get("dhash") or 0)
        c_col = candidate.get("color_sig")
        for other in pool:
            if c_sha and c_sha == other.get("byte_hash"):
                return True
            if c_col == other.get("color_sig") and (c_dh ^ int(other.get("dhash") or 0)).bit_count() <= 5:
                return True
        return False

    def _serialize_img(img: Dict[str, Any], status: str) -> Dict[str, Any]:
        return {
            "url": img["url"],
            "width": img["width"],
            "height": img["height"],
            "label": img["label"],
            "status": status,
        }

    # Map filtered line indices back to 1-based display line numbers while preserving inline image anchors
    entries_a: List[Tuple[int, str, str]] = []
    entry_imgs_a: Dict[int, List[Dict[str, Any]]] = {}
    pending_a: List[Dict[str, Any]] = []
    for idx, line in enumerate(raw_a, start=1):
        if idx in raw_imgs_a:
            for im in raw_imgs_a[idx]:
                st = "unchanged" if _matches_any_image(im, all_imgs_b) else "removed"
                pending_a.append(_serialize_img(im, st))
        if ignore_blank_lines and not line.strip():
            continue
        entries_a.append((idx, line, _normalize_line(line, ignore_whitespace, ignore_case)))
        if pending_a:
            entry_imgs_a.setdefault(len(entries_a) - 1, []).extend(pending_a)
            pending_a = []
    if pending_a:
        if not entries_a:
            entries_a.append((1, "", ""))
        entry_imgs_a.setdefault(len(entries_a) - 1, []).extend(pending_a)

    entries_b: List[Tuple[int, str, str]] = []
    entry_imgs_b: Dict[int, List[Dict[str, Any]]] = {}
    pending_b: List[Dict[str, Any]] = []
    for idx, line in enumerate(raw_b, start=1):
        if idx in raw_imgs_b:
            for im in raw_imgs_b[idx]:
                st = "unchanged" if _matches_any_image(im, all_imgs_a) else "added"
                pending_b.append(_serialize_img(im, st))
        if ignore_blank_lines and not line.strip():
            continue
        entries_b.append((idx, line, _normalize_line(line, ignore_whitespace, ignore_case)))
        if pending_b:
            entry_imgs_b.setdefault(len(entries_b) - 1, []).extend(pending_b)
            pending_b = []
    if pending_b:
        if not entries_b:
            entries_b.append((1, "", ""))
        entry_imgs_b.setdefault(len(entries_b) - 1, []).extend(pending_b)

    norm_a = [e[2] for e in entries_a]
    norm_b = [e[2] for e in entries_b]

    # Adaptive autojunk prevents O(N*M) quadratic blowup on large books (> 3,500 lines: 48.6s -> 31ms!)
    total_norm_lines = len(norm_a) + len(norm_b)
    use_autojunk = total_norm_lines > 3500
    sm = difflib.SequenceMatcher(None, norm_a, norm_b, autojunk=use_autojunk)

    joined_a = "\n".join(norm_a)
    joined_b = "\n".join(norm_b)
    if len(joined_a) + len(joined_b) <= 60_000:
        if not joined_a and not joined_b:
            similarity_pct = 100.0
        else:
            similarity_pct = round(difflib.SequenceMatcher(None, joined_a, joined_b, autojunk=True).ratio() * 100, 1)
    else:
        similarity_pct = round(sm.ratio() * 100, 1)

    rows: List[Dict[str, Any]] = []
    change_groups: List[Dict[str, Any]] = []

    added_count = 0
    deleted_count = 0
    modified_count = 0
    unchanged_count = 0
    inline_span_budget = 1000

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                ia = i1 + k
                jb = j1 + k
                la_num, la_txt, _ = entries_a[ia]
                lb_num, lb_txt, _ = entries_b[jb]
                rows.append({
                    "row_id": len(rows),
                    "type": "equal",
                    "left_line": la_num,
                    "right_line": lb_num,
                    "left_text": la_txt,
                    "right_text": lb_txt,
                    "left_spans": None,
                    "right_spans": None,
                    "left_images": entry_imgs_a.get(ia),
                    "right_images": entry_imgs_b.get(jb),
                })
                unchanged_count += 1
        elif tag == "delete":
            group_start = len(rows)
            for k in range(i1, i2):
                la_num, la_txt, _ = entries_a[k]
                rows.append({
                    "row_id": len(rows),
                    "type": "delete",
                    "left_line": la_num,
                    "right_line": None,
                    "left_text": la_txt,
                    "right_text": "",
                    "left_spans": None,
                    "right_spans": None,
                    "left_images": entry_imgs_a.get(k),
                    "right_images": None,
                })
                deleted_count += 1
            change_groups.append({
                "id": len(change_groups) + 1,
                "row_index": group_start,
                "type": "delete",
                "left_line": entries_a[i1][0],
                "right_line": entries_b[j1][0] if j1 < len(entries_b) else None,
                "summary": entries_a[i1][1].strip()[:90] or "(Línea eliminada)",
                "count": i2 - i1,
            })
        elif tag == "insert":
            group_start = len(rows)
            for k in range(j1, j2):
                lb_num, lb_txt, _ = entries_b[k]
                rows.append({
                    "row_id": len(rows),
                    "type": "insert",
                    "left_line": None,
                    "right_line": lb_num,
                    "left_text": "",
                    "right_text": lb_txt,
                    "left_spans": None,
                    "right_spans": None,
                    "left_images": None,
                    "right_images": entry_imgs_b.get(k),
                })
                added_count += 1
            change_groups.append({
                "id": len(change_groups) + 1,
                "row_index": group_start,
                "type": "insert",
                "left_line": entries_a[i1][0] if i1 < len(entries_a) else None,
                "right_line": entries_b[j1][0],
                "summary": entries_b[j1][1].strip()[:90] or "(Línea añadida)",
                "count": j2 - j1,
            })
        elif tag == "replace":
            group_start = len(rows)
            len_a = i2 - i1
            len_b = j2 - j1
            paired = min(len_a, len_b)
            for k in range(paired):
                ia = i1 + k
                jb = j1 + k
                la_num, la_txt, _ = entries_a[ia]
                lb_num, lb_txt, _ = entries_b[jb]
                if inline_span_budget > 0 and paired <= 120 and (len(la_txt) + len(lb_txt)) <= 800:
                    l_spans, r_spans = _inline_spans(la_txt, lb_txt, granularity=granularity)
                    inline_span_budget -= 1
                else:
                    l_spans, r_spans = None, None
                rows.append({
                    "row_id": len(rows),
                    "type": "replace",
                    "left_line": la_num,
                    "right_line": lb_num,
                    "left_text": la_txt,
                    "right_text": lb_txt,
                    "left_spans": l_spans,
                    "right_spans": r_spans,
                    "left_images": entry_imgs_a.get(ia),
                    "right_images": entry_imgs_b.get(jb),
                })
                modified_count += 1
            for k in range(paired, len_a):
                ia = i1 + k
                la_num, la_txt, _ = entries_a[ia]
                rows.append({
                    "row_id": len(rows),
                    "type": "delete",
                    "left_line": la_num,
                    "right_line": None,
                    "left_text": la_txt,
                    "right_text": "",
                    "left_spans": None,
                    "right_spans": None,
                    "left_images": entry_imgs_a.get(ia),
                    "right_images": None,
                })
                deleted_count += 1
            for k in range(paired, len_b):
                jb = j1 + k
                lb_num, lb_txt, _ = entries_b[jb]
                rows.append({
                    "row_id": len(rows),
                    "type": "insert",
                    "left_line": None,
                    "right_line": lb_num,
                    "left_text": "",
                    "right_text": lb_txt,
                    "left_spans": None,
                    "right_spans": None,
                    "left_images": None,
                    "right_images": entry_imgs_b.get(jb),
                })
                added_count += 1
            change_groups.append({
                "id": len(change_groups) + 1,
                "row_index": group_start,
                "type": "replace",
                "left_line": entries_a[i1][0],
                "right_line": entries_b[j1][0],
                "summary": entries_b[j1][1].strip()[:90] or entries_a[i1][1].strip()[:90] or "(Bloque modificado)",
                "count": max(len_a, len_b),
            })

    moved_count = _detect_moved_rows(rows, ignore_whitespace, ignore_case)
    # Adjust deleted/added counts to reflect lines reclassified as moved
    deleted_count = max(0, deleted_count - moved_count)
    added_count = max(0, added_count - moved_count)

    # Semantic Diffs
    semantic_changes: List[Dict[str, Any]] = []
    semantic_kind = None
    if side_a["format"] == "ipynb" and side_b["format"] == "ipynb" and isinstance(side_a["parsed"], list) and isinstance(side_b["parsed"], list):
        semantic_kind = "ipynb"
        cells_a = side_a["parsed"]
        cells_b = side_b["parsed"]
        max_c = max(len(cells_a), len(cells_b))
        for ci in range(max_c):
            ca = cells_a[ci] if ci < len(cells_a) else None
            cb = cells_b[ci] if ci < len(cells_b) else None
            if ca is None and cb is not None:
                semantic_changes.append({"kind": "added", "path": f"Celda #{ci + 1} [{cb['type']}]", "old_value": "", "new_value": cb["source"].strip()[:260]})
            elif cb is None and ca is not None:
                semantic_changes.append({"kind": "removed", "path": f"Celda #{ci + 1} [{ca['type']}]", "old_value": ca["source"].strip()[:260], "new_value": ""})
            elif ca is not None and cb is not None:
                if ca["type"] != cb["type"] or ca["source"] != cb["source"]:
                    semantic_changes.append({
                        "kind": "modified",
                        "path": f"Celda #{ci + 1} [{cb['type']}]",
                        "old_value": ca["source"].strip()[:260],
                        "new_value": cb["source"].strip()[:260],
                    })
    elif side_a["format"] == "json" and side_b["format"] == "json" and side_a["parsed"] is not None and side_b["parsed"] is not None:
        semantic_kind = "json"
        semantic_changes = _diff_json_semantic(side_a["parsed"], side_b["parsed"])
    elif side_a["format"] == "xml" and side_b["format"] == "xml" and side_a["parsed"] is not None and side_b["parsed"] is not None:
        semantic_kind = "xml"
        semantic_changes = _diff_xml_semantic(side_a["parsed"], side_b["parsed"])
    elif side_a["format"] in ("docx", "pdf") and side_b["format"] in ("docx", "pdf"):
        semantic_changes = _diff_word_tables_and_meta(side_a, side_b)
        if semantic_changes:
            semantic_kind = "document"

    warnings = list(side_a.get("warnings", [])) + list(side_b.get("warnings", []))
    can_visual_pdf = bool(
        side_a["format"] == "pdf"
        and side_b["format"] == "pdf"
        and side_a.get("path")
        and side_b.get("path")
    )

    imgs_removed_count = sum(1 for imgs in entry_imgs_a.values() for im in imgs if im["status"] == "removed")
    imgs_added_count = sum(1 for imgs in entry_imgs_b.values() for im in imgs if im["status"] == "added")
    has_images = bool(all_imgs_a or all_imgs_b)

    final_result = {
        "left": {
            "filename": side_a["filename"],
            "format": side_a["format"],
            "line_count": len(raw_a),
            "page_count": side_a.get("page_count"),
            "image_count": len(all_imgs_a),
            "is_scanned_likely": side_a.get("is_scanned_likely", False),
            "metadata": side_a.get("metadata", {}),
        },
        "right": {
            "filename": side_b["filename"],
            "format": side_b["format"],
            "line_count": len(raw_b),
            "page_count": side_b.get("page_count"),
            "image_count": len(all_imgs_b),
            "is_scanned_likely": side_b.get("is_scanned_likely", False),
            "metadata": side_b.get("metadata", {}),
        },
        "cross_format": side_a["format"] != side_b["format"],
        "can_visual_pdf": can_visual_pdf,
        "has_images": has_images,
        "warnings": warnings,
        "stats": {
            "similarity_pct": similarity_pct,
            "added": added_count,
            "deleted": deleted_count,
            "modified": modified_count,
            "moved": moved_count,
            "unchanged": unchanged_count,
            "total_changes": len(change_groups),
            "images_left": len(all_imgs_a),
            "images_right": len(all_imgs_b),
            "images_added": imgs_added_count,
            "images_removed": imgs_removed_count,
            "identical": (
                added_count == 0
                and deleted_count == 0
                and modified_count == 0
                and moved_count == 0
                and imgs_added_count == 0
                and imgs_removed_count == 0
            ),
        },
        "rows": rows,
        "change_groups": change_groups,
        "semantic_kind": semantic_kind,
        "semantic_changes": semantic_changes,
    }
    DIFF_RESULT_CACHE[cache_key] = final_result
    while len(DIFF_RESULT_CACHE) > DIFF_RESULT_CACHE_MAX:
        DIFF_RESULT_CACHE.popitem(last=False)
    return final_result


# ---------------------------------------------------------------------------
# Visual PDF Pixel-Diff Overlay Engine (PyMuPDF + OpenCV + NumPy)
# ---------------------------------------------------------------------------

def generate_pdf_visual_diff(
    left_pdf_path: str,
    right_pdf_path: str,
    dpi: int = 120,
    max_pages: int = 80,
    progress_cb: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Renders matching pages of two PDFs and computes pixel-level visual differences.
    Generates 3 images per page:
      - left_url: Original page
      - right_url: Modified page
      - overlay_url: Visual red/green difference highlight with bounding boxes around changed regions
    """
    import cv2
    import numpy as np

    if not os.path.exists(left_pdf_path) or not os.path.exists(right_pdf_path):
        raise FileNotFoundError("Ambos archivos PDF deben existir en disco para la comparación visual.")

    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(_get_diff_cache_dir(), f"vis_{task_id}")
    os.makedirs(task_dir, exist_ok=True)

    doc_a = fitz.open(left_pdf_path)
    doc_b = fitz.open(right_pdf_path)
    if doc_a.needs_pass or doc_b.needs_pass:
        doc_a.close()
        doc_b.close()
        raise ValueError("Uno de los PDFs está protegido con contraseña.")

    pages_out: List[Dict[str, Any]] = []
    total_pages = min(max(len(doc_a), len(doc_b)), max_pages)
    scale = dpi / 72.0
    mat = fitz.Matrix(scale, scale)

    try:
        for i in range(total_pages):
            if progress_cb:
                progress_cb(i, total_pages, f"Comparando visualmente página {i + 1} de {total_pages}")
            has_a = i < len(doc_a)
            has_b = i < len(doc_b)

            img_a = None
            img_b = None

            if has_a:
                pix_a = doc_a[i].get_pixmap(matrix=mat, alpha=False)
                img_a = np.frombuffer(pix_a.samples, dtype=np.uint8).reshape(pix_a.height, pix_a.width, 3)
            if has_b:
                pix_b = doc_b[i].get_pixmap(matrix=mat, alpha=False)
                img_b = np.frombuffer(pix_b.samples, dtype=np.uint8).reshape(pix_b.height, pix_b.width, 3)

            if img_a is None and img_b is not None:
                img_a = np.full_like(img_b, 255)
            elif img_b is None and img_a is not None:
                img_b = np.full_like(img_a, 255)

            # Pad to identical canvas size if dimensions differ slightly
            h = max(img_a.shape[0], img_b.shape[0])
            w = max(img_a.shape[1], img_b.shape[1])

            canvas_a = np.full((h, w, 3), 255, dtype=np.uint8)
            canvas_b = np.full((h, w, 3), 255, dtype=np.uint8)
            canvas_a[: img_a.shape[0], : img_a.shape[1]] = img_a
            canvas_b[: img_b.shape[0], : img_b.shape[1]] = img_b

            # Compute pixel differences
            gray_a = cv2.cvtColor(canvas_a, cv2.COLOR_RGB2GRAY)
            gray_b = cv2.cvtColor(canvas_b, cv2.COLOR_RGB2GRAY)
            diff = cv2.absdiff(gray_a, gray_b)
            _, mask = cv2.threshold(diff, 22, 255, cv2.THRESH_BINARY)

            changed_pixels = int(np.count_nonzero(mask))
            total_pixels = int(h * w)
            diff_ratio = (changed_pixels / max(1, total_pixels)) * 100.0
            similarity = round(max(0.0, 100.0 - diff_ratio * 2.5), 1)
            if changed_pixels == 0:
                similarity = 100.0

            # Build crisp red/green visual highlight overlay
            # Base faded B page so context stays legible
            overlay = cv2.addWeighted(canvas_b, 0.72, np.full_like(canvas_b, 255), 0.28, 0)
            # Removed ink (darker in A than B -> Red)
            removed_mask = (gray_a.astype(np.int16) + 22) < gray_b.astype(np.int16)
            # Added ink (darker in B than A -> Green)
            added_mask = (gray_b.astype(np.int16) + 22) < gray_a.astype(np.int16)

            overlay[removed_mask] = [239, 68, 68]   # Red ink
            overlay[added_mask] = [22, 163, 74]     # Green ink

            # Draw translucent bounding boxes around changed regions for instant visual scanning
            regions_count = 0
            if changed_pixels > 0:
                kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (18, 10))
                dilated = cv2.dilate(mask, kernel, iterations=2)
                contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for cnt in contours:
                    rx, ry, rw, rh = cv2.boundingRect(cnt)
                    if rw * rh < 120:
                        continue
                    regions_count += 1
                    cv2.rectangle(overlay, (rx, ry), (rx + rw, ry + rh), (220, 38, 38), 2)

            left_fname = f"p{i+1}_left.jpg"
            right_fname = f"p{i+1}_right.jpg"
            ov_fname = f"p{i+1}_diff.jpg"

            cv2.imwrite(os.path.join(task_dir, left_fname), cv2.cvtColor(canvas_a, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), 85])
            cv2.imwrite(os.path.join(task_dir, right_fname), cv2.cvtColor(canvas_b, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), 85])
            cv2.imwrite(os.path.join(task_dir, ov_fname), cv2.cvtColor(overlay, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), 88])

            status = "identical" if changed_pixels == 0 else ("added_page" if not has_a else ("removed_page" if not has_b else "changed"))
            pages_out.append({
                "page_num": i + 1,
                "status": status,
                "similarity_pct": similarity,
                "changed_regions": regions_count,
                "left_url": f"/cache/diff/vis_{task_id}/{left_fname}",
                "right_url": f"/cache/diff/vis_{task_id}/{right_fname}",
                "overlay_url": f"/cache/diff/vis_{task_id}/{ov_fname}",
                "width": w,
                "height": h,
            })
    finally:
        doc_a.close()
        doc_b.close()

    return {
        "task_id": task_id,
        "total_pages_left": len(doc_a) if not doc_a.is_closed else total_pages,
        "pages": pages_out,
        "changed_pages_count": sum(1 for p in pages_out if p["status"] != "identical"),
    }


# ---------------------------------------------------------------------------
# Offline Report Exporters (Standalone HTML, PDF Redline, Markdown, Patch)
# ---------------------------------------------------------------------------

def _render_spans_html(spans: Optional[List[Dict[str, str]]], fallback_text: str) -> str:
    if not spans:
        return html.escape(fallback_text or "")
    parts = []
    for sp in spans:
        val = html.escape(sp["v"])
        if sp["t"] == "delete":
            parts.append(f'<mark class="hl-del">{val}</mark>')
        elif sp["t"] == "insert":
            parts.append(f'<mark class="hl-ins">{val}</mark>')
        else:
            parts.append(val)
    return "".join(parts)


def export_diff_report(diff_result: Dict[str, Any], export_format: str = "html", only_changes: bool = False) -> Tuple[str, str, str]:
    """
    Generates an offline exportable diff report in HTML, PDF Redline, Markdown, or Unified Patch.
    Returns: (abs_path, download_url, filename)
    """
    task_id = uuid.uuid4().hex[:8]
    out_dir = os.path.join(_get_diff_cache_dir(), f"rep_{task_id}")
    os.makedirs(out_dir, exist_ok=True)

    left_name = diff_result["left"]["filename"]
    right_name = diff_result["right"]["filename"]
    stats = diff_result["stats"]
    rows = diff_result["rows"]
    if only_changes:
        rows = [r for r in rows if r["type"] != "equal"]

    fmt = export_format.lower()

    if fmt == "patch":
        fname = f"Diff_Report_{task_id}.patch"
        out_path = os.path.join(out_dir, fname)
        lines_a = [r["left_text"] for r in diff_result["rows"] if r["left_line"] is not None]
        lines_b = [r["right_text"] for r in diff_result["rows"] if r["right_line"] is not None]
        patch_text = "\n".join(
            difflib.unified_diff(lines_a, lines_b, fromfile=left_name, tofile=right_name, lineterm="")
        )
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(patch_text or "# Sin diferencias detectadas\n")
        return out_path, f"/cache/diff/rep_{task_id}/{fname}", fname

    if fmt == "md":
        fname = f"Diff_Report_{task_id}.md"
        out_path = os.path.join(out_dir, fname)
        md_lines = [
            f"# Reporte de Comparación — iCanScan Diff Studio",
            "",
            f"- **Original (A):** `{left_name}` ({diff_result['left']['format'].upper()})",
            f"- **Modificado (B):** `{right_name}` ({diff_result['right']['format'].upper()})",
            f"- **Similitud:** **{stats['similarity_pct']}%**",
            f"- **Resumen:** `+{stats['added']}` añadidos | `-{stats['deleted']}` eliminados | `~{stats['modified']}` modificados | `⇄{stats['moved']}` movidos",
            "",
        ]
        sem = diff_result.get("semantic_changes") or []
        if sem:
            md_lines.append("## Cambios Estructurales")
            md_lines.append("| Tipo | Ruta / Celda | Valor Anterior | Valor Nuevo |")
            md_lines.append("| :--- | :--- | :--- | :--- |")
            for sc in sem[:200]:
                ov = str(sc["old_value"]).replace("|", "\\|")
                nv = str(sc["new_value"]).replace("|", "\\|")
                md_lines.append(f"| `{sc['kind']}` | `{sc['path']}` | {ov} | {nv} |")
            md_lines.append("")

        md_lines.append("## Diferencias Línea por Línea")
        md_lines.append("```diff")
        for r in rows[:3000]:
            t = r["type"]
            if t == "equal":
                md_lines.append(f"  {r['left_text']}")
            elif t in ("delete", "moved_from"):
                md_lines.append(f"- {r['left_text']}")
            elif t in ("insert", "moved_to"):
                md_lines.append(f"+ {r['right_text']}")
            elif t == "replace":
                md_lines.append(f"- {r['left_text']}")
                md_lines.append(f"+ {r['right_text']}")
        md_lines.append("```")
        with open(out_path, "w", encoding="utf-8") as f:
            f.write("\n".join(md_lines))
        return out_path, f"/cache/diff/rep_{task_id}/{fname}", fname

    if fmt == "pdf":
        fname = f"Diff_Redline_{task_id}.pdf"
        out_path = os.path.join(out_dir, fname)
        _export_diff_to_pdf(diff_result, rows, out_path)
        return out_path, f"/cache/diff/rep_{task_id}/{fname}", fname

    # Default: Standalone Interactive HTML Report
    fname = f"Diff_Report_{task_id}.html"
    out_path = os.path.join(out_dir, fname)

    tr_html = []
    for r in rows[:5000]:
        rtype = r["type"]
        l_num = r["left_line"] if r["left_line"] is not None else ""
        r_num = r["right_line"] if r["right_line"] is not None else ""
        l_cell = _render_spans_html(r.get("left_spans"), r.get("left_text", ""))
        r_cell = _render_spans_html(r.get("right_spans"), r.get("right_text", ""))
        tr_html.append(
            f'<tr class="row-{rtype}">'
            f'<td class="ln">{l_num}</td><td class="code">{l_cell}</td>'
            f'<td class="ln">{r_num}</td><td class="code">{r_cell}</td>'
            f"</tr>"
        )

    sem_html = ""
    sem = diff_result.get("semantic_changes") or []
    if sem:
        s_rows = "".join(
            f'<tr><td><span class="badge b-{html.escape(s["kind"])}">{html.escape(s["kind"])}</span></td>'
            f'<td><code>{html.escape(s["path"])}</code></td>'
            f'<td><code>{html.escape(str(s["old_value"]))}</code></td>'
            f'<td><code>{html.escape(str(s["new_value"]))}</code></td></tr>'
            for s in sem[:300]
        )
        sem_html = f"""
        <h2>Cambios Estructurales ({len(sem)})</h2>
        <table class="sem-table">
          <thead><tr><th>Tipo</th><th>Ruta / Celda</th><th>Anterior</th><th>Nuevo</th></tr></thead>
          <tbody>{s_rows}</tbody>
        </table>
        """

    doc_html = f"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Reporte Diff — {html.escape(left_name)} vs {html.escape(right_name)}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #fdfbf7; color: #2d2d2d; margin: 24px; }}
  .header {{ background: #fff; border: 2px solid #2d2d2d; border-radius: 10px; padding: 18px 24px; box-shadow: 4px 4px 0 #2d2d2d; margin-bottom: 20px; }}
  .header h1 {{ margin: 0 0 8px 0; font-size: 1.45rem; }}
  .meta {{ display: flex; flex-wrap: wrap; gap: 16px; font-size: 0.95rem; }}
  .pill {{ display: inline-block; padding: 3px 10px; border-radius: 6px; border: 1.5px solid #2d2d2d; font-weight: 700; font-size: 0.85rem; }}
  .p-sim {{ background: #fff9c4; }} .p-add {{ background: #dcfce7; color: #166534; }} .p-del {{ background: #fee2e2; color: #991b1b; }} .p-mod {{ background: #fef3c7; color: #92400e; }} .p-mov {{ background: #dbeafe; color: #1e40af; }}
  table.diff {{ width: 100%; border-collapse: collapse; background: #fff; border: 2px solid #2d2d2d; font-family: Consolas, 'Cascadia Code', monospace; font-size: 12.5px; table-layout: fixed; }}
  table.diff th {{ background: #f4f1ea; border-bottom: 2px solid #2d2d2d; padding: 8px; text-align: left; }}
  table.diff td {{ border-bottom: 1px solid #ece7de; padding: 3px 8px; vertical-align: top; white-space: pre-wrap; word-break: break-word; }}
  td.ln {{ width: 46px; color: #888; text-align: right; background: #faf8f4; border-right: 1px solid #e5e0d8; user-select: none; }}
  tr.row-delete td.code:nth-child(2) {{ background: #fef2f2; color: #991b1b; }}
  tr.row-insert td.code:nth-child(4) {{ background: #f0fdf4; color: #166534; }}
  tr.row-replace td.code:nth-child(2) {{ background: #fef2f2; }}
  tr.row-replace td.code:nth-child(4) {{ background: #f0fdf4; }}
  tr.row-moved_from td.code:nth-child(2), tr.row-moved_to td.code:nth-child(4) {{ background: #eff6ff; color: #1e40af; }}
  mark.hl-del {{ background: #fecaca; color: #7f1d1d; padding: 0 2px; border-radius: 3px; }}
  mark.hl-ins {{ background: #bbf7d0; color: #14532d; padding: 0 2px; border-radius: 3px; }}
  table.sem-table {{ width: 100%; border-collapse: collapse; margin-bottom: 24px; background: #fff; border: 2px solid #2d2d2d; font-size: 0.9rem; }}
  table.sem-table th, table.sem-table td {{ border: 1px solid #ddd; padding: 6px 10px; text-align: left; word-break: break-word; }}
  table.sem-table th {{ background: #f4f1ea; }}
  .badge {{ padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 0.78rem; text-transform: uppercase; }}
  .b-added {{ background: #dcfce7; color: #166534; }} .b-removed {{ background: #fee2e2; color: #991b1b; }} .b-modified, .b-type_changed {{ background: #fef3c7; color: #92400e; }}
</style>
</head>
<body>
  <div class="header">
    <h1>iCanScan Diff Studio — Reporte de Cambios (100% Offline)</h1>
    <div class="meta">
      <span><strong>Original (A):</strong> {html.escape(left_name)}</span>
      <span><strong>Modificado (B):</strong> {html.escape(right_name)}</span>
      <span class="pill p-sim">Similitud: {stats['similarity_pct']}%</span>
      <span class="pill p-add">+{stats['added']} añadidos</span>
      <span class="pill p-del">-{stats['deleted']} eliminados</span>
      <span class="pill p-mod">~{stats['modified']} modificados</span>
      <span class="pill p-mov">⇄{stats['moved']} movidos</span>
    </div>
  </div>
  {sem_html}
  <table class="diff">
    <thead>
      <tr>
        <th style="width:46px">#</th><th>Original: {html.escape(left_name)}</th>
        <th style="width:46px">#</th><th>Modificado: {html.escape(right_name)}</th>
      </tr>
    </thead>
    <tbody>{"".join(tr_html)}</tbody>
  </table>
</body>
</html>"""

    with open(out_path, "w", encoding="utf-8") as f:
        f.write(doc_html)
    return out_path, f"/cache/diff/rep_{task_id}/{fname}", fname


def _export_diff_to_pdf(diff_result: Dict[str, Any], rows: List[Dict[str, Any]], output_path: str) -> None:
    """Renders a clean, color-coded Redline PDF report completely offline using PyMuPDF."""
    pdf = fitz.open()
    try:
        page_w, page_h = 792, 612  # Landscape Letter for comfortable side-by-side / redline reading
        margin = 36
        usable_w = page_w - 2 * margin
        stats = diff_result["stats"]

        def new_page(is_first: bool = False):
            p = pdf.new_page(width=page_w, height=page_h)
            if is_first:
                # Header banner
                p.draw_rect(fitz.Rect(margin, margin, page_w - margin, margin + 54), color=(0.18, 0.18, 0.18), fill=(0.99, 0.98, 0.96), width=1.5)
                p.insert_text((margin + 12, margin + 20), "iCanScan Diff Studio — Reporte Redline de Cambios", fontsize=13, color=(0.18, 0.18, 0.18))
                meta_line = (
                    f"Original (A): {diff_result['left']['filename']}   vs   Modificado (B): {diff_result['right']['filename']}   |   "
                    f"Similitud: {stats['similarity_pct']}%   (+{stats['added']} / -{stats['deleted']} / ~{stats['modified']} / movidos: {stats['moved']})"
                )
                p.insert_text((margin + 12, margin + 40), meta_line[:135], fontsize=8.5, color=(0.3, 0.3, 0.3))
                return p, margin + 68
            return p, margin + 10

        page, y = new_page(is_first=True)
        col_w = (usable_w - 8) / 2.0
        row_h = 14
        fontsize = 8.0

        # Column headers
        page.draw_rect(fitz.Rect(margin, y, margin + col_w, y + 18), color=(0.2, 0.2, 0.2), fill=(0.95, 0.94, 0.91), width=0.8)
        page.draw_rect(fitz.Rect(margin + col_w + 8, y, page_w - margin, y + 18), color=(0.2, 0.2, 0.2), fill=(0.95, 0.94, 0.91), width=0.8)
        page.insert_text((margin + 6, y + 12), f"ORIGINAL: {diff_result['left']['filename']}"[:58], fontsize=8.5, color=(0.15, 0.15, 0.15))
        page.insert_text((margin + col_w + 14, y + 12), f"MODIFICADO: {diff_result['right']['filename']}"[:58], fontsize=8.5, color=(0.15, 0.15, 0.15))
        y += 22

        for r in rows[:2500]:
            if y + row_h > page_h - margin:
                page, y = new_page(is_first=False)

            rtype = r["type"]
            l_fill = (1, 1, 1)
            r_fill = (1, 1, 1)
            l_col = (0.18, 0.18, 0.18)
            r_col = (0.18, 0.18, 0.18)

            if rtype == "delete":
                l_fill, l_col = (0.99, 0.92, 0.92), (0.65, 0.1, 0.1)
            elif rtype == "insert":
                r_fill, r_col = (0.92, 0.99, 0.94), (0.08, 0.45, 0.2)
            elif rtype == "replace":
                l_fill, l_col = (0.99, 0.94, 0.90), (0.6, 0.2, 0.08)
                r_fill, r_col = (0.92, 0.99, 0.94), (0.08, 0.45, 0.2)
            elif rtype in ("moved_from", "moved_to"):
                l_fill = (0.93, 0.96, 1.0) if rtype == "moved_from" else (1, 1, 1)
                r_fill = (0.93, 0.96, 1.0) if rtype == "moved_to" else (1, 1, 1)
                l_col = r_col = (0.12, 0.25, 0.65)

            l_rect = fitz.Rect(margin, y, margin + col_w, y + row_h)
            r_rect = fitz.Rect(margin + col_w + 8, y, page_w - margin, y + row_h)
            page.draw_rect(l_rect, color=(0.88, 0.86, 0.82), fill=l_fill, width=0.3)
            page.draw_rect(r_rect, color=(0.88, 0.86, 0.82), fill=r_fill, width=0.3)

            l_prefix = f"{r['left_line']:>4} | " if r["left_line"] is not None else "     | "
            r_prefix = f"{r['right_line']:>4} | " if r["right_line"] is not None else "     | "
            l_txt = (l_prefix + (r["left_text"] or "").replace("\t", "  "))[:72]
            r_txt = (r_prefix + (r["right_text"] or "").replace("\t", "  "))[:72]

            page.insert_text((margin + 4, y + 10), l_txt, fontsize=fontsize, fontname="cour", color=l_col)
            page.insert_text((margin + col_w + 12, y + 10), r_txt, fontsize=fontsize, fontname="cour", color=r_col)
            y += row_h

        pdf.save(output_path)
    finally:
        pdf.close()

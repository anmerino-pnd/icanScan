import os
import uuid
import time
import logging
from typing import List, Optional
from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel

import shutil
from concurrent.futures import ThreadPoolExecutor
from icanscan import scanner_wia, image_processor, pdf_compressor, pdf_tools, diff_engine

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("icanscan")

app = FastAPI(title="Doc Scan PDF Scanner API", version="1.0.0")

# Enable CORS for local desktop interface and dev server
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://localhost:18472",
        "http://127.0.0.1:18472",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "app://."
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_no_cache_header(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.endswith(".html") or path.endswith(".js") or path.endswith(".css"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

# Setup local scans cache directory
def get_app_data_dir() -> str:
    app_data = os.getenv("LOCALAPPDATA")
    if app_data:
        return os.path.join(app_data, "iCanScan")
    return os.path.join(os.path.expanduser("~"), ".icanscan")

CACHE_DIR = os.path.join(get_app_data_dir(), "scans_cache")
COMPRESS_CACHE_DIR = os.path.join(get_app_data_dir(), "compress_cache")
os.makedirs(CACHE_DIR, exist_ok=True)
os.makedirs(COMPRESS_CACHE_DIR, exist_ok=True)

def _cleanup_old_cache(max_age_hours: int = 24):
    """Purges temporary scan/tool/compressor files older than max_age_hours to prevent disk exhaustion."""
    import shutil
    now = time.time()
    max_age_seconds = max_age_hours * 3600
    cleaned_files = 0
    cleaned_bytes = 0

    for target_dir in [CACHE_DIR, COMPRESS_CACHE_DIR]:
        if not os.path.exists(target_dir):
            continue
        for root, dirs, files in os.walk(target_dir, topdown=False):
            for filename in files:
                filepath = os.path.join(root, filename)
                try:
                    mtime = os.path.getmtime(filepath)
                    if now - mtime > max_age_seconds:
                        size = os.path.getsize(filepath)
                        os.remove(filepath)
                        cleaned_files += 1
                        cleaned_bytes += size
                except Exception as ex:
                    logger.warning(f"Failed removing old cache file {filepath}: {ex}")
            # Remove empty directories inside cache folders
            for dirname in dirs:
                dirpath = os.path.join(root, dirname)
                try:
                    if not os.listdir(dirpath):
                        os.rmdir(dirpath)
                except Exception:
                    pass
    if cleaned_files > 0:
        logger.info(f"Startup cache cleanup: removed {cleaned_files} old files ({round(cleaned_bytes / (1024*1024), 2)} MB).")

@app.on_event("startup")
def on_startup():
    _cleanup_old_cache(max_age_hours=24)

@app.get("/api/health")
def health():
    """Readiness probe used by the Electron shell before loading the UI."""
    return {"ok": True, "frontend": os.path.isdir(FRONTEND_DIST)}

@app.post("/api/cache/clean")
def trigger_cache_clean():
    """Manual trigger to purge all old files from cache."""
    _cleanup_old_cache(max_age_hours=0)
    pdf_tools.clear_thumbnail_cache()
    return {"success": True, "message": "Caché temporal purgado completamente"}

# Mount static directory to serve preview images directly
app.mount("/cache", StaticFiles(directory=CACHE_DIR), name="cache")

# Models
class ScanRequest(BaseModel):
    device_id: str = "virtual-scanner-sim"
    dpi: int = 300
    color_mode: str = "Color"
    paper_size: str = "Letter"
    page_num: int = 1

class AdjustRequest(BaseModel):
    rotation: int = 0
    brightness: float = 0.0
    contrast: float = 0.0
    bw_filter: bool = False

class DeleteRequest(BaseModel):
    page_ids: List[str]

class ExportRequest(BaseModel):
    page_ids: List[str]
    quality_mode: str = "lossless"

class ExtractImagesRequest(BaseModel):
    pdf_path: str
    page_range: str = "todas"
    format_type: str = "PNG"
    dpi: int = 300

class ImagesToPdfRequest(BaseModel):
    image_paths: List[str]
    output_filename: str = "Documento_Unido.pdf"

class SplitPdfRequest(BaseModel):
    pdf_path: str
    range_spec: str = "1"

class MergePdfsRequest(BaseModel):
    pdf_paths: List[str]
    output_filename: str = "Documentos_Combinados.pdf"

class PdfInfoRequest(BaseModel):
    pdf_path: str

class ReorderPageItem(BaseModel):
    original_index: int
    rotation: int = 0

class ReorderRotatePdfRequest(BaseModel):
    pdf_path: str
    page_items: List[ReorderPageItem]
    output_filename: str = "Documento_Reordenado.pdf"

class FormatConvertRequest(BaseModel):
    source_path: str
    conversion_type: str
    output_filename: Optional[str] = None

@app.get("/api/scanners")
def get_scanners():
    return {"scanners": scanner_wia.list_scanners()}

@app.post("/api/scan")
def trigger_scan(request: ScanRequest):
    logger.info(f"Triggering scan for device: {request.device_id}, DPI: {request.dpi}")
    try:
        img = scanner_wia.scan_page(
            device_id=request.device_id,
            dpi=request.dpi,
            color_mode=request.color_mode,
            paper_size=request.paper_size,
            page_num=request.page_num
        )
        
        page_id = uuid.uuid4().hex[:8]
        orig_filename = f"{page_id}_original.png"
        proc_filename = f"{page_id}_processed.png"
        thumb_filename = f"{page_id}_thumb.jpg"
        
        orig_path = os.path.join(CACHE_DIR, orig_filename)
        proc_path = os.path.join(CACHE_DIR, proc_filename)
        thumb_path = os.path.join(CACHE_DIR, thumb_filename)
        
        # Save original once with fast PNG compression and copy to processed (~2x faster)
        img.save(orig_path, format="PNG", compress_level=1)
        shutil.copyfile(orig_path, proc_path)
        
        # Generate fast thumbnail directly from in-memory image (avoids redundant disk read)
        image_processor.generate_thumbnail(proc_path, thumb_path, img_obj=img)
        
        file_size_bytes = os.path.getsize(proc_path)
        
        return {
            "id": page_id,
            "original_url": f"/cache/{orig_filename}",
            "preview_url": f"/cache/{proc_filename}?t={int(time.time()*1000)}",
            "thumbnail_url": f"/cache/{thumb_filename}?t={int(time.time()*1000)}",
            "dpi": request.dpi,
            "width": img.width,
            "height": img.height,
            "size_kb": round(file_size_bytes / 1024, 1),
            "rotation": 0,
            "brightness": 0.0,
            "contrast": 0.0,
            "bw_filter": False
        }
    except Exception as e:
        logger.error(f"Scan error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error durante el escaneo: {str(e)}")

@app.post("/api/pages/{page_id}/adjust")
def adjust_page(page_id: str, request: AdjustRequest):
    orig_path = os.path.join(CACHE_DIR, f"{page_id}_original.png")
    proc_path = os.path.join(CACHE_DIR, f"{page_id}_processed.png")
    thumb_path = os.path.join(CACHE_DIR, f"{page_id}_thumb.jpg")
    
    if not os.path.exists(orig_path):
        raise HTTPException(status_code=404, detail="Página original no encontrada en caché")
        
    try:
        _, new_w, new_h = image_processor.apply_adjustments(
            original_path=orig_path,
            output_path=proc_path,
            rotation=request.rotation,
            brightness=request.brightness,
            contrast=request.contrast,
            bw_filter=request.bw_filter,
            thumb_path=thumb_path
        )
        file_size_bytes = os.path.getsize(proc_path)
        return {
            "id": page_id,
            "preview_url": f"/cache/{page_id}_processed.png?t={int(time.time()*1000)}",
            "thumbnail_url": f"/cache/{page_id}_thumb.jpg?t={int(time.time()*1000)}",
            "width": new_w,
            "height": new_h,
            "rotation": request.rotation,
            "brightness": request.brightness,
            "contrast": request.contrast,
            "bw_filter": request.bw_filter,
            "size_kb": round(file_size_bytes / 1024, 1)
        }
    except Exception as e:
        logger.error(f"Adjustment error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error ajustando la imagen: {str(e)}")

class BatchRotateItem(BaseModel):
    page_id: str
    rotation: int = 0
    brightness: float = 0.0
    contrast: float = 0.0
    bw_filter: bool = False

class BatchRotateRequest(BaseModel):
    items: List[BatchRotateItem]

def _apply_single_batch_item(item: BatchRotateItem) -> Optional[dict]:
    orig_path = os.path.join(CACHE_DIR, f"{item.page_id}_original.png")
    proc_path = os.path.join(CACHE_DIR, f"{item.page_id}_processed.png")
    thumb_path = os.path.join(CACHE_DIR, f"{item.page_id}_thumb.jpg")
    if not os.path.exists(orig_path):
        return None
    _, new_w, new_h = image_processor.apply_adjustments(
        original_path=orig_path,
        output_path=proc_path,
        rotation=item.rotation,
        brightness=item.brightness,
        contrast=item.contrast,
        bw_filter=item.bw_filter,
        thumb_path=thumb_path,
    )
    ts = int(time.time() * 1000)
    return {
        "id": item.page_id,
        "preview_url": f"/cache/{item.page_id}_processed.png?t={ts}",
        "thumbnail_url": f"/cache/{item.page_id}_thumb.jpg?t={ts}",
        "width": new_w,
        "height": new_h,
        "rotation": item.rotation,
        "brightness": item.brightness,
        "contrast": item.contrast,
        "bw_filter": item.bw_filter,
        "size_kb": round(os.path.getsize(proc_path) / 1024, 1),
    }

@app.post("/api/pages/batch-adjust")
def batch_adjust_pages(request: BatchRotateRequest):
    if not request.items:
        return {"success": True, "updated": []}
    workers = min(4, max(1, os.cpu_count() or 2), len(request.items))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        results = list(ex.map(_apply_single_batch_item, request.items))
    updated = [r for r in results if r is not None]
    return {"success": True, "updated": updated}

@app.post("/api/pages/delete")
def delete_pages(request: DeleteRequest):
    deleted = []
    for pid in request.page_ids:
        for ext in ["_original.png", "_processed.png", "_thumb.jpg"]:
            path = os.path.join(CACHE_DIR, f"{pid}{ext}")
            if os.path.exists(path):
                try:
                    os.remove(path)
                except Exception as e:
                    logger.warning(f"Failed to delete {path}: {e}")
        deleted.append(pid)
    return {"success": True, "deleted": deleted}

class ImportPagesRequest(BaseModel):
    file_paths: List[str]

def _import_file_to_pages(file_path: str) -> List[dict]:
    """Converts a local image or PDF file into one or more Studio scan page entries."""
    from PIL import Image
    import fitz
    created_pages = []
    if not os.path.exists(file_path):
        return created_pages
    lower = file_path.lower()
    if lower.endswith(".pdf"):
        doc = fitz.open(file_path)
        dpi_target = 200 if len(doc) > 10 else 300
        scale = dpi_target / 72.0
        matrix = fitz.Matrix(scale, scale)
        for page in doc:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            page_id = uuid.uuid4().hex[:8]
            orig_filename = f"{page_id}_original.png"
            proc_filename = f"{page_id}_processed.png"
            thumb_filename = f"{page_id}_thumb.jpg"
            orig_path = os.path.join(CACHE_DIR, orig_filename)
            proc_path = os.path.join(CACHE_DIR, proc_filename)
            thumb_path = os.path.join(CACHE_DIR, thumb_filename)
            img.save(orig_path, format="PNG", compress_level=1)
            shutil.copyfile(orig_path, proc_path)
            image_processor.generate_thumbnail(proc_path, thumb_path, img_obj=img)
            file_size_bytes = os.path.getsize(proc_path)
            created_pages.append({
                "id": page_id,
                "original_url": f"/cache/{orig_filename}",
                "preview_url": f"/cache/{proc_filename}?t={int(time.time()*1000)}",
                "thumbnail_url": f"/cache/{thumb_filename}?t={int(time.time()*1000)}",
                "dpi": dpi_target,
                "width": img.width,
                "height": img.height,
                "size_kb": round(file_size_bytes / 1024, 1),
                "rotation": 0,
                "brightness": 0.0,
                "contrast": 0.0,
                "bw_filter": False
            })
        doc.close()
    else:
        with Image.open(file_path) as raw_img:
            img = raw_img.convert("RGB")
            dpi_info = raw_img.info.get("dpi")
            dpi_val = int(dpi_info[0]) if isinstance(dpi_info, (tuple, list)) and dpi_info[0] else 300
            page_id = uuid.uuid4().hex[:8]
            orig_filename = f"{page_id}_original.png"
            proc_filename = f"{page_id}_processed.png"
            thumb_filename = f"{page_id}_thumb.jpg"
            orig_path = os.path.join(CACHE_DIR, orig_filename)
            proc_path = os.path.join(CACHE_DIR, proc_filename)
            thumb_path = os.path.join(CACHE_DIR, thumb_filename)
            img.save(orig_path, format="PNG", compress_level=1)
            shutil.copyfile(orig_path, proc_path)
            image_processor.generate_thumbnail(proc_path, thumb_path, img_obj=img)
            file_size_bytes = os.path.getsize(proc_path)
            created_pages.append({
                "id": page_id,
                "original_url": f"/cache/{orig_filename}",
                "preview_url": f"/cache/{proc_filename}?t={int(time.time()*1000)}",
                "thumbnail_url": f"/cache/{thumb_filename}?t={int(time.time()*1000)}",
                "dpi": dpi_val,
                "width": img.width,
                "height": img.height,
                "size_kb": round(file_size_bytes / 1024, 1),
                "rotation": 0,
                "brightness": 0.0,
                "contrast": 0.0,
                "bw_filter": False
            })
    return created_pages

@app.post("/api/pages/import")
def import_pages_from_paths(request: ImportPagesRequest):
    pages = []
    for p in request.file_paths:
        try:
            pages.extend(_import_file_to_pages(p))
        except Exception as e:
            logger.error(f"Error importing {p} into studio: {e}", exc_info=True)
    return {"success": True, "pages": pages}

@app.post("/api/pages/import-upload")
def import_pages_from_upload(files: List[UploadFile] = File(...)):
    import shutil
    upload_dir = os.path.join(CACHE_DIR, "imports", str(uuid.uuid4()))
    os.makedirs(upload_dir, exist_ok=True)
    pages = []
    for file in files:
        try:
            file_path = os.path.join(upload_dir, file.filename)
            with open(file_path, "wb") as buffer:
                shutil.copyfileobj(file.file, buffer)
            pages.extend(_import_file_to_pages(file_path))
        except Exception as e:
            logger.error(f"Error importing uploaded file {file.filename}: {e}", exc_info=True)
    return {"success": True, "pages": pages}

@app.post("/api/export/pdf")
def export_pdf(request: ExportRequest):
    if not request.page_ids:
        raise HTTPException(status_code=400, detail="No se seleccionaron hojas para exportar")
        
    page_paths = [os.path.join(CACHE_DIR, f"{pid}_processed.png") for pid in request.page_ids]
    missing = [p for p in page_paths if not os.path.exists(p)]
    if missing:
        raise HTTPException(status_code=400, detail=f"Faltan imágenes en caché: {missing}")
        
    timestamp = time.strftime("%Y%m%d_%H%M%S")
    output_filename = f"DocScan_{timestamp}.pdf"
    output_path = os.path.join(CACHE_DIR, output_filename)
    
    try:
        image_processor.export_to_pdf(
            page_paths=page_paths,
            output_pdf_path=output_path,
            quality_mode=request.quality_mode
        )
        return FileResponse(
            path=output_path,
            filename=output_filename,
            media_type="application/pdf"
        )
    except Exception as e:
        logger.error(f"PDF export error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error generando PDF: {str(e)}")

@app.post("/api/session/clear")
def clear_session():
    count = 0
    for file in os.listdir(CACHE_DIR):
        if file.endswith((".png", ".pdf", ".jpg", ".jpeg")):
            try:
                os.remove(os.path.join(CACHE_DIR, file))
                count += 1
            except Exception:
                pass
    return {"success": True, "cleared_files": count}

class SaveToPathRequest(BaseModel):
    page_ids: List[str]
    quality_mode: str = "lossless"
    target_path: str

@app.post("/api/export/save-to-path")
def export_pdf_to_path(request: SaveToPathRequest):
    if not request.page_ids:
        raise HTTPException(status_code=400, detail="No se seleccionaron hojas para exportar")
    if not request.target_path:
        raise HTTPException(status_code=400, detail="Ruta de destino inválida")
        
    page_paths = [os.path.join(CACHE_DIR, f"{pid}_processed.png") for pid in request.page_ids]
    missing = [p for p in page_paths if not os.path.exists(p)]
    if missing:
        raise HTTPException(status_code=400, detail=f"Faltan imágenes en caché: {missing}")
        
    try:
        image_processor.export_to_pdf(
            page_paths=page_paths,
            output_pdf_path=request.target_path,
            quality_mode=request.quality_mode
        )
        return {"success": True, "saved_to": request.target_path}
    except Exception as e:
        logger.error(f"PDF save-to-path error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error guardando PDF: {str(e)}")

# Compression Models & Routes
class CompressRegisterRequest(BaseModel):
    file_paths: List[str]

class CompressProcessRequest(BaseModel):
    file_ids: List[str]
    mode: str = "drive_25mb"

class CompressZipRequest(BaseModel):
    file_ids: List[str]

@app.post("/api/compress/register")
def register_pdfs_for_compression(request: CompressRegisterRequest):
    registered = []
    for path_str in request.file_paths:
        try:
            info = pdf_compressor.get_file_info(path_str)
            registered.append(info)
        except Exception as e:
            logger.warning(f"Could not register file {path_str}: {e}")
    return {"files": list(pdf_compressor.COMPRESS_REGISTRY.values()), "newly_registered": registered}

@app.get("/api/compress/files")
def get_compress_files():
    return {"files": list(pdf_compressor.COMPRESS_REGISTRY.values())}

@app.delete("/api/compress/files/{file_id}")
def delete_compress_file(file_id: str):
    pdf_compressor.remove_file(file_id)
    return {"files": list(pdf_compressor.COMPRESS_REGISTRY.values())}

@app.post("/api/compress/process")
def process_pdf_compression(request: CompressProcessRequest):
    def _run_one(fid: str):
        try:
            return pdf_compressor.compress_pdf(fid, mode=request.mode)
        except Exception as e:
            logger.error(f"Error compressing {fid}: {e}")
            return None

    workers = min(3, max(1, len(request.file_ids)))
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            list(ex.map(_run_one, request.file_ids))
    else:
        for fid in request.file_ids:
            _run_one(fid)
    return {"files": list(pdf_compressor.COMPRESS_REGISTRY.values())}

@app.get("/api/compress/download/{file_id}")
def download_compressed_pdf(file_id: str):
    if file_id not in pdf_compressor.COMPRESS_REGISTRY:
        raise HTTPException(status_code=404, detail="Archivo no encontrado")
    info = pdf_compressor.COMPRESS_REGISTRY[file_id]
    path_to_send = info.get("compressed_path") or info.get("original_path")
    if not path_to_send or not os.path.exists(path_to_send):
        raise HTTPException(status_code=404, detail="Archivo no disponible en disco")
    filename = f"comprimido_{info['filename']}" if info.get("compressed_path") else info['filename']
    return FileResponse(path=path_to_send, media_type="application/pdf", filename=filename)

@app.post("/api/compress/download-zip")
def download_compressed_zip(request: CompressZipRequest):
    try:
        zip_path = pdf_compressor.create_zip_archive(request.file_ids)
        return FileResponse(path=zip_path, media_type="application/zip", filename="Documentos_Comprimidos_Drive.zip")
    except Exception as e:
        logger.error(f"Error creating ZIP: {e}")
        raise HTTPException(status_code=500, detail=f"Error al generar ZIP: {str(e)}")

class CompressSaveZipRequest(BaseModel):
    file_ids: List[str]
    target_path: str

@app.post("/api/compress/save-zip-to-path")
def save_compressed_zip_to_path(request: CompressSaveZipRequest):
    try:
        import shutil
        zip_path = pdf_compressor.create_zip_archive(request.file_ids)
        target_dir = os.path.dirname(request.target_path)
        if target_dir:
            os.makedirs(target_dir, exist_ok=True)
        shutil.copyfile(zip_path, request.target_path)
        return {"success": True, "saved_path": request.target_path}
    except Exception as e:
        logger.error(f"Error saving ZIP to path: {e}")
        raise HTTPException(status_code=500, detail=f"Error al guardar ZIP: {str(e)}")

@app.post("/api/compress/upload")
def upload_pdfs_for_compression(files: List[UploadFile] = File(...)):
    import shutil
    upload_dir = os.path.join(COMPRESS_CACHE_DIR, "uploads", str(uuid.uuid4()))
    os.makedirs(upload_dir, exist_ok=True)
    registered = []
    for file in files:
        if not file.filename.lower().endswith(".pdf"):
            continue
        try:
            file_path = os.path.join(upload_dir, file.filename)
            with open(file_path, "wb") as buffer:
                shutil.copyfileobj(file.file, buffer)
            info = pdf_compressor.get_file_info(file_path, original_filename=file.filename)
            registered.append(info)
        except Exception as e:
            logger.warning(f"Could not register uploaded file {file.filename}: {e}")
    return {"files": list(pdf_compressor.COMPRESS_REGISTRY.values()), "newly_registered": registered}

class ImageThumbnailsRequest(BaseModel):
    image_paths: List[str]

@app.post("/api/tools/image-thumbnails")
def get_image_thumbnails(request: ImageThumbnailsRequest):
    from PIL import Image
    task_id = uuid.uuid4().hex[:8]
    task_dir = os.path.join(pdf_tools._get_tools_cache_dir(), task_id)
    os.makedirs(task_dir, exist_ok=True)
    items = []
    for idx, p in enumerate(request.image_paths):
        if not os.path.exists(p):
            continue
        try:
            with Image.open(p) as img:
                w, h = img.size
                thumb_name = f"img_thumb_{idx}_{uuid.uuid4().hex[:6]}.jpg"
                thumb_path = os.path.join(task_dir, thumb_name)
                image_processor.generate_thumbnail(p, thumb_path, max_dim=600, img_obj=img)
                items.append({
                    "path": p,
                    "filename": os.path.basename(p),
                    "preview_url": f"/cache/tools/{task_id}/{thumb_name}",
                    "width": w,
                    "height": h,
                    "size_kb": round(os.path.getsize(p) / 1024, 1)
                })
        except Exception as e:
            logger.warning(f"Could not generate preview for {p}: {e}")
            items.append({
                "path": p,
                "filename": os.path.basename(p),
                "preview_url": None,
                "width": 0,
                "height": 0,
                "size_kb": 0
            })
    return {"success": True, "items": items}

@app.post("/api/tools/pdf-info")
def get_pdf_info(request: PdfInfoRequest):
    try:
        import fitz
        if not os.path.exists(request.pdf_path):
            raise HTTPException(status_code=404, detail="Archivo PDF no encontrado en el servidor")
        doc = fitz.open(request.pdf_path)
        info = {
            "page_count": len(doc),
            "filename": os.path.basename(request.pdf_path),
            "size_mb": round(os.path.getsize(request.pdf_path) / (1024 * 1024), 2),
            "size_kb": round(os.path.getsize(request.pdf_path) / 1024, 1)
        }
        doc.close()
        return {"success": True, "info": info}
    except Exception as e:
        logger.error(f"Error getting PDF info: {e}")
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/tools/upload-temp")
def upload_temp_files(files: List[UploadFile] = File(...)):
    """Receives uploaded files via web input when absolute filesystem paths are not accessible (runs in threadpool to avoid blocking event loop)."""
    try:
        import shutil
        import fitz
        upload_dir = os.path.join(CACHE_DIR, "tools", "uploads", str(uuid.uuid4()))
        os.makedirs(upload_dir, exist_ok=True)
        paths = []
        info_dict = {}
        for file in files:
            file_path = os.path.join(upload_dir, file.filename)
            with open(file_path, "wb") as buffer:
                shutil.copyfileobj(file.file, buffer)
            paths.append(file_path)
            if file.filename.lower().endswith(".pdf"):
                try:
                    doc = fitz.open(file_path)
                    info_dict[file_path] = {
                        "page_count": len(doc),
                        "filename": file.filename,
                        "size_mb": round(os.path.getsize(file_path) / (1024 * 1024), 2),
                        "size_kb": round(os.path.getsize(file_path) / 1024, 1)
                    }
                    doc.close()
                except Exception as ex:
                    logger.error(f"Error reading uploaded pdf info: {ex}")
        return {"success": True, "paths": paths, "info_dict": info_dict}
    except Exception as e:
        logger.error(f"Error uploading temp files: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/extract-images")
def extract_images_from_pdf(request: ExtractImagesRequest):
    try:
        items, zip_path, task_id = pdf_tools.extract_pdf_pages_to_images(
            pdf_path=request.pdf_path,
            range_spec=request.page_range,
            format_type=request.format_type,
            dpi=request.dpi
        )
        zip_url = f"/cache/tools/{task_id}/{os.path.basename(zip_path)}"
        return {"success": True, "items": items, "zip_url": zip_url, "task_id": task_id}
    except Exception as e:
        logger.error(f"Error extracting images: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/images-to-pdf")
def convert_images_to_pdf(request: ImagesToPdfRequest):
    try:
        output_path, url, size_mb = pdf_tools.images_to_pdf(
            image_paths=request.image_paths,
            output_filename=request.output_filename
        )
        return {"success": True, "url": url, "size_mb": size_mb, "filename": os.path.basename(output_path)}
    except Exception as e:
        logger.error(f"Error converting images to PDF: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/split-pdf")
def split_pdf_multi_ranges(request: SplitPdfRequest):
    try:
        items, zip_path, task_id = pdf_tools.split_or_extract_pdf_ranges(
            pdf_path=request.pdf_path,
            range_spec=request.range_spec
        )
        zip_url = f"/cache/tools/{task_id}/{os.path.basename(zip_path)}"
        return {"success": True, "items": items, "zip_url": zip_url, "task_id": task_id}
    except Exception as e:
        logger.error(f"Error splitting PDF: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/merge-pdfs")
def merge_multiple_pdfs(request: MergePdfsRequest):
    try:
        output_path, url, size_mb, total_pages = pdf_tools.merge_pdfs(
            pdf_paths=request.pdf_paths,
            output_filename=request.output_filename
        )
        return {
            "success": True,
            "url": url,
            "size_mb": size_mb,
            "page_count": total_pages,
            "filename": os.path.basename(output_path)
        }
    except Exception as e:
        logger.error(f"Error merging PDFs: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/pdf-thumbnails")
def get_pdf_thumbnails(request: PdfInfoRequest):
    try:
        pages, task_id = pdf_tools.get_pdf_pages_thumbnails(request.pdf_path)
        return {"success": True, "pages": pages, "task_id": task_id}
    except Exception as e:
        logger.error(f"Error generating PDF thumbnails: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/reorder-rotate-pdf")
def reorder_rotate_pdf_endpoint(request: ReorderRotatePdfRequest):
    try:
        items = [{"original_index": item.original_index, "rotation": item.rotation} for item in request.page_items]
        output_path, url, size_mb, total_pages = pdf_tools.reorder_and_rotate_pdf(
            pdf_path=request.pdf_path,
            page_items=items,
            output_filename=request.output_filename
        )
        return {
            "success": True,
            "url": url,
            "size_mb": size_mb,
            "page_count": total_pages,
            "filename": os.path.basename(output_path)
        }
    except Exception as e:
        logger.error(f"Error reordering/rotating PDF: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/tools/convert-format")
def convert_format_endpoint(request: FormatConvertRequest):
    try:
        ctype = request.conversion_type
        spath = request.source_path
        out_name = request.output_filename or ""
        
        if ctype == "pdf_to_word":
            output_path, url, size_mb = pdf_tools.convert_pdf_to_word(spath, out_name or "Documento.docx")
        elif ctype == "word_to_pdf":
            output_path, url, size_mb = pdf_tools.convert_word_to_pdf(spath, out_name or "Documento.pdf")
        elif ctype == "pdf_to_pptx":
            output_path, url, size_mb = pdf_tools.convert_pdf_to_pptx(spath, out_name or "Presentacion.pptx")
        elif ctype == "pptx_to_pdf":
            output_path, url, size_mb = pdf_tools.convert_pptx_to_pdf(spath, out_name or "Presentacion.pdf")
        elif ctype == "pdf_to_excel":
            output_path, url, size_mb = pdf_tools.convert_pdf_to_excel(spath, out_name or "HojaDeCalculo.xlsx")
        elif ctype == "excel_to_pdf":
            output_path, url, size_mb = pdf_tools.convert_excel_to_pdf(spath, out_name or "HojaDeCalculo.pdf")
        else:
            raise HTTPException(status_code=400, detail=f"Tipo de conversión desconocido: {ctype}")
            
        return {
            "success": True,
            "url": url,
            "size_mb": size_mb,
            "filename": os.path.basename(output_path)
        }
    except Exception as e:
        logger.error(f"Error converting file format: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

class ToolSaveToPathRequest(BaseModel):
    source_url: str
    target_path: str

@app.post("/api/tools/save-to-path")
def save_tool_output_to_path(request: ToolSaveToPathRequest):
    try:
        import shutil
        rel_path = request.source_url.lstrip("/")
        if rel_path.startswith("cache/tools/"):
            parts = rel_path.split("/")
            if len(parts) < 4:
                raise HTTPException(status_code=400, detail="URL de herramientas inválida")
            source_file = os.path.join(pdf_tools._get_tools_cache_dir(), parts[2], parts[3])
        elif rel_path.startswith("cache/compress/") or rel_path.startswith("api/compress/download/"):
            file_id = rel_path.split("/")[-1]
            if file_id in pdf_compressor.COMPRESS_REGISTRY:
                info = pdf_compressor.COMPRESS_REGISTRY[file_id]
                source_file = info.get("compressed_path") or info.get("original_path")
            else:
                raise HTTPException(status_code=404, detail="Archivo no encontrado en registro")
        elif rel_path.startswith("cache/"):
            # /cache is mounted from CACHE_DIR (in %LOCALAPPDATA%), not from the source tree
            source_file = os.path.join(CACHE_DIR, *rel_path.split("/")[1:])
        else:
            raise HTTPException(status_code=400, detail="URL de origen no soportada")
            
        if not source_file:
            raise HTTPException(status_code=404, detail="El archivo no existe")
            
        source_file_abs = os.path.abspath(source_file)
        tools_dir = os.path.abspath(pdf_tools._get_tools_cache_dir())
        cache_dir = os.path.abspath(CACHE_DIR)
        compress_dir = os.path.abspath(COMPRESS_CACHE_DIR)
        
        valid_source = False
        for allowed in [tools_dir, cache_dir, compress_dir]:
            try:
                if os.path.commonpath([allowed, source_file_abs]) == allowed:
                    valid_source = True
                    break
            except ValueError:
                pass
                
        if not valid_source or not os.path.exists(source_file_abs):
            raise HTTPException(status_code=403, detail="Acceso no permitido al archivo solicitado")
            
        target_dir = os.path.dirname(request.target_path)
        if target_dir:
            os.makedirs(target_dir, exist_ok=True)
            
        shutil.copyfile(source_file_abs, request.target_path)
        return {"success": True, "saved_path": request.target_path}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error saving tool output to path: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/tools/download/{task_id}/{filename}")
def download_tool_file(task_id: str, filename: str):
    tools_dir = os.path.abspath(pdf_tools._get_tools_cache_dir())
    file_path = os.path.abspath(os.path.join(tools_dir, task_id, filename))
    try:
        if os.path.commonpath([tools_dir, file_path]) != tools_dir or not os.path.exists(file_path):
            raise HTTPException(status_code=404, detail="Archivo no encontrado o acceso restringido")
    except ValueError:
        raise HTTPException(status_code=400, detail="Ruta inválida")
    return FileResponse(path=file_path, filename=filename)

# ---------------------------------------------------------------------------
# Document & Structured File Diff Studio Endpoints (100% Offline & Serverless)
# ---------------------------------------------------------------------------

class DiffCompareRequest(BaseModel):
    left_path: Optional[str] = None
    right_path: Optional[str] = None
    left_text: Optional[str] = None
    right_text: Optional[str] = None
    left_name: str = "Original"
    right_name: str = "Modificado"
    format_hint: str = "auto"
    granularity: str = "word"  # word | char
    ignore_whitespace: bool = False
    ignore_case: bool = False
    ignore_blank_lines: bool = False
    sort_keys: bool = True
    ignore_comments: bool = True


class DiffVisualPdfRequest(BaseModel):
    left_path: str
    right_path: str
    dpi: int = 120


class DiffExportRequest(BaseModel):
    left_path: Optional[str] = None
    right_path: Optional[str] = None
    left_text: Optional[str] = None
    right_text: Optional[str] = None
    left_name: str = "Original"
    right_name: str = "Modificado"
    format_hint: str = "auto"
    granularity: str = "word"
    ignore_whitespace: bool = False
    ignore_case: bool = False
    ignore_blank_lines: bool = False
    sort_keys: bool = True
    ignore_comments: bool = True
    export_format: str = "html"  # html | pdf | md | patch
    only_changes: bool = False
    target_path: Optional[str] = None


@app.post("/api/diff/upload-side")
def upload_diff_side_file(file: UploadFile = File(...)):
    """Saves an uploaded document/data file to the local diff cache for offline comparison."""
    try:
        upload_dir = os.path.join(diff_engine._get_diff_cache_dir(), "uploads", uuid.uuid4().hex[:8])
        os.makedirs(upload_dir, exist_ok=True)
        safe_name = os.path.basename(file.filename or "documento.txt")
        file_path = os.path.join(upload_dir, safe_name)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)
        fmt = diff_engine.detect_format(safe_name)
        return {
            "success": True,
            "path": file_path,
            "filename": safe_name,
            "format": fmt,
            "size_kb": round(os.path.getsize(file_path) / 1024, 1),
        }
    except Exception as e:
        logger.error(f"Error uploading diff side file: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/diff/compare")
def compare_diff_documents(request: DiffCompareRequest):
    try:
        result = diff_engine.compare_documents(
            left_path=request.left_path,
            right_path=request.right_path,
            left_text=request.left_text,
            right_text=request.right_text,
            left_name=request.left_name,
            right_name=request.right_name,
            format_hint=request.format_hint,
            granularity=request.granularity,
            ignore_whitespace=request.ignore_whitespace,
            ignore_case=request.ignore_case,
            ignore_blank_lines=request.ignore_blank_lines,
            sort_keys=request.sort_keys,
            ignore_comments=request.ignore_comments,
        )
        return {"success": True, **result}
    except Exception as e:
        logger.error(f"Diff comparison error: {e}", exc_info=True)
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/diff/visual-pdf")
def diff_visual_pdf(request: DiffVisualPdfRequest):
    try:
        result = diff_engine.generate_pdf_visual_diff(
            left_pdf_path=request.left_path,
            right_pdf_path=request.right_path,
            dpi=max(72, min(200, request.dpi)),
        )
        return {"success": True, **result}
    except Exception as e:
        logger.error(f"Visual PDF diff error: {e}", exc_info=True)
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/diff/export")
def export_diff_report_endpoint(request: DiffExportRequest):
    try:
        diff_res = diff_engine.compare_documents(
            left_path=request.left_path,
            right_path=request.right_path,
            left_text=request.left_text,
            right_text=request.right_text,
            left_name=request.left_name,
            right_name=request.right_name,
            format_hint=request.format_hint,
            granularity=request.granularity,
            ignore_whitespace=request.ignore_whitespace,
            ignore_case=request.ignore_case,
            ignore_blank_lines=request.ignore_blank_lines,
            sort_keys=request.sort_keys,
            ignore_comments=request.ignore_comments,
        )
        out_path, url, filename = diff_engine.export_diff_report(
            diff_res,
            export_format=request.export_format,
            only_changes=request.only_changes,
        )
        if request.target_path:
            target_dir = os.path.dirname(request.target_path)
            if target_dir:
                os.makedirs(target_dir, exist_ok=True)
            shutil.copyfile(out_path, request.target_path)
            return {"success": True, "saved_path": request.target_path, "filename": os.path.basename(request.target_path), "url": url}
        return {"success": True, "url": url, "filename": filename}
    except Exception as e:
        logger.error(f"Diff report export error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


# Mount built React frontend static distribution
# In packaged mode, Electron passes the real path via env var; in dev, use the relative path.
FRONTEND_DIST = os.environ.get(
    "FRONTEND_DIST_PATH",
    os.path.join(os.path.abspath(os.path.dirname(__file__)), "..", "..", "frontend", "dist")
)
if os.path.isdir(FRONTEND_DIST):
    logger.info(f"Mounting frontend static files from: {FRONTEND_DIST}")
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="frontend")
else:
    logger.error(f"FRONTEND_DIST directory does NOT exist: {FRONTEND_DIST}. The UI will not load.")

class DesktopApi:
    def __init__(self):
        self.window = None

    def save_file_dialog(self, suggested_filename: str = "descarga.pdf") -> str:
        """Opens native Windows Save As dialog with dynamic filter based on suggested extension."""
        if not self.window:
            return ""
        try:
            import webview
            ext = suggested_filename.split(".")[-1].lower() if "." in suggested_filename else "pdf"
            if ext == "pdf":
                file_types = ("Documento PDF (*.pdf)", "Todos los archivos (*.*)")
            elif ext == "zip":
                file_types = ("Archivo ZIP (*.zip)", "Todos los archivos (*.*)")
            elif ext == "png":
                file_types = ("Imagen PNG (*.png)", "Todos los archivos (*.*)")
            elif ext in ["jpg", "jpeg"]:
                file_types = ("Imagen JPG (*.jpg;*.jpeg)", "Todos los archivos (*.*)")
            else:
                file_types = ("Todos los archivos (*.*)",)
            result = self.window.create_file_dialog(
                webview.SAVE_DIALOG,
                directory=os.path.expanduser("~"),
                save_filename=suggested_filename,
                file_types=file_types
            )
            if result and len(result) > 0:
                if isinstance(result, (list, tuple)):
                    return str(result[0])
                return str(result)
        except Exception as e:
            logger.error(f"Error opening pywebview save dialog: {e}")
        return ""

    def save_pdf_dialog(self, suggested_filename: str = "DocScan.pdf") -> str:
        """Opens native Windows Save As dialog and returns the selected filepath."""
        if not self.window:
            return ""
        try:
            import webview
            result = self.window.create_file_dialog(
                webview.SAVE_DIALOG,
                directory=os.path.expanduser("~"),
                save_filename=suggested_filename,
                file_types=("Documento PDF (*.pdf)", "Todos los archivos (*.*)")
            )
            if result and len(result) > 0:
                if isinstance(result, (list, tuple)):
                    return str(result[0])
                return str(result)
        except Exception as e:
            logger.error(f"Error opening pywebview save dialog: {e}")
        return ""

    def open_pdf_dialog(self) -> List[str]:
        """Opens native Windows Open File dialog for multiple PDFs and returns filepaths."""
        if not self.window:
            return []
        try:
            import webview
            result = self.window.create_file_dialog(
                webview.OPEN_DIALOG,
                allow_multiple=True,
                directory=os.path.expanduser("~"),
                file_types=("Documentos PDF (*.pdf)", "Todos los archivos (*.*)")
            )
            if result and len(result) > 0:
                if isinstance(result, (list, tuple)):
                    return [str(p) for p in result]
                return [str(result)]
        except Exception as e:
            logger.error(f"Error opening pywebview open dialog: {e}")
        return []

    def open_image_dialog(self) -> List[str]:
        """Opens native Windows Open File dialog for multiple images (PNG/JPG)."""
        if not self.window:
            return []
        try:
            import webview
            result = self.window.create_file_dialog(
                webview.OPEN_DIALOG,
                allow_multiple=True,
                directory=os.path.expanduser("~"),
                file_types=("Archivos de imagen (*.png;*.jpg;*.jpeg)", "Todos los archivos (*.*)")
            )
            if result and len(result) > 0:
                if isinstance(result, (list, tuple)):
                    return [str(p) for p in result]
                return [str(result)]
        except Exception as e:
            logger.error(f"Error opening pywebview image dialog: {e}")
        return []

desktop_api = DesktopApi()

def start_server():
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="warning")

def main():
    import sys
    if "--server-only" in sys.argv:
        import uvicorn
        logger.info("Starting Doc Scan API Server on http://127.0.0.1:8000")
        uvicorn.run("icanscan.main:app", host="127.0.0.1", port=8000, reload=False)
        return

    import threading
    import webview

    logger.info("Starting background FastAPI server thread...")
    server_thread = threading.Thread(target=start_server, daemon=True)
    server_thread.start()
    
    # Give server 1.5 seconds to bind port cleanly
    time.sleep(1.5)
    
    logger.info("Launching Native Windows Desktop App Window (pywebview)...")
    window = webview.create_window(
        'Doc Scan PDF Scanner - Studio',
        'http://127.0.0.1:8000',
        width=1400,
        height=900,
        min_size=(1050, 650),
        background_color='#0b0d11',
        js_api=desktop_api
    )
    desktop_api.window = window
    webview.start()

if __name__ == "__main__":
    main()

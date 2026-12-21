# iCanScan Studio (v1.5.0)

[![Version](https://img.shields.io/badge/Version-1.5.0-ff4d4d?style=for-the-badge)](https://github.com/anmerino-pnd/icanScan)
[![Electron](https://img.shields.io/badge/Electron-43.1.1-2B2E3A?style=for-the-badge&logo=electron&logoColor=9FEAF9)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19.2.7-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.139.2-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Python](https://img.shields.io/badge/Python-3.10+-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org/)
[![Vite](https://img.shields.io/badge/Vite-8.1.5-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev/)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=for-the-badge)](https://opensource.org/licenses/Apache-2.0)

A high-performance, 100% offline, privacy-first desktop application for professional document scanning, live optical image adjustments, drag-and-drop page organization, bidirectional Office conversions (`PDF ↔ Word / Excel / PowerPoint`), progressive crisp PDF compression, and a built-in **Document & Code Diff Studio** (`Word`, `PDF`, `JSON`, `XML`, `Jupyter Notebooks .ipynb`, `40+ code languages`). Engineered for Windows 10/11 (Microsoft Store MSIX/AppX & standalone desktop) using an isolated Python/FastAPI processing engine and a responsive React 19 + Electron sketchbook interface.

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Key Features (v1.5.0)](#key-features-v150)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Usage Instructions](#usage-instructions)
- [Building & Installing the Microsoft Store MSIX/AppX Package](#building--installing-the-microsoft-store-msixappx-package)
- [API Reference](#api-reference)
- [Privacy Policy](#privacy-policy)
- [License](#license)

---

## Overview

**iCanScan Studio** eliminates subscription paywalls and UI bottlenecks in heavy document workflows by decoupling the user interface from hardware-intensive operations.

By running the UI inside an **Electron 43 / React 19** renderer process and executing heavy image manipulation, Windows WIA hardware communication, Office conversions, and PDF compilation inside an isolated **Python FastAPI (Uvicorn)** background sidecar process, `iCanScan Studio` guarantees 60 FPS UI responsiveness, zero cloud uploads, and deterministic memory management.

---

## Architecture

The application operates using a multi-process sidecar architecture communicating via local HTTP endpoints and Electron Inter-Process Communication (IPC):

```
+---------------------------------------------------------------------------------+
|                               ELECTRON MAIN PROCESS                              |
|  - Spawns frozen `icanscan-backend.exe` sidecar (with safe %TEMP% cwd)          |
|  - Collision-free port negotiation (Port 18472 + exclusive 0.0.0.0/127.0.0.1)   |
|  - Native Windows File Dialogs (dynamic extension filters) & OS Shell Actions   |
+----------------------------------------+----------------------------------------+
                                         |
            +----------------------------+----------------------------+
            | IPC / Preload Bridge                                    | Local HTTP (127.0.0.1:18472)
            v                                                         v
+----------------------------------------+       +----------------------------------------+
|          ELECTRON RENDERER             |       |        PYTHON FASTAPI BACKEND          |
|                                        |       |                                        |
|  - React 19 + Vite 8 Single Page App   |       |  - Windows WIA Hardware Integration    |
|  - 100% Offline Sketchbook Typography  |       |  - Pillow / OpenCV Optical Adjustments |
|  - Native Drag & Drop + @dnd-kit       |       |  - PyMuPDF / pikepdf / img2pdf Engine  |
|  - GPU-Accelerated Optical Studio      |       |  - Bidirectional Office Conversions    |
+----------------------------------------+       +----------------------------------------+
                                                                      |
                                                                      v
                                                 +----------------------------------------+
                                                 |       LOCAL APPDATA WORKSPACE          |
                                                 |  (%LOCALAPPDATA%\iCanScan\scans_cache) |
                                                 +----------------------------------------+
```

---

## Key Features (v1.5.0)

- **Precision Target Size Compression (`Target MB`) & Stepped Reduction (`v1.5.0`):** Set an exact per-file target weight (or apply a cap across an entire batch) with physical readability-floor protection ($MB_{\text{min}}$), Pilot Sampling + Secant rate control, honest strict `Lossless` structural cleanup, multi-core batched transcoding (`im.reduce` / `im.draft`), and a 1-click **"Reduce one more step"** button that always re-encodes from the original PDF to avoid generational blur.
- **Hardware-Aware Session Hub & Hover Tray (`v1.5.0`):** Shared $O(1)$ fingerprint cache (`doc_cache.py`) with adaptive RAM/disk LRU budgets (`8 GB / 16 GB / 32 GB+` profiles) and a hover-expanded **"In My Session"** binder tray (`SessionFilesDrawer`) for multi-selecting and dragging files across all 4 tabs without re-uploading.
- **Non-Blocking Async Job Engine with Live ETA & Universal Cancellation (`v1.5.0`):** Local heavy-task semaphore (`HEAVY_LOCK = 1`), smoothed ETA (`eta_sec`) + progress bars on every heavy task, background tab switching with direct sub-tool return (`GlobalJobPill`), and instant cancellation across 100% of operations (including page-by-page `pdf2docx`).
- **Zero-Credential Google Drive & Email Sharing (`v1.5.0`):** Auto-detects local Google Drive for Desktop folders for 1-click native saving, opens Google Drive Web with pre-staged files, and shares via Outlook/Windows MAPI (auto-attached) or Gmail Web / Outlook Web using Win32 `CF_HDROP` clipboard placement for instant `Ctrl+V` attachment.
- **Document, Illustrated Manual & Continuous-Scroll Visual PDF Diff (`v1.5.0`):** Compare **Word (`.docx`), PDF, JSON, XML, Jupyter Notebooks (`.ipynb`), 40+ source code formats, and plain text** completely offline—including **Cross-Format `Word ↔ PDF`**, inline manual images with Lightbox zoom, **continuous vertical scroll Visual PDF pixel diff** (Red/Green overlay, A/B Curtain slider, Side-by-Side), sliding $O(1)$ DOM virtualization for 30,000+ row books, and offline **PDF Redline / Interactive HTML / Markdown / `.patch`** export.
- **High-Speed Engine & Batch Rotation (`v1.4.0`):** Lossless orthogonal 90°/180°/270° transposes (~10× faster), fast PNG compression (`compress_level=1`), native PyMuPDF `libjpeg-turbo` thumbnails (4×–6× faster) with bounded LRU caching, parallel batch compression & PDF export, and 1-click **Batch Rotate +90°** for multiple selected sheets.
- **Scan + Import Hybrid Desk:** In addition to capturing from physical WIA scanners, users can **import existing PDFs and images (`.pdf`, `.png`, `.jpg`, `.webp`, `.bmp`)** directly onto the scanning table to rotate, adjust brightness/contrast, apply B&W laser thresholding, reorder sheets, and export unified PDFs.
- **Universal Native Drag & Drop (`v1.3.0`):** Drag and drop files directly from Windows Explorer into the **Scanning Table**, **Drive 25MB Compressor**, or any active **PDF/Office Tool** powered by Electron's `webUtils.getPathForFile`.
- **Quick Post-Save Shell Actions (`v1.3.0`):** Every save confirmation modal now includes instant **"Open File"** and **"Show in Explorer"** buttons alongside dynamic native Save As extension filters (`.pdf`, `.zip`, `.docx`, `.xlsx`, `.pptx`, `.png`, `.jpg`).
- **Keyboard-Driven Productivity (`v1.3.0`):** Full keyboard shortcut support in the workspace (`Ctrl+A` to select all sheets, `Delete`/`Backspace` to remove selected sheets, `Ctrl+E`/`Ctrl+S` to export PDF, `←`/`→` to navigate sheets in the Optical Studio, and `Escape` to close modals).
- **100% Offline Sketchbook Aesthetic (`v1.3.0`):** Warm dotted-paper palette (`#fdfbf7`), organic hand-drawn borders, tape/tack accents, and locally bundled `.woff2` fonts (`Kalam` and `Patrick Hand`) for zero external network requests.
- **Instant GPU-Accelerated Optical Studio:** Real-time browser GPU filters (`brightness`, `contrast`, `rotation`, and `B&W binarization threshold`) at 60 FPS with LQIP (Low Quality Image Placeholder) preloading, automatic rotated dimension tracking, and Fit-to-Screen scaling.
- **8-in-1 PDF & Office Toolkit with Interactive Visual Previews:**
  1. **Reorder & Rotate PDF Pages:** Drag-and-drop page cards with 90° rotation badges and high-res Lightbox inspection.
  2. **PDF ↔ Word (`.docx`):** Bidirectional conversion with table/paragraph structure preservation.
  3. **PDF ↔ Excel (`.xlsx`):** Automatic table detection and multi-sheet spreadsheet generation.
  4. **PDF ↔ PowerPoint (`.pptx`):** High-resolution widescreen slide deck conversion.
  5. **Extract PDF Pages to Images:** Interactive thumbnail gallery where **clicking any page thumbnail toggles its selection** in real time before exporting to lossless PNG or JPG (`150`, `300`, `600` DPI) inside a `.zip` bundle.
  6. **Images to PDF Union:** Real-time photo thumbnail previews with drag-and-drop sequence ordering.
  7. **Multi-Range PDF Split:** Live visual grouping cards showing exact page strips for each custom range (`1-3, 4, 5-10`).
  8. **Merge / Combine Multiple PDFs:** Document cards featuring horizontal scrollable page thumbnail strips.
- **Smart PDF Compressor (Drive 25MB / Balanced / Extreme):** Batch PDF compression with real-time original vs. compressed size metrics, Drive `< 25 MB` status stamps, and native `.zip` archive export.
- **Complete Bilingual i18n (`ES` ↔ `EN`):** Instant language switching across every view, modal, and tool without losing active session state.

---

## Technology Stack

### Core & Backend
- **Python 3.10+ & FastAPI / Uvicorn**: High-performance REST API sidecar (`127.0.0.1:18472`).
- **PyInstaller 6**: Frozen `--onedir` standalone backend executable (`icanscan-backend.exe`) optimized for instant cold start inside MSIX containers.
- **PyMuPDF (`fitz`), `pikepdf` & `img2pdf`**: PDF parsing, rasterization, compression, and lossless compilation.
- **Pillow & OpenCV (`cv2`)**: Raster image manipulation, adaptive thresholding, and thumbnail generation.
- **`pdf2docx`, `python-docx`, `openpyxl`, `python-pptx`**: Offline Office document conversion engines.
- **`pywin32`**: Windows COM bridge for WIA hardware scanner drivers and Office automation.

### Frontend & Desktop
- **React 19 & Vite 8**: Fast UI rendering and production bundling.
- **Electron 43 & `electron-builder`**: Native desktop shell, IPC bridge, and Windows AppX/MSIX packaging.
- **`@dnd-kit`**: Performant drag-and-drop sorting for pages and documents.
- **Lucide React**: Crisp vector iconography.

---

## Project Structure

```text
icanScan/
├── assets/                        # Brand icons and store screenshots
│   ├── icons/                     # Master .ico, .png, and .ttf assets
│   └── screenshots/               # Store listing visual assets
├── docs/                          # Extended documentation and articles
│   └── MEDIUM_ARTICLE.md          # Medium publication draft
├── frontend/                      # React 19 + Vite + Electron project
│   ├── electron/                  # Electron main process, preload, and AppX visual assets
│   │   ├── appx/                  # Microsoft Store tile & splash assets
│   │   ├── loading.html           # Instant branded startup splash screen
│   │   ├── main.cjs               # Main process: sidecar lifecycle, port check, IPC handlers
│   │   └── preload.cjs            # Context bridge for dialogs, shell, and Drag & Drop paths
│   ├── public/
│   │   └── fonts/                 # Locally bundled Kalam & Patrick Hand (.woff2) fonts
│   ├── src/                       # React components, i18n context, and CSS design system
│   │   ├── components/            # Studio, Compressor, PDF Tools, and Modal components
│   │   └── i18n/                  # Complete ES/EN translation dictionaries
│   ├── package.json               # Frontend dependencies and electron-builder config
│   └── vite.config.js             # Vite bundler configuration
├── scripts/                       # Automation, launcher, and MSIX packaging scripts
│   ├── build_and_sign_msix.ps1    # Full pipeline: icons -> PyInstaller -> Vite -> AppX/MSIX -> sign
│   ├── install_local_msix.ps1     # Enables Windows sideloading policy, trusts cert, installs MSIX
│   ├── generate_appx_icons.ps1    # Generates Microsoft Store tile assets from master icon
│   ├── Iniciar_IcanScan_Como_App.bat          # Windows quick-launcher from source
│   ├── Crear_Acceso_Directo_En_Escritorio.bat # Creates desktop shortcut for source mode
│   └── Iniciar_IcanScan_Linux_Mac.sh          # Linux & macOS quick-launcher from source
├── src/
│   └── icanscan/                  # Python FastAPI backend package
│       ├── main.py                # FastAPI routes, session/cache management, static serving
│       ├── paths.py               # Centralized %LOCALAPPDATA% cache & log path resolver
│       ├── doc_cache.py           # Unified O(1) cross-tab session hub & hardware-aware LRU cache
│       ├── job_manager.py         # Local async heavy-task semaphore, ETA estimator & cancellation
│       ├── share_helper.py        # Zero-credential Google Drive & Win32 MAPI/CF_HDROP sharing
│       ├── scanner_wia.py         # Windows Image Acquisition (WIA) hardware driver interface
│       ├── image_processor.py     # Optical adjustments, thumbnails, and lossless PDF export
│       ├── pdf_compressor.py      # Multi-core Target MB & progressive PDF compressor
│       ├── pdf_tools.py           # 8-in-1 PDF & Office conversion/manipulation suite
│       └── diff_engine.py         # Offline Document/Manual/Code/Visual-PDF Diff Studio engine
├── store_listing/                 # Homogenized bilingual (EN/ES) Microsoft Store assets
│   ├── store_listing_en.txt       # Partner Center listing (English: description, features, keywords, legal)
│   ├── store_listing_es.txt       # Partner Center listing (Spanish: description, features, keywords, legal)
│   ├── release_notes.txt          # Cumulative bilingual "What's new" version log
│   └── screenshots/               # Parity screenshot folders (en/ and es/) with captions
├── backend_entry.py               # Standalone PyInstaller entry point with parent-PID watchdog
├── icanscan_backend.spec          # PyInstaller build specification (MSIX-hardened & slimmed)
├── PRIVACY_POLICY.md              # Bilingual (ES/EN) Microsoft Store Privacy Policy
├── SPEC.md                        # Technical optimization & feature specification
├── pyproject.toml                 # Python project metadata (v1.5.0) and dependencies
├── uv.lock                        # Deterministic Python lockfile
├── LICENSE                        # Apache License 2.0
└── README.md                      # Project documentation
```

---

## Prerequisites

1. **Operating System:** Windows 10 (build 17763+) or Windows 11 (recommended for WIA hardware scanners and MSIX packaging). Linux and macOS are supported when running from source.
2. **Python:** Version **3.10+** installed.
3. **Node.js:** Version **20.x+** with `npm`.
4. **`uv` Package Manager:** Installed globally (`pip install uv` or via official installer).

---

## Installation

### 1. Clone the Repository

```bash
git clone https://github.com/anmerino-pnd/icanScan.git
cd icanScan
```

### 2. Synchronize Python Environment

```bash
uv sync
```

### 3. Install Frontend Dependencies

```bash
cd frontend
npm install
cd ..
```

---

## Usage Instructions

### Option A: Launch Desktop App from Source

- **Windows:** Run `scripts\Iniciar_IcanScan_Como_App.bat` (or `cd frontend && npm run app`).
- **Linux / macOS:**
  ```bash
  chmod +x scripts/Iniciar_IcanScan_Linux_Mac.sh
  ./scripts/Iniciar_IcanScan_Linux_Mac.sh
  ```

### Option B: Development Mode with Hot Reload

1. Start the FastAPI server in one terminal:
   ```bash
   uv run python -m uvicorn icanscan.main:app --host 127.0.0.1 --port 8000 --reload
   ```
2. Start the Vite dev server in a second terminal:
   ```bash
   cd frontend
   npm run dev
   ```

---

## Building & Installing the Microsoft Store MSIX/AppX Package

`iCanScan Studio` includes a complete, reproducible PowerShell pipeline in `scripts/` to build, validate, sign, and locally install the Microsoft Store `.appx` / `.msix` package:

1. **Build and Sign the Store Package (`v1.5.0`):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\build_and_sign_msix.ps1
   ```
   This script:
   - Generates compliant Store tile assets in `frontend/electron/appx/` (excluding `BadgeLogo.png` so `<uap:LockScreen>` is never injected without background tasks).
   - Freezes the Python backend (`icanscan_backend.spec`) into `dist-backend/icanscan-backend/`.
   - Compiles the React production bundle (`frontend/dist`) and packages `frontend/dist-app/iCanScan Studio 1.5.0.appx` and `.msix`.
   - Validates `AppxManifest.xml` and signs the package with `signtool.exe`.

2. **Install Locally on Windows (`Add-AppxPackage`):**
   Run in an **Administrator PowerShell** window:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install_local_msix.ps1
   ```

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Readiness probe checked by the Electron main process on startup. |
| `GET` | `/api/scanners` | Lists connected physical WIA scanners + Virtual High-Fidelity Simulator. |
| `POST` | `/api/scan` | Captures a page from the selected scanner (`dpi`, `color_mode`, `paper_size`). |
| `POST` | `/api/pages/import` | Imports local PDFs or images directly onto the Studio scanning table. |
| `POST` | `/api/pages/import-upload` | Fallback multipart upload for importing PDFs/images into Studio. |
| `POST` | `/api/pages/{page_id}/adjust` | Applies rotation, brightness, contrast, and B&W threshold; returns updated dimensions. |
| `POST` | `/api/pages/delete` | Deletes specified pages and their `_original`, `_processed`, and `_thumb` cache files. |
| `POST` | `/api/export/save-to-path` | Compiles and writes the output PDF directly to a chosen native filesystem path. |
| `POST` | `/api/compress/register` | Registers local PDF files in the compression workspace. |
| `POST` | `/api/compress/process` | Compresses PDFs using `drive_25mb`, `medium`, or `extreme` profiles. |
| `POST` | `/api/compress/save-zip-to-path` | Saves compressed PDFs as a `.zip` archive directly to a native path. |
| `POST` | `/api/tools/pdf-thumbnails` | Renders fast cached 100 DPI page thumbnails for PDF preview strips. |
| `POST` | `/api/tools/image-thumbnails` | Generates cached preview thumbnails for local images in *Images to PDF*. |
| `POST` | `/api/tools/reorder-rotate-pdf` | Saves a PDF with custom page ordering, per-page rotation, and deletions. |
| `POST` | `/api/tools/convert-format` | Bidirectional conversions: `pdf_to_word`, `word_to_pdf`, `pdf_to_excel`, `excel_to_pdf`, `pdf_to_pptx`, `pptx_to_pdf`. |
| `POST` | `/api/tools/extract-images` | Extracts selected PDF pages to PNG/JPG (`150`/`300`/`600` DPI) packaged in a `.zip`. |
| `POST` | `/api/tools/images-to-pdf` | Combines multiple images into a single PDF in the user's chosen sequence. |
| `POST` | `/api/tools/split-pdf` | Splits a PDF into multiple documents by custom page ranges (`1-3, 4, 5-10`). |
| `POST` | `/api/pages/batch-adjust` | Applies parallel batch rotation/adjustments to multiple selected sheets. |
| `POST` | `/api/diff/compare` | Compares Word, PDF, JSON, XML, `.ipynb`, code, or text with semantic & moved-block analysis. |
| `POST` | `/api/diff/visual-pdf` | Generates page-by-page pixel-diff highlight overlays and similarity scores for two PDFs. |
| `POST` | `/api/diff/export` | Exports diff reports offline as PDF Redline, Interactive HTML, Markdown, or Unified `.patch`. |
| `POST` | `/api/tools/merge-pdfs` | Merges multiple PDF documents into a single file. |

---

## Privacy Policy

`iCanScan Studio` operates **100% offline** with zero data collection or telemetry. Read the full bilingual privacy policy in [PRIVACY_POLICY.md](file:///C:/Users/panda/Documents/Github/icanScan/PRIVACY_POLICY.md).

---

## License

Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). See [LICENSE](file:///C:/Users/panda/Documents/Github/icanScan/LICENSE) for full details.

---

## Author

Developed by **Angel Merino** (`acedeno00@gmail.com`).

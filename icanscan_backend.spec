# -*- mode: python ; coding: utf-8 -*-
#
# PyInstaller spec for the iCanScan FastAPI backend (Electron sidecar).
#
# Build:   uv run pyinstaller --noconfirm --clean --distpath dist-backend icanscan_backend.spec
# Output:  dist-backend/icanscan-backend/icanscan-backend.exe  (+ _internal/)
#
# Design notes (Microsoft Store / MSIX):
# - ONEDIR, not onefile: onefile re-extracts ~110 MB to %TEMP% on every launch, which on a cold
#   certification VM (with Defender scanning every extracted DLL) can take longer than the
#   Electron startup timeout. Onedir starts in ~1-3 s.
# - Entry point is backend_entry.py (pure uvicorn server). NEVER src/icanscan/main.py: running that
#   as __main__ launches a second pywebview desktop window.
# - MSIX/OPC reserves names like "[Content_Types].xml" and "_rels/.rels". python-docx ships an
#   unzipped template folder with those names (unused at runtime: Document() uses default.docx),
#   which makes MakeAppx fail with 0x8007007b. It is stripped below.
# - console=True so stdout/stderr exist (uvicorn's logger crashes on sys.stdout=None in windowed
#   builds). Electron spawns it with windowsHide:true so no console window is ever shown.

block_cipher = None

hidden_imports = [
    'uvicorn.logging',
    'uvicorn.loops.auto',
    'uvicorn.protocols.http.auto',
    'uvicorn.protocols.http.h11_impl',
    'uvicorn.protocols.websockets.auto',
    'uvicorn.lifespan.on',
    'python_multipart',
    'multipart',
    'win32com.client',
    'pythoncom',
    'pywintypes',
]

# Desktop-only / dev-only modules that are never used by the Electron sidecar.
excludes = [
    'webview', 'bottle', 'proxy_tools',          # pywebview (legacy standalone mode)
    'clr', 'clr_loader', 'pythonnet',            # pywebview .NET backend
    'tkinter', '_tkinter', 'turtle',             # Tk (+ ~6 MB of tcl/tk data)
    'PIL.ImageTk', 'PIL._imagingtk',             # Tk PIL bridge
    'pythonwin', 'win32ui',                      # MFC GUI from pywin32 (unused)
    'setuptools', 'pkg_resources', 'distutils',  # packaging tools (unused at runtime)
    'IPython', 'jupyter', 'notebook', 'matplotlib', 'pytest',
]

a = Analysis(
    ['backend_entry.py'],
    pathex=['src'],
    binaries=[],
    datas=[],
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

def _is_reserved_or_unused(dest_name: str) -> bool:
    p = dest_name.replace('\\', '/').lower()
    return (
        'default-docx-template' in p                 # MSIX-reserved OPC names inside
        or '[content_types].xml' in p
        or '/_rels/' in p or p.endswith('.rels')
        or 'opencv_videoio_ffmpeg' in p              # 30 MB video codec DLL, cv2 is used for images only
        or 'win32ui.pyd' in p or 'pythonwin/' in p   # unused MFC GUI extension
        or '_imagingtk' in p
        or p.startswith('setuptools/') or p.startswith('setuptools\\')
        or p.startswith('_tcl_data') or p.startswith('_tk_data') or p.startswith('tcl8')
    )

a.datas = [d for d in a.datas if not _is_reserved_or_unused(d[0])]
a.binaries = [b for b in a.binaries if not _is_reserved_or_unused(b[0])]

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='icanscan-backend',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,          # UPX increases AV false positives and slows cold start
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon='frontend/electron/icon.ico',
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='icanscan-backend',
)

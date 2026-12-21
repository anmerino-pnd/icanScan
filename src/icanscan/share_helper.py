"""
Zero-Credential Local & Hybrid Sharing Engine for iCanScan Studio (100% Serverless / Microsoft Store Safe).

Provides:
1. Local Google Drive for Desktop auto-detection (G:\\Mi unidad, My Drive, Volume label 'Google Drive').
2. Native Win32 CF_HDROP file clipboard placement (< 2 ms via ctypes, no PowerShell needed) so pressing
   Ctrl+V inside Gmail Web, Outlook Web, or Windows Explorer immediately attaches/pastes the file.
3. Native desktop email draft creation with file pre-attached (Outlook COM -> Win32 Simple MAPI -> clipboard+mailto fallback).
"""

import os
import sys
import shutil
import ctypes
import logging
import threading
import urllib.parse
from ctypes import wintypes
from typing import Any, Dict, List, Optional

from icanscan.paths import get_scans_cache_dir

logger = logging.getLogger(__name__)


def get_share_staging_dir() -> str:
    d = os.path.join(get_scans_cache_dir(), "share_staging")
    os.makedirs(d, exist_ok=True)
    return d


def stage_clean_share_file(source_path: str, preferred_filename: Optional[str] = None) -> str:
    """
    Ensures the file to be shared exists with a clean, human-friendly filename
    (e.g., 'comprimido_Reporte.pdf' instead of an internal UUID temp name).
    """
    if not source_path or not os.path.exists(source_path):
        raise FileNotFoundError("El archivo a compartir no existe en disco.")

    abs_src = os.path.abspath(source_path)
    if not preferred_filename:
        return abs_src

    clean_name = os.path.basename(preferred_filename).strip()
    if not clean_name or clean_name == os.path.basename(abs_src):
        return abs_src

    stage_dir = get_share_staging_dir()
    staged_path = os.path.join(stage_dir, clean_name)
    try:
        if os.path.abspath(staged_path) != abs_src:
            shutil.copy2(abs_src, staged_path)
        return os.path.abspath(staged_path)
    except Exception as ex:
        logger.warning(f"Could not stage clean filename {clean_name}, using original: {ex}")
        return abs_src


def detect_google_drive_desktop() -> Dict[str, Any]:
    """
    Detects locally mounted or synced Google Drive for Desktop folders on Windows
    without requiring any OAuth credentials or cloud API keys.
    """
    candidates: List[str] = []
    seen = set()

    def _add(p: str) -> None:
        if not p:
            return
        norm = os.path.normpath(p)
        key = norm.lower()
        if key not in seen and os.path.isdir(norm):
            seen.add(key)
            candidates.append(norm)

    user_profile = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    for sub in ("Google Drive", "Mi unidad", "My Drive", os.path.join("Google Drive", "Mi unidad"), os.path.join("Google Drive", "My Drive")):
        _add(os.path.join(user_profile, sub))

    if sys.platform == "win32":
        # Check mounted drive letters (Google DriveFS typically mounts G:\Mi unidad or G:\My Drive)
        try:
            bitmask = ctypes.windll.kernel32.GetLogicalDrives()
        except Exception:
            bitmask = 0

        # Prioritize G: first (default Google Drive letter), then D:..Z:
        letters = ["G"] + [chr(ord("D") + i) for i in range(23) if chr(ord("D") + i) != "G"]
        for letter in letters:
            idx = ord(letter) - ord("A")
            if bitmask and not (bitmask & (1 << idx)):
                continue
            root = f"{letter}:\\"
            if not os.path.exists(root):
                continue

            is_gdrive_vol = False
            try:
                vol_buf = ctypes.create_unicode_buffer(261)
                fs_buf = ctypes.create_unicode_buffer(261)
                ok = ctypes.windll.kernel32.GetVolumeInformationW(
                    ctypes.c_wchar_p(root),
                    vol_buf,
                    260,
                    None,
                    None,
                    None,
                    fs_buf,
                    260,
                )
                if ok and "google" in (vol_buf.value or "").lower():
                    is_gdrive_vol = True
            except Exception:
                pass

            for sub_folder in ("Mi unidad", "My Drive", "Mi Unidad"):
                sub_p = os.path.join(root, sub_folder)
                if os.path.isdir(sub_p):
                    _add(sub_p)
            if is_gdrive_vol:
                _add(root)

    return {
        "detected": len(candidates) > 0,
        "primary_folder": candidates[0] if candidates else None,
        "folders": candidates,
    }


def copy_files_to_windows_clipboard(file_paths: List[str]) -> bool:
    """
    Places one or more file paths onto the Windows Clipboard in native CF_HDROP format (format 15).
    Allows instant Ctrl+V file attachment in Gmail Web, Outlook Web, Teams, WhatsApp, and Explorer!
    """
    valid_paths = [os.path.abspath(p) for p in file_paths if p and os.path.exists(p)]
    if not valid_paths or sys.platform != "win32":
        return False

    CF_HDROP = 15
    GMEM_MOVEABLE = 0x0002
    GMEM_ZEROINIT = 0x0040

    class DROPFILES(ctypes.Structure):
        _fields_ = [
            ("pFiles", wintypes.DWORD),
            ("pt_x", wintypes.LONG),
            ("pt_y", wintypes.LONG),
            ("fNC", wintypes.BOOL),
            ("fWide", wintypes.BOOL),
        ]

    # Double-null-terminated UTF-16LE list of file paths
    joined = "\0".join(valid_paths) + "\0\0"
    encoded = joined.encode("utf-16le")
    header_size = ctypes.sizeof(DROPFILES)
    total_size = header_size + len(encoded)

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32 = ctypes.WinDLL("user32", use_last_error=True)

    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.restype = wintypes.BOOL
    kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    kernel32.GlobalFree.restype = ctypes.c_void_p
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL

    h_global = kernel32.GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_size)
    if not h_global:
        return False

    ptr = kernel32.GlobalLock(h_global)
    if not ptr:
        kernel32.GlobalFree(h_global)
        return False

    try:
        df = DROPFILES()
        df.pFiles = header_size
        df.pt_x = 0
        df.pt_y = 0
        df.fNC = False
        df.fWide = True
        ctypes.memmove(ptr, ctypes.byref(df), header_size)
        ctypes.memmove(ptr + header_size, encoded, len(encoded))
    finally:
        kernel32.GlobalUnlock(h_global)

    opened = False
    for _ in range(5):
        if user32.OpenClipboard(None):
            opened = True
            break
        ctypes.windll.kernel32.Sleep(25)

    if not opened:
        kernel32.GlobalFree(h_global)
        return False

    try:
        user32.EmptyClipboard()
        res = user32.SetClipboardData(CF_HDROP, h_global)
        if not res:
            kernel32.GlobalFree(h_global)
            return False
        # Once SetClipboardData succeeds, Windows owns h_global (must NOT free it).
        return True
    finally:
        user32.CloseClipboard()


def _try_outlook_com_compose(abs_path: str, subject: str, body: str) -> bool:
    """Attempts to open a native Microsoft Outlook Classic compose window with the file attached."""
    if sys.platform != "win32":
        return False
    com_inited = False
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        com_inited = True
        outlook = win32com.client.Dispatch("Outlook.Application")
        mail = outlook.CreateItem(0)  # olMailItem
        mail.Subject = subject
        mail.Body = body
        mail.Attachments.Add(abs_path)
        mail.Display(False)
        return True
    except Exception as ex:
        logger.debug(f"Outlook COM compose unavailable: {ex}")
        return False
    finally:
        if com_inited:
            try:
                import pythoncom
                pythoncom.CoUninitialize()
            except Exception:
                pass


def _try_win32_simple_mapi(abs_path: str, filename: str, subject: str, body: str) -> bool:
    """
    Attempts to invoke Win32 Simple MAPI (MAPI32.dll -> MAPISendMailW) asynchronously
    so desktop clients like Thunderbird or MAPI-registered mail apps open with the file attached.
    """
    if sys.platform != "win32":
        return False

    # Check Windows Registry to verify a real MAPI DLL mail client is registered (avoids Windows stub popup)
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Clients\Mail") as k:
            default_client, _ = winreg.QueryValueEx(k, "")
        if not default_client:
            return False
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\Clients\Mail\{default_client}") as ck:
            dll_path, _ = winreg.QueryValueEx(ck, "DLLPath")
            if not dll_path:
                return False
    except Exception:
        return False

    def _mapi_worker() -> None:
        try:
            mapi = ctypes.windll.mapi32

            class MapiFileDescW(ctypes.Structure):
                _fields_ = [
                    ("ulReserved", wintypes.ULONG),
                    ("flFlags", wintypes.ULONG),
                    ("nPosition", wintypes.ULONG),
                    ("lpszPathName", wintypes.LPWSTR),
                    ("lpszFileName", wintypes.LPWSTR),
                    ("lpFileType", ctypes.c_void_p),
                ]

            class MapiMessageW(ctypes.Structure):
                _fields_ = [
                    ("ulReserved", wintypes.ULONG),
                    ("lpszSubject", wintypes.LPWSTR),
                    ("lpszNoteText", wintypes.LPWSTR),
                    ("lpszMessageType", wintypes.LPWSTR),
                    ("lpszDateReceived", wintypes.LPWSTR),
                    ("lpszConversationID", wintypes.LPWSTR),
                    ("flFlags", wintypes.ULONG),
                    ("lpOriginator", ctypes.c_void_p),
                    ("nRecipCount", wintypes.ULONG),
                    ("lpRecips", ctypes.c_void_p),
                    ("nFileCount", wintypes.ULONG),
                    ("lpFiles", ctypes.POINTER(MapiFileDescW)),
                ]

            if hasattr(mapi, "MAPISendMailW"):
                fdesc = MapiFileDescW(0, 0, 0xFFFFFFFF, abs_path, filename, None)
                msg = MapiMessageW(
                    0, subject, body, None, None, None, 0, None, 0, None, 1, ctypes.pointer(fdesc)
                )
                MAPI_DIALOG = 0x00000008
                mapi.MAPISendMailW(0, 0, ctypes.byref(msg), MAPI_DIALOG, 0)
        except Exception as ex:
            logger.debug(f"MAPI worker failed: {ex}")

    t = threading.Thread(target=_mapi_worker, daemon=True)
    t.start()
    return True


def prepare_email_share(
    file_path: str,
    target_client: str = "native",  # 'native' | 'gmail' | 'outlook_web'
    subject: Optional[str] = None,
    body: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Prepares a zero-credential email compose action:
    - Always places the file onto the Windows Clipboard (CF_HDROP) so Ctrl+V attaches it anywhere.
    - For 'native': opens Outlook COM or MAPI with attachment pre-loaded, or falls back to mailto: URL.
    - For 'gmail' / 'outlook_web': returns the compose URL ready to open in the user's default browser.
    """
    abs_path = os.path.abspath(file_path)
    if not os.path.exists(abs_path):
        raise FileNotFoundError("El archivo no está disponible para adjuntar.")

    filename = os.path.basename(abs_path)
    subj = subject or f"Documento: {filename}"
    msg_body = body or f"Hola,\n\nTe comparto el documento '{filename}' generado con iCanScan Studio.\n"

    copied = copy_files_to_windows_clipboard([abs_path])
    q_subj = urllib.parse.quote(subj)
    q_body = urllib.parse.quote(msg_body)

    if target_client == "gmail":
        url = f"https://mail.google.com/mail/?view=cm&fs=1&su={q_subj}&body={q_body}"
        return {
            "success": True,
            "mode": "web_clipboard",
            "client": "gmail",
            "open_url": url,
            "clipboard_copied": copied,
            "file_path": abs_path,
            "filename": filename,
        }

    if target_client == "outlook_web":
        url = f"https://outlook.live.com/mail/0/deeplink/compose?subject={q_subj}&body={q_body}"
        return {
            "success": True,
            "mode": "web_clipboard",
            "client": "outlook_web",
            "open_url": url,
            "clipboard_copied": copied,
            "file_path": abs_path,
            "filename": filename,
        }

    # Native desktop mail client
    if _try_outlook_com_compose(abs_path, subj, msg_body):
        return {
            "success": True,
            "mode": "native_attached",
            "client": "outlook_desktop",
            "open_url": None,
            "clipboard_copied": copied,
            "file_path": abs_path,
            "filename": filename,
        }

    if _try_win32_simple_mapi(abs_path, filename, subj, msg_body):
        return {
            "success": True,
            "mode": "native_attached",
            "client": "mapi_desktop",
            "open_url": None,
            "clipboard_copied": copied,
            "file_path": abs_path,
            "filename": filename,
        }

    # Fallback for Windows 11 New Outlook / Mail app without MAPI DLL: open mailto: + clipboard Ctrl+V!
    mailto_url = f"mailto:?subject={q_subj}&body={q_body}"
    return {
        "success": True,
        "mode": "mailto_clipboard",
        "client": "default_mailto",
        "open_url": mailto_url,
        "clipboard_copied": copied,
        "file_path": abs_path,
        "filename": filename,
    }

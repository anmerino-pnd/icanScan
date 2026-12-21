import { API_BASE } from './api';

export const SESSION_DRAG_MIME = 'application/x-icanscan-session-files';

/**
 * Checks whether a DragEvent carries either native OS files or iCanScan Session Tray files.
 */
export function hasDroppedFilesOrSession(dataTransfer) {
  if (!dataTransfer || !dataTransfer.types) return false;
  const types = Array.from(dataTransfer.types);
  return types.includes('Files') || types.includes(SESSION_DRAG_MIME);
}

/**
 * Extracts session file paths dragged from the Hover Session Drawer (if present).
 */
export function extractSessionDroppedPaths(dataTransfer) {
  if (!dataTransfer) return [];
  try {
    const raw = dataTransfer.getData(SESSION_DRAG_MIME);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === 'string' && p.length > 0) : [];
  } catch {
    return [];
  }
}

/**
 * Extracts real native filesystem paths from a FileList / File[] in Electron (via webUtils.getPathForFile).
 */
export function extractDroppedPaths(fileList) {
  const arr = Array.from(fileList || []);
  return arr
    .map((f) => (window.electronAPI?.getFilePath ? window.electronAPI.getFilePath(f) : f?.path || ''))
    .filter(Boolean);
}

/**
 * Opens the native Electron Open File dialog if available; returns null when running in a standard browser
 * so the caller can fall back to a hidden <input type="file">.
 */
export async function pickNativeFiles(options = {}) {
  if (window.electronAPI && typeof window.electronAPI.openFileDialog === 'function') {
    const paths = await window.electronAPI.openFileDialog(options);
    return Array.isArray(paths) ? paths : [];
  }
  return null;
}

/**
 * Saves a backend-cached file (e.g. /cache/tools/... or /api/compress/download/...) using the native
 * Electron Save As dialog when available, falling back to File System Access API or browser download.
 * Returns { saved: boolean, path: string | null, canceled: boolean }.
 */
export async function saveRemoteFile({ sourceUrl, suggestedName, mimeDescription = 'Archivo', mimeType = 'application/octet-stream', extensions = [] }) {
  if (window.electronAPI && typeof window.electronAPI.saveFileDialog === 'function') {
    const chosenPath = await window.electronAPI.saveFileDialog(suggestedName);
    if (!chosenPath) {
      return { saved: false, path: null, canceled: true };
    }
    const res = await fetch(`${API_BASE}/api/tools/save-to-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_url: sourceUrl, target_path: chosenPath })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Error guardando el archivo en disco.');
    }
    return { saved: true, path: chosenPath, canceled: false };
  }

  const res = await fetch(`${API_BASE}${sourceUrl.startsWith('/') ? sourceUrl : `/${sourceUrl}`}`);
  if (!res.ok) {
    throw new Error('No se pudo descargar el archivo generado.');
  }
  const blob = await res.blob();

  if ('showSaveFilePicker' in window && extensions.length > 0) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: mimeDescription, accept: { [mimeType]: extensions } }]
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { saved: true, path: null, canceled: false };
    } catch (pickerErr) {
      if (pickerErr.name === 'AbortError') {
        return { saved: false, path: null, canceled: true };
      }
    }
  }

  const blobUrl = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(blobUrl);
  return { saved: true, path: null, canceled: false };
}

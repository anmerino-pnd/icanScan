const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

// ---------------------------------------------------------------------------
// Diagnostics. Written to the OS temp dir, which Electron guarantees exists and
// is writable (also inside MSIX). Never throws.
// ---------------------------------------------------------------------------
const DIAG_FILE = (() => {
  try { return path.join(app.getPath('temp'), 'icanscan-startup.log'); } catch (e) { return null; }
})();
function diag(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try { process.stdout.write(line); } catch (e) { /* no console */ }
  if (!DIAG_FILE) return;
  try { fs.appendFileSync(DIAG_FILE, line); } catch (e) { /* ignore */ }
}
try { if (DIAG_FILE) fs.writeFileSync(DIAG_FILE, ''); } catch (e) { /* ignore */ }

process.on('uncaughtException', (err) => diag(`[uncaughtException] ${err && err.stack ? err.stack : err}`));
process.on('unhandledRejection', (reason) => diag(`[unhandledRejection] ${reason && reason.stack ? reason.stack : reason}`));

const PREFERRED_PORT = 18472;         // dedicated port to avoid collisions with port 8000 (other Python servers)
const STARTUP_TIMEOUT_MS = 90000;     // cold start on a fresh VM with antivirus scanning can be slow
const BACKEND_LOG_LIMIT = 64 * 1024;

let mainWindow = null;
let serverProcess = null;
let backendLog = '';
let backendExited = null;             // { code, signal } once the backend process ends
let quitting = false;

// ---------------------------------------------------------------------------
// Single instance: a second launch must not start a second backend.
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(bootstrap);
}

function appendBackendLog(chunk) {
  backendLog += chunk;
  if (backendLog.length > BACKEND_LOG_LIMIT) backendLog = backendLog.slice(-BACKEND_LOG_LIMIT);
}

function isTcpListening(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port, timeout: 400 });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
  });
}

function canBindExclusive(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen({ port, host, exclusive: true });
  });
}

async function isPortFree(port) {
  // On Windows, a process bound to 0.0.0.0:port allows another process to bind 127.0.0.1:port,
  // while hijacking all incoming connections to 127.0.0.1:port!
  // Always check if any listener accepts a TCP connection first, then verify exclusive bind on 0.0.0.0 and 127.0.0.1.
  if (await isTcpListening(port)) return false;
  if (!(await canBindExclusive(port, '0.0.0.0'))) return false;
  if (!(await canBindExclusive(port, '127.0.0.1'))) return false;
  return true;
}

function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen({ port: 0, host: '0.0.0.0', exclusive: true }, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function pickPort() {
  const candidates = [PREFERRED_PORT, 18473, 18474, 8000];
  for (const candidate of candidates) {
    if (await isPortFree(candidate)) return candidate;
    diag(`[port] ${candidate} is busy, trying next candidate`);
  }
  return getEphemeralPort();
}

function startPythonBackend(port) {
  const args = ['--host', '127.0.0.1', '--port', String(port), '--parent-pid', String(process.pid)];

  if (app.isPackaged) {
    const backendDir = path.join(process.resourcesPath, 'backend');
    const backendExe = path.join(backendDir, process.platform === 'win32' ? 'icanscan-backend.exe' : 'icanscan-backend');
    const frontendDistPath = path.join(process.resourcesPath, 'frontend_dist');
    const safeCwd = app.getPath('temp');
    diag(`[backend] exe=${backendExe} exists=${fs.existsSync(backendExe)} cwd=${safeCwd}`);
    diag(`[backend] frontend=${frontendDistPath} exists=${fs.existsSync(path.join(frontendDistPath, 'index.html'))}`);
    serverProcess = spawn(backendExe, args, {
      cwd: safeCwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FRONTEND_DIST_PATH: frontendDistPath,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        TEMP: safeCwd,
        TMP: safeCwd
      }
    });
  } else {
    const rootDir = path.join(__dirname, '..', '..');
    diag(`[backend] dev mode from ${rootDir}`);
    serverProcess = spawn('uv', ['run', 'python', 'backend_entry.py', ...args], {
      cwd: rootDir,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
    });
  }

  serverProcess.stdout.on('data', (d) => appendBackendLog(d.toString()));
  serverProcess.stderr.on('data', (d) => appendBackendLog(d.toString()));
  serverProcess.on('error', (err) => {
    appendBackendLog(`\n[spawn error] ${err.message}\n`);
    diag(`[backend] spawn error: ${err.message}`);
    backendExited = backendExited || { code: -1, signal: null };
  });
  serverProcess.on('exit', (code, signal) => {
    backendExited = { code, signal };
    diag(`[backend] exited code=${code} signal=${signal}`);
  });
}

function probe(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function waitForServer(baseUrl) {
  const start = Date.now();
  while (Date.now() - start < STARTUP_TIMEOUT_MS) {
    if (backendExited) {
      throw new Error(`The processing engine stopped unexpectedly (exit code ${backendExited.code}).`);
    }
    if (await probe(`${baseUrl}/api/health`)) {
      diag(`[backend] ready after ${Date.now() - start} ms`);
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`The processing engine did not respond within ${STARTUP_TIMEOUT_MS / 1000} s.`);
}

function stopBackend() {
  if (!serverProcess || backendExited) return;
  const pid = serverProcess.pid;
  try {
    if (process.platform === 'win32' && pid) {
      execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      serverProcess.kill('SIGTERM');
    }
  } catch (e) { /* already gone */ }
}

function writeStartupErrorLog() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'iCanScan', 'logs'),
    app.getPath('temp')
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'startup-error.log');
      fs.writeFileSync(file, backendLog || 'No backend output was captured.');
      return file;
    } catch (e) { /* try next */ }
  }
  return null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 920,
    minWidth: 380,
    minHeight: 500,
    show: false,
    title: 'iCanScan Studio',
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#0b0d11',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());

  // External links (donations, docs) open in the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  // Automatic recovery if Chromium's renderer process ever hits an OS-level OOM or crash
  // so the user is never stranded on a dead white window.
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    diag(`[renderer] render-process-gone reason=${details?.reason} exitCode=${details?.exitCode}`);
    if (!quitting && mainWindow && details?.reason !== 'clean-exit') {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }, 400);
    }
  });

  // Instant branded splash while the Python engine boots.
  mainWindow.loadFile(path.join(__dirname, 'loading.html'));
}

function registerIpc() {
  ipcMain.handle('dialog:saveFile', async (event, suggestedName = 'DocScan_Reporte.pdf', defaultDir = null) => {
    const cleanBase = path.basename(suggestedName || 'DocScan_Reporte.pdf');
    const ext = (path.extname(cleanBase) || '.pdf').replace('.', '').toLowerCase();
    const filterMap = {
      pdf: { name: 'Documento PDF (*.pdf)', extensions: ['pdf'] },
      zip: { name: 'Archivo comprimido ZIP (*.zip)', extensions: ['zip'] },
      docx: { name: 'Documento Word (*.docx)', extensions: ['docx'] },
      xlsx: { name: 'Hoja de cálculo Excel (*.xlsx)', extensions: ['xlsx'] },
      pptx: { name: 'Presentación PowerPoint (*.pptx)', extensions: ['pptx'] },
      png: { name: 'Imagen PNG (*.png)', extensions: ['png'] },
      jpg: { name: 'Imagen JPEG (*.jpg, *.jpeg)', extensions: ['jpg', 'jpeg'] },
      jpeg: { name: 'Imagen JPEG (*.jpg, *.jpeg)', extensions: ['jpg', 'jpeg'] },
      html: { name: 'Reporte HTML Interactivo (*.html)', extensions: ['html'] },
      md: { name: 'Documento Markdown (*.md)', extensions: ['md'] },
      patch: { name: 'Archivo Unified Diff (*.patch, *.diff)', extensions: ['patch', 'diff'] },
      txt: { name: 'Texto Plano (*.txt)', extensions: ['txt'] },
      json: { name: 'Archivo JSON (*.json)', extensions: ['json'] },
      xml: { name: 'Archivo XML (*.xml)', extensions: ['xml'] }
    };
    const primaryFilter = filterMap[ext] || filterMap.pdf;
    const resolvedDefaultPath =
      defaultDir && fs.existsSync(defaultDir)
        ? path.join(defaultDir, cleanBase)
        : suggestedName;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: defaultDir ? 'Guardar en Google Drive — iCanScan Studio' : 'Guardar Archivo — iCanScan Studio',
      defaultPath: resolvedDefaultPath,
      filters: [
        primaryFilter,
        { name: 'Todos los archivos (*.*)', extensions: ['*'] }
      ]
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.handle('dialog:openFile', async (event, options = {}) => {
    const props = ['openFile'];
    if (options.multiSelections !== false) {
      props.push('multiSelections');
    }
    const defaultFilters = [
      { name: 'Documentos PDF (*.pdf)', extensions: ['pdf'] },
      { name: 'Todos los archivos (*.*)', extensions: ['*'] }
    ];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: options.title || 'Seleccionar Archivos — iCanScan Studio',
      properties: props,
      filters: Array.isArray(options.filters) && options.filters.length > 0 ? options.filters : defaultFilters
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:openImage', async (event, options = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: options.title || 'Seleccionar Imágenes (PNG / JPG)',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Imágenes (*.png, *.jpg, *.jpeg, *.webp, *.bmp)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] },
        { name: 'Todos los archivos (*.*)', extensions: ['*'] }
      ]
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('shell:openPath', async (event, targetPath) => {
    if (!targetPath || !fs.existsSync(targetPath)) return 'File not found';
    return await shell.openPath(targetPath);
  });

  ipcMain.handle('shell:showItemInFolder', async (event, targetPath) => {
    if (!targetPath || !fs.existsSync(targetPath)) return false;
    shell.showItemInFolder(targetPath);
    return true;
  });

  ipcMain.handle('shell:openExternal', async (event, targetUrl) => {
    if (!targetUrl || typeof targetUrl !== 'string') return false;
    if (/^(https?:|mailto:)/i.test(targetUrl)) {
      await shell.openExternal(targetUrl);
      return true;
    }
    return false;
  });
}

async function bootstrap() {
  diag(`[app] v${app.getVersion()} packaged=${app.isPackaged} resources=${process.resourcesPath}`);
  registerIpc();
  createWindow();

  try {
    const port = await pickPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    startPythonBackend(port);
    await waitForServer(baseUrl);

    if (!mainWindow) return; // user closed the splash
    // Make sure a new app version never renders a stale cached UI bundle.
    await mainWindow.webContents.session.clearCache().catch(() => {});
    await mainWindow.loadURL(baseUrl);
    diag('[app] UI loaded');
  } catch (err) {
    diag(`[app] startup failed: ${err && err.stack ? err.stack : err}`);
    if (quitting) return;
    const logFile = writeStartupErrorLog();
    dialog.showErrorBox(
      'iCanScan Studio',
      `iCanScan could not start its local processing engine.\n${err.message}\n\n` +
      `No se pudo iniciar el motor de procesamiento local.\n\n` +
      (logFile ? `Log: ${logFile}` : '')
    );
    app.quit();
  }
}

app.on('before-quit', () => { quitting = true; stopBackend(); });
app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) bootstrap();
});

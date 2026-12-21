const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  saveFileDialog: (suggestedName, defaultDir) => ipcRenderer.invoke('dialog:saveFile', suggestedName, defaultDir),
  openFileDialog: (options) => ipcRenderer.invoke('dialog:openFile', options),
  openImageDialog: (options) => ipcRenderer.invoke('dialog:openImage', options),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('shell:showItemInFolder', targetPath),
  openExternal: (targetUrl) => ipcRenderer.invoke('shell:openExternal', targetUrl),
  getFilePath: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file) || '';
      }
    } catch (e) {
      // ignore
    }
    return (file && file.path) || '';
  }
});

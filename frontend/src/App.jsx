import React, { useState, useEffect, useCallback } from 'react';
import { arrayMove } from '@dnd-kit/sortable';
import ScannerControls from './components/ScannerControls';
import PageGrid from './components/PageGrid';
import PreviewStudioModal from './components/PreviewStudioModal';
import CustomModal from './components/CustomModal';
import PdfCompressorView from './components/PdfCompressorView';
import PdfToolsView from './components/PdfToolsView';
import DocumentDiffView from './components/DocumentDiffView';
import { Layers, Archive, Wrench, GitCompareArrows, Heart, Languages } from 'lucide-react';
import { useLanguage } from './i18n/LanguageContext';

const API_BASE = typeof window !== 'undefined' && window.location.protocol.startsWith('http')
  ? window.location.origin
  : "http://127.0.0.1:8000";

export default function App() {
  const { t, lang, toggleLang } = useLanguage();
  const [scanners, setScanners] = useState([
    { id: 'virtual-scanner-sim', name: 'Escáner Virtual Simulación (300 DPI - Alta Fidelidad)', type: 'virtual' }
  ]);
  const [selectedDevice, setSelectedDevice] = useState('virtual-scanner-sim');
  const [dpi, setDpi] = useState(300);
  const [colorMode, setColorMode] = useState('Color');
  const [paperSize, setPaperSize] = useState('Letter');
  
  const [pages, setPages] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [inspectingPageId, setInspectingPageId] = useState(null);

  const inspectingPage = pages.find(p => p.id === inspectingPageId);
  const inspectingPageIndex = pages.findIndex(p => p.id === inspectingPageId);
  
  const [isScanning, setIsScanning] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isBatchRotating, setIsBatchRotating] = useState(false);
  const [exportQuality, setExportQuality] = useState('lossless');

  // Top navigation tabs
  const [activeTab, setActiveTab] = useState('studio'); // 'studio' | 'compressor' | 'tools' | 'diff'

  // Custom modal state
  const [modalState, setModalState] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'alert',
    onConfirm: null,
    savedPath: null
  });

  const showModal = useCallback(({ title, message, type = 'alert', onConfirm = null, savedPath = null }) => {
    setModalState({ isOpen: true, title, message, type, onConfirm, savedPath });
  }, []);

  // Fetch available hardware scanners
  const fetchScanners = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/scanners`);
      if (res.ok) {
        const data = await res.json();
        const devices = data.scanners || [];
        const uniqueMap = new Map();
        devices.forEach(d => uniqueMap.set(d.id, d));
        if (!uniqueMap.has('virtual-scanner-sim')) {
          uniqueMap.set('virtual-scanner-sim', { 
            id: 'virtual-scanner-sim', 
            name: 'Escáner Virtual Simulación (300 DPI - Alta Fidelidad)', 
            type: 'virtual' 
          });
        }
        const uniqueScanners = Array.from(uniqueMap.values());
        setScanners(uniqueScanners);
        if (uniqueScanners.length > 0 && selectedDevice === 'virtual-scanner-sim') {
          setSelectedDevice(uniqueScanners[0].id);
        }
      }
    } catch (err) {
      console.warn("Could not reach backend API for scanners, using virtual simulation:", err);
    }
  };

  useEffect(() => {
    fetchScanners();
  }, []);

  // Trigger a scan
  const handleScan = async () => {
    setIsScanning(true);
    try {
      const res = await fetch(`${API_BASE}/api/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_id: selectedDevice,
          dpi: dpi,
          color_mode: colorMode,
          paper_size: paperSize,
          page_num: pages.length + 1
        })
      });
      if (res.ok) {
        const newPage = await res.json();
        setPages(prev => [...prev, newPage]);
      } else {
        const err = await res.json().catch(() => ({}));
        showModal({
          title: t('app.errors.scanTitle'),
          message: err.detail || t('app.errors.scanDefault')
        });
      }
    } catch (err) {
      showModal({
        title: t('app.errors.backendTitle'),
        message: t('app.errors.backendMsg')
      });
      console.error(err);
    } finally {
      setIsScanning(false);
    }
  };

  // Import existing images or PDFs into the Studio scanning table
  const importPathsToStudio = async (filePaths) => {
    if (!filePaths || filePaths.length === 0) return;
    setIsImporting(true);
    try {
      const res = await fetch(`${API_BASE}/api/pages/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_paths: filePaths
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.pages && data.pages.length > 0) {
          setPages(prev => [...prev, ...data.pages]);
        }
      } else {
        const err = await res.json().catch(() => ({}));
        showModal({
          title: t('app.errors.importTitle'),
          message: err.detail || t('app.errors.importMsg')
        });
      }
    } catch (err) {
      console.error("Error importing files into Studio:", err);
      showModal({
        title: t('app.errors.importTitle'),
        message: t('app.errors.importMsg')
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportClick = async () => {
    if (window.electronAPI && window.electronAPI.openFileDialog) {
      try {
        const paths = await window.electronAPI.openFileDialog({
          title: t('scanner.importTitle'),
          filters: [
            { name: 'Documentos PDF e Imágenes (PDF, PNG, JPG, WEBP, BMP)', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp'] }
          ]
        });
        if (paths && paths.length > 0) {
          await importPathsToStudio(paths);
        }
      } catch (err) {
        console.error(err);
      }
      return;
    }
    const inputEl = document.getElementById('studio-import-input');
    if (inputEl) inputEl.click();
  };

  const handleDropFiles = async (droppedFiles) => {
    const filesArr = Array.from(droppedFiles || []);
    if (filesArr.length === 0) return;
    const paths = filesArr
      .map(f => (window.electronAPI?.getFilePath ? window.electronAPI.getFilePath(f) : f.path))
      .filter(Boolean);

    if (paths.length === filesArr.length && paths.length > 0) {
      await importPathsToStudio(paths);
      return;
    }

    // Fallback upload via FormData
    setIsImporting(true);
    try {
      const formData = new FormData();
      filesArr.forEach(f => formData.append('files', f));
      const res = await fetch(`${API_BASE}/api/pages/import-upload`, {
        method: 'POST',
        body: formData
      });
      if (res.ok) {
        const data = await res.json();
        if (data.pages && data.pages.length > 0) {
          setPages(prev => [...prev, ...data.pages]);
        }
      }
    } catch (err) {
      console.error("Error uploading files to Studio:", err);
    } finally {
      setIsImporting(false);
    }
  };

  // Drag & drop Pick and Drop reordering
  const handleDragEnd = useCallback((event) => {
    const { active, over } = event;
    if (active.id !== over?.id) {
      setPages((items) => {
        const oldIndex = items.findIndex((item) => item.id === active.id);
        const newIndex = items.findIndex((item) => item.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  }, []);

  // Selection handlers (memoized so SortablePageCard React.memo stays fast)
  const handleToggleSelect = useCallback((id) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(pages.map(p => p.id));
  }, [pages]);

  const handleDeselectAll = useCallback(() => {
    setSelectedIds([]);
  }, []);

  const handleInspectPage = useCallback((page) => {
    setInspectingPageId(page.id);
  }, []);

  // Batch rotate selected sheets (+90 deg) in parallel on backend
  const handleBatchRotateSelected = async (degrees = 90) => {
    if (selectedIds.length === 0 || isBatchRotating) return;
    const targets = pages.filter(p => selectedIds.includes(p.id));
    if (targets.length === 0) return;

    setIsBatchRotating(true);
    try {
      const payload = {
        items: targets.map(p => ({
          page_id: p.id,
          rotation: ((p.rotation || 0) + degrees) % 360,
          brightness: p.brightness || 0.0,
          contrast: p.contrast || 0.0,
          bw_filter: p.bw_filter || false
        }))
      };
      const res = await fetch(`${API_BASE}/api/pages/batch-adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const data = await res.json();
        const updatedMap = new Map((data.updated || []).map(u => [u.id, u]));
        setPages(prev => prev.map(p => (updatedMap.has(p.id) ? { ...p, ...updatedMap.get(p.id) } : p)));
      }
    } catch (err) {
      console.error("Batch rotate failed:", err);
    } finally {
      setIsBatchRotating(false);
    }
  };

  // Deletion handlers (also clean up backend cache & thumbnails)
  const handleDeleteSelected = () => {
    if (selectedIds.length === 0) return;
    const idsToRemove = [...selectedIds];
    setPages(prev => prev.filter(p => !idsToRemove.includes(p.id)));
    setSelectedIds([]);
    fetch(`${API_BASE}/api/pages/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_ids: idsToRemove })
    }).catch(console.error);
  };

  const handleDeleteSingle = useCallback((id) => {
    setPages(prev => prev.filter(p => p.id !== id));
    setSelectedIds(prev => prev.filter(item => item !== id));
    setInspectingPageId(curr => (curr === id ? null : curr));
    fetch(`${API_BASE}/api/pages/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_ids: [id] })
    }).catch(console.error);
  }, []);

  // Update single page attributes in state (after live adjustments in modal)
  const handleUpdatePage = useCallback((id, updates) => {
    setPages(prev => prev.map(p => (p.id === id ? { ...p, ...updates } : p)));
  }, []);

  // Export PDF with exact page order or selected pages
  const handleExportPdf = async (targetPageIds = null) => {
    if (pages.length === 0) return;
    const idsToExport = (targetPageIds && Array.isArray(targetPageIds) && targetPageIds.length > 0)
      ? targetPageIds
      : (selectedIds.length > 0 ? selectedIds : pages.map(p => p.id));

    setIsExporting(true);
    try {
      const defaultFilename = `DocScan_${new Date().toISOString().slice(0,19).replace(/[:-]/g,"_")}.pdf`;

      if (
        (window.electronAPI && window.electronAPI.saveFileDialog) ||
        (window.pywebview && window.pywebview.api && window.pywebview.api.save_pdf_dialog)
      ) {
        const dialogFn = window.electronAPI?.saveFileDialog || window.pywebview?.api?.save_pdf_dialog;
        const chosenPath = await dialogFn(defaultFilename);
        if (!chosenPath) {
          setIsExporting(false);
          return;
        }

        const resPath = await fetch(`${API_BASE}/api/export/save-to-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            page_ids: idsToExport,
            quality_mode: exportQuality,
            target_path: chosenPath
          })
        });

        if (resPath.ok) {
          showModal({
            title: t('app.errors.exportCompleteTitle'),
            message: t('app.errors.exportCompleteMsg', { count: idsToExport.length, path: chosenPath }),
            savedPath: chosenPath
          });
        } else {
          const err = await resPath.json().catch(() => ({}));
          showModal({
            title: t('app.errors.exportErrorTitle'),
            message: err.detail || t('app.errors.exportErrorMsg')
          });
        }
        return;
      }

      const res = await fetch(`${API_BASE}/api/export/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page_ids: idsToExport,
          quality_mode: exportQuality
        })
      });

      if (res.ok) {
        const blob = await res.blob();
        const filename = res.headers.get("Content-Disposition")?.split("filename=")[1]?.replace(/"/g, "") || defaultFilename;
        
        if ('showSaveFilePicker' in window) {
          try {
            const fileHandle = await window.showSaveFilePicker({
              suggestedName: filename,
              types: [{
                description: 'Documento PDF de Alta Calidad',
                accept: { 'application/pdf': ['.pdf'] },
              }],
            });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            return;
          } catch (pickerErr) {
            if (pickerErr.name === 'AbortError') return;
            console.warn("SaveFilePicker fallback:", pickerErr);
          }
        }

        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      } else {
        const err = await res.json().catch(() => ({}));
        showModal({
          title: t('app.errors.pdfGenErrorTitle'),
          message: err.detail || t('app.errors.pdfGenErrorDefault')
        });
      }
    } catch (err) {
      showModal({
        title: t('app.errors.downloadErrorTitle'),
        message: t('app.errors.downloadErrorMsg')
      });
      console.error(err);
    } finally {
      setIsExporting(false);
    }
  };

  // Clear entire session
  const handleClearSession = () => {
    if (pages.length === 0) return;
    showModal({
      title: t('app.errors.clearConfirmTitle'),
      message: t('app.errors.clearConfirmMsg'),
      type: "confirm",
      onConfirm: async () => {
        setPages([]);
        setSelectedIds([]);
        setInspectingPageId(null);
        try {
          await fetch(`${API_BASE}/api/session/clear`, { method: 'POST' });
        } catch (err) {
          console.error(err);
        }
      }
    });
  };

  // Global Keyboard Shortcuts in Studio Workspace
  useEffect(() => {
    if (activeTab !== 'studio' || inspectingPage || modalState.isOpen) return;

    const handleKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (pages.length > 0) {
          e.preventDefault();
          setSelectedIds(pages.map(p => p.id));
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'e' || e.key.toLowerCase() === 's')) {
        if (pages.length > 0 && !isExporting) {
          e.preventDefault();
          handleExportPdf();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, inspectingPage, modalState.isOpen, pages, selectedIds, isExporting]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
      {/* Hidden input for Web/Fallback import into Studio */}
      <input
        id="studio-import-input"
        type="file"
        multiple
        accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleDropFiles(Array.from(e.target.files));
            e.target.value = '';
          }
        }}
      />

      {/* Top Application Header / Sketchbook Navigation Bar */}
      <header style={{
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        padding: '12px 28px 0 28px',
        background: 'var(--bg-surface)',
        borderBottom: '3px solid var(--border-lead)',
        boxShadow: '0 4px 0px 0px rgba(45, 45, 45, 0.12)',
        flexShrink: 0,
        position: 'relative',
        zIndex: 20,
        gap: '12px',
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', paddingBottom: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div className="animate-pulse-bounce" style={{
              width: '44px',
              height: '44px',
              borderRadius: 'var(--wobbly-sm)',
              background: 'var(--bg-postit)',
              border: '3px solid var(--border-lead)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '3px 3px 0px 0px #2d2d2d',
              transform: 'rotate(-3deg)'
            }}>
              <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.4rem', color: 'var(--text-primary)' }}>iS</span>
            </div>
            <div>
              <h1 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.7rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                iCanScan
                <span className="stamp-badge" style={{ fontSize: '0.75rem', background: 'var(--accent-red)', color: '#ffffff', border: '2px solid var(--border-lead)', transform: 'rotate(3deg)' }}>
                  STUDIO
                </span>
              </h1>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button 
              onClick={toggleLang}
              style={{
                background: 'transparent',
                color: 'var(--text-secondary)',
                border: '1px dashed var(--border-lead)',
                borderRadius: 'var(--wobbly-sm)',
                padding: '4px 12px',
                fontSize: '0.9rem',
                fontFamily: 'Patrick Hand, cursive',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
              onMouseOver={(e) => {
                e.currentTarget.style.color = 'var(--text-primary)';
                e.currentTarget.style.borderStyle = 'solid';
                e.currentTarget.style.background = 'var(--bg-surface)';
              }}
              onMouseOut={(e) => {
                e.currentTarget.style.color = 'var(--text-secondary)';
                e.currentTarget.style.borderStyle = 'dashed';
                e.currentTarget.style.background = 'transparent';
              }}
              title={lang === 'es' ? 'Cambiar idioma a Inglés / Switch to English' : 'Switch language to Spanish / Cambiar a Español'}
            >
              <Languages size={14} style={{ opacity: 0.8 }} />
              <span>{lang === 'es' ? 'Español / ES' : 'English / EN'}</span>
            </button>

            <button 
              onClick={() => showModal({
                title: t('app.supportModal.title'),
                message: t('app.supportModal.message'),
                type: 'support'
              })}
              style={{
                background: 'transparent',
                color: 'var(--text-secondary)',
                border: '1px dashed var(--border-lead)',
                borderRadius: 'var(--wobbly-sm)',
                padding: '4px 12px',
                fontSize: '0.9rem',
                fontFamily: 'Patrick Hand, cursive',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
              onMouseOver={(e) => {
                e.currentTarget.style.color = 'var(--text-primary)';
                e.currentTarget.style.borderStyle = 'solid';
                e.currentTarget.style.background = 'var(--bg-surface)';
              }}
              onMouseOut={(e) => {
                e.currentTarget.style.color = 'var(--text-secondary)';
                e.currentTarget.style.borderStyle = 'dashed';
                e.currentTarget.style.background = 'transparent';
              }}
              title={lang === 'es' ? 'iCanScan Studio es 100% gratuito. Contribuir al proyecto.' : 'iCanScan Studio is 100% free. Support the project.'}
            >
              <Heart size={14} style={{ color: '#ef4444', opacity: 0.8 }} />
              <span>{t('app.nav.support')}</span>
            </button>
          </div>
        </div>

        {/* Folder / Sketchbook Tab Navigation */}
        <nav className="tab-nav-container">
          <button 
            onClick={() => setActiveTab('studio')}
            className={`tab-btn ${activeTab === 'studio' ? 'active' : ''}`}
            title={t('app.nav.studio')}
          >
            <div className="tab-icon-wrapper"><Layers size={18} /></div>
            <span className="tab-label">{t('app.nav.studio')}</span>
          </button>
          <button 
            onClick={() => setActiveTab('compressor')}
            className={`tab-btn ${activeTab === 'compressor' ? 'active' : ''}`}
            title={t('app.nav.compressor')}
          >
            <div className="tab-icon-wrapper"><Archive size={18} /></div>
            <span className="tab-label">{t('app.nav.compressor')}</span>
          </button>
          <button 
            onClick={() => setActiveTab('tools')}
            className={`tab-btn ${activeTab === 'tools' ? 'active' : ''}`}
            title={t('app.nav.tools')}
          >
            <div className="tab-icon-wrapper"><Wrench size={18} /></div>
            <span className="tab-label">{t('app.nav.tools')}</span>
          </button>
          <button 
            onClick={() => setActiveTab('diff')}
            className={`tab-btn ${activeTab === 'diff' ? 'active' : ''}`}
            title={t('app.nav.diff')}
          >
            <div className="tab-icon-wrapper"><GitCompareArrows size={18} /></div>
            <span className="tab-label">{t('app.nav.diff')}</span>
          </button>
        </nav>
      </header>

      {/* Main Content Area based on activeTab */}
      <div className="studio-layout">
        {activeTab === 'studio' && (
          <>
            {/* Left Sidebar - Scanner Parameters, Report & Export PDF CTA */}
            <ScannerControls 
              scanners={scanners}
              selectedDevice={selectedDevice}
              setSelectedDevice={setSelectedDevice}
              dpi={dpi}
              setDpi={setDpi}
              colorMode={colorMode}
              setColorMode={setColorMode}
              paperSize={paperSize}
              setPaperSize={setPaperSize}
              onScan={handleScan}
              isScanning={isScanning}
              onImport={handleImportClick}
              isImporting={isImporting}
              onRefreshScanners={fetchScanners}
              pages={pages}
              selectedIds={selectedIds}
              exportQuality={exportQuality}
              setExportQuality={setExportQuality}
              onClearSession={handleClearSession}
              onExport={handleExportPdf}
              isExporting={isExporting}
            />

            {/* Workspace Column (100% Exclusively Dedicated to Page Thumbnails Grid) */}
            <div className="workspace-column">
              <PageGrid 
                pages={pages}
                selectedIds={selectedIds}
                onToggleSelect={handleToggleSelect}
                onSelectAll={handleSelectAll}
                onDeselectAll={handleDeselectAll}
                onDeleteSelected={handleDeleteSelected}
                onRotateSelected={handleBatchRotateSelected}
                isBatchRotating={isBatchRotating}
                onDeleteSingle={handleDeleteSingle}
                onInspect={handleInspectPage}
                onDragEnd={handleDragEnd}
                onImportClick={handleImportClick}
                onDropFiles={handleDropFiles}
              />
            </div>

            {/* Preview Studio Modal */}
            {inspectingPage && (
              <PreviewStudioModal
                page={inspectingPage}
                pageIndex={inspectingPageIndex}
                totalCount={pages.length}
                onNavigate={(newIndex) => {
                  if (newIndex >= 0 && newIndex < pages.length && pages[newIndex]) {
                    setInspectingPageId(pages[newIndex].id);
                  }
                }}
                onClose={() => setInspectingPageId(null)}
                onUpdatePage={handleUpdatePage}
              />
            )}
          </>
        )}
        {activeTab === 'compressor' && <PdfCompressorView onShowModal={showModal} />}
        {activeTab === 'tools' && <PdfToolsView onShowModal={showModal} />}
        {activeTab === 'diff' && <DocumentDiffView onShowModal={showModal} />}
      </div>

      {/* Global Custom Notification / Confirmation Modal */}
      <CustomModal 
        isOpen={modalState.isOpen}
        title={modalState.title}
        message={modalState.message}
        type={modalState.type}
        onConfirm={modalState.onConfirm}
        savedPath={modalState.savedPath}
        onClose={() => setModalState({ ...modalState, isOpen: false, savedPath: null })}
      />
    </div>
  );
}

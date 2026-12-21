import React, { useState, useEffect, useMemo } from 'react';
import { 
  DndContext, 
  closestCenter, 
  KeyboardSensor, 
  PointerSensor, 
  useSensor, 
  useSensors 
} from '@dnd-kit/core';
import { 
  arrayMove, 
  SortableContext, 
  sortableKeyboardCoordinates, 
  rectSortingStrategy,
  verticalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { 
  FileImage, 
  FolderOpen, 
  Download, 
  Trash2, 
  Scissors, 
  Image as ImageIcon, 
  Layers, 
  FileText, 
  FileSpreadsheet,
  Presentation,
  RotateCw,
  Sparkles, 
  ArrowLeft,
  GripVertical,
  Check,
  Eye,
  X,
  ZoomIn,
  ZoomOut,
  Upload
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useJobs } from '../context/JobContext';
import { useWorkspaceFiles } from '../context/WorkspaceFilesContext';
import SketchSelect from './SketchSelect';
import ProgressBarCard from './ProgressBarCard';
import ShareOutputMenu from './ShareOutputMenu';
import { API_BASE } from '../utils/api';
import {
  extractDroppedPaths,
  pickNativeFiles,
  saveRemoteFile,
  hasDroppedFilesOrSession,
  extractSessionDroppedPaths
} from '../utils/fileActions';

// --- Helper to compress an array of sorted page numbers [1,2,3,5] into "1-3, 5" ---
function formatPageNumsToRange(nums, totalPages, allWord = 'todas') {
  const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (totalPages > 0 && sorted.length === totalPages) return allWord;

  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(', ');
}

// --- Interactive Lightbox Modal for Page Inspection ---
function PageLightboxModal({ imageInfo, onClose, onNavigate, t }) {
  const [zoom, setZoom] = useState(1.0);

  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  if (!imageInfo) return null;

  return (
    <div 
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(30, 30, 30, 0.85)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        animation: 'modal-in 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="paper-card-thick" style={{
        maxWidth: '92vw',
        maxHeight: '92vh',
        width: '780px',
        display: 'flex',
        flexDirection: 'column',
        background: '#ffffff',
        overflow: 'hidden',
        boxShadow: '8px 8px 0px 0px #1a1a1a'
      }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 20px',
          background: '#f4f1ea',
          borderBottom: '2.5px solid var(--border-lead)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span className="stamp-badge" style={{ background: 'var(--accent-red)', color: '#ffffff', fontSize: '0.9rem' }}>
              {imageInfo.title || t('tools.lightboxPreview')}
            </span>
            {imageInfo.subtitle && (
              <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.15rem', fontWeight: 600 }}>
                {imageInfo.subtitle}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button 
              onClick={() => setZoom(z => Math.max(0.5, z - 0.25))} 
              className="btn btn-secondary" 
              style={{ padding: '4px 10px', fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              title={t('tools.lightboxZoomOut')}
            >
              <span className="icon-centered"><ZoomOut size={16} /></span> {t('tools.lightboxZoomOut')}
            </button>
            <span style={{ fontFamily: 'Kalam, cursive', fontSize: '1rem', width: '50px', textAlign: 'center' }}>
              {Math.round(zoom * 100)}%
            </span>
            <button 
              onClick={() => setZoom(z => Math.min(3.0, z + 0.25))} 
              className="btn btn-secondary" 
              style={{ padding: '4px 10px', fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              title={t('tools.lightboxZoomIn')}
            >
              <span className="icon-centered"><ZoomIn size={16} /></span> {t('tools.lightboxZoomIn')}
            </button>
            <button 
              onClick={onClose} 
              className="btn btn-danger" 
              style={{ padding: '4px 10px', fontSize: '0.9rem', marginLeft: '8px', display: 'inline-flex', alignItems: 'center' }}
              title={t('modal.close')}
            >
              <span className="icon-centered"><X size={18} /></span>
            </button>
          </div>
        </div>

        {/* High Res Image View Container */}
        <div style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#e5e0d8',
          padding: '24px',
          overflow: 'auto',
          minHeight: '380px',
          maxHeight: '70vh'
        }}>
          <img 
            src={imageInfo.url} 
            alt={imageInfo.title || t('tools.lightboxPreview')} 
            style={{
              maxWidth: zoom === 1 ? '100%' : 'none',
              maxHeight: zoom === 1 ? '100%' : 'none',
              transform: `scale(${zoom})`,
              transformOrigin: 'center center',
              transition: 'transform 0.15s ease',
              boxShadow: '4px 4px 0px 0px rgba(0,0,0,0.25)',
              background: '#ffffff',
              border: '2.5px solid var(--border-lead)'
            }}
          />
        </div>

        {/* Footer Navigation Controls */}
        {onNavigate && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 20px',
            background: '#ffffff',
            borderTop: '2px solid var(--border-lead)'
          }}>
            <button 
              onClick={() => onNavigate(-1)} 
              className="btn btn-secondary"
              style={{ fontSize: '1rem', padding: '6px 14px' }}
            >
              {t('tools.lightboxPrev')}
            </button>

            <span style={{ fontFamily: 'Kalam, cursive', fontSize: '1.05rem', color: 'var(--text-secondary)' }}>
              {t('tools.lightboxExitHint')}
            </span>

            <button 
              onClick={() => onNavigate(1)} 
              className="btn btn-secondary"
              style={{ fontSize: '1rem', padding: '6px 14px' }}
            >
              {t('tools.lightboxNext')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// --- Helper to parse range spec like "1-3, 4, 5-10" into list of page ranges ---
function parseRangeSpec(specStr, totalPages) {
  if (!specStr || specStr.trim().toLowerCase() === 'todas' || specStr.trim().toLowerCase() === 'all') {
    if (!totalPages || totalPages <= 0) return [{ label: '1 - Total', pages: [1] }];
    return Array.from({ length: totalPages }, (_, i) => ({
      label: `Página ${i + 1}`,
      pages: [i + 1]
    }));
  }

  const parts = specStr.split(',').map(p => p.trim()).filter(Boolean);
  const groups = [];

  parts.forEach((part) => {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      let start = parseInt(startStr, 10);
      let end = parseInt(endStr, 10);
      if (!isNaN(start) && !isNaN(end)) {
        if (start > end) [start, end] = [end, start];
        if (totalPages) {
          start = Math.max(1, Math.min(start, totalPages));
          end = Math.max(1, Math.min(end, totalPages));
        }
        const pageNums = [];
        for (let i = start; i <= end; i++) pageNums.push(i);
        groups.push({
          label: `Páginas ${start} a ${end}`,
          pages: pageNums
        });
      }
    } else {
      let pageNum = parseInt(part, 10);
      if (!isNaN(pageNum)) {
        if (totalPages) pageNum = Math.max(1, Math.min(pageNum, totalPages));
        groups.push({
          label: `Página ${pageNum}`,
          pages: [pageNum]
        });
      }
    }
  });

  return groups;
}

// --- Helper to parse range string like "1, 3, 5-9, 10" or "todas"/"all" into page numbers array ---
function parseExtractPageNums(specStr, totalPages) {
  if (!specStr || !specStr.trim()) return [];
  if (specStr.trim().toLowerCase() === 'todas' || specStr.trim().toLowerCase() === 'all') {
    if (!totalPages || totalPages <= 0) return [];
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pageNumsSet = new Set();
  const parts = specStr.split(',').map(p => p.trim()).filter(Boolean);
  parts.forEach(part => {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      let start = parseInt(startStr, 10);
      let end = parseInt(endStr, 10);
      if (!isNaN(start) && !isNaN(end)) {
        if (start > end) [start, end] = [end, start];
        if (totalPages) {
          start = Math.max(1, Math.min(start, totalPages));
          end = Math.max(1, Math.min(end, totalPages));
        }
        for (let i = start; i <= end; i++) pageNumsSet.add(i);
      }
    } else {
      let p = parseInt(part, 10);
      if (!isNaN(p)) {
        if (totalPages) p = Math.max(1, Math.min(p, totalPages));
        pageNumsSet.add(p);
      }
    }
  });
  return Array.from(pageNumsSet).sort((a, b) => a - b);
}

// --- Sortable Item component for PDF Page Reordering ---
function SortablePdfPageCard({ page, index, onRotate, onDelete, onInspect, t }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: page.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: 'relative',
    zIndex: isDragging ? 999 : 1
  };

  return (
    <div 
      ref={setNodeRef} 
      style={{
        ...style,
        display: 'flex',
        flexDirection: 'column',
        background: '#ffffff',
        border: '2px solid var(--border-lead)',
        borderRadius: 'var(--wobbly-sm)',
        boxShadow: isDragging ? '6px 6px 0px 0px #2d2d2d' : '3px 3px 0px 0px #2d2d2d',
        overflow: 'hidden'
      }} 
    >
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '8px 12px',
        background: '#f4f1ea',
        borderBottom: '2px solid var(--border-lead)'
      }}>
        <button 
          {...attributes} 
          {...listeners}
          style={{ background: 'transparent', border: 'none', cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          title="Drag"
        >
          <span className="icon-centered"><GripVertical size={20} color="var(--text-primary)" /></span>
        </button>
        <span className="stamp-badge" style={{ background: 'var(--accent-red)', color: '#ffffff', fontSize: '0.85rem', padding: '2px 8px' }}>
          {t('tools.pageBadge', { num: index + 1 })}
        </span>
        {page.rotation > 0 && (
          <span style={{ fontSize: '0.8rem', background: 'var(--accent-blue)', color: '#ffffff', padding: '1px 6px', borderRadius: '4px', fontFamily: 'Kalam, cursive' }}>
            {page.rotation}°
          </span>
        )}
      </div>

      <div 
        onClick={() => onInspect(`${API_BASE}${page.url}`, t('tools.pageBadge', { num: index + 1 }))}
        style={{
          height: '200px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#e5e0d8',
          padding: '10px',
          overflow: 'hidden',
          cursor: 'pointer'
        }}
        title={t('tools.lightboxPreview')}
      >
        <img 
          src={`${API_BASE}${page.url}`} 
          alt={`Page ${page.page_num}`}
          loading="lazy"
          decoding="async"
          style={{
            maxWidth: '100%',
            maxHeight: '100%',
            objectFit: 'contain',
            boxShadow: '2px 2px 0px 0px rgba(0,0,0,0.2)',
            transform: `rotate(${page.rotation}deg)`,
            transition: 'transform 0.2s ease',
            background: '#ffffff'
          }}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', background: '#ffffff', borderTop: '2px solid var(--border-lead)' }}>
        <button 
          onClick={() => onRotate(page.id, 90)}
          className="btn btn-secondary"
          style={{ padding: '4px 10px', fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
          title="+90°"
        >
          <span className="icon-centered"><RotateCw size={16} /></span> +90°
        </button>
        <button 
          onClick={() => onDelete(page.id)}
          className="btn btn-danger"
          style={{ padding: '4px 10px', fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          title="Delete"
        >
          <span className="icon-centered"><Trash2 size={16} /></span>
        </button>
      </div>
    </div>
  );
}

// --- Sortable Item component for Images to PDF List ---
function SortableImageItem({ item, index, onDelete, onInspect, t }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 999 : 1
  };

  const filename = item.path.split(/[/\\]/).pop();

  return (
    <div
      ref={setNodeRef}
      style={{
        ...style,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 16px',
        background: '#ffffff',
        border: '2px solid var(--border-lead)',
        borderRadius: 'var(--wobbly-sm)',
        boxShadow: isDragging ? '4px 4px 0px 0px #2d2d2d' : '2px 2px 0px 0px #2d2d2d',
        marginBottom: '12px',
        gap: '16px'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1, minWidth: 0 }}>
        <button 
          {...attributes} 
          {...listeners} 
          style={{ background: 'transparent', border: 'none', cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
          title="Drag"
        >
          <span className="icon-centered"><GripVertical size={24} color="var(--text-primary)" /></span>
        </button>

        <span className="stamp-badge" style={{ background: 'var(--accent-blue)', color: '#ffffff', padding: '3px 8px', fontSize: '0.9rem', flexShrink: 0 }}>
          {t('tools.photoBadge', { num: index + 1 })}
        </span>

        {/* Thumbnail Preview Box */}
        <div 
          onClick={() => item.previewUrl && onInspect(item.previewUrl, filename)}
          style={{
            width: '54px',
            height: '54px',
            borderRadius: '6px',
            border: '1px solid var(--border-lead)',
            overflow: 'hidden',
            background: '#e5e0d8',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            cursor: item.previewUrl ? 'pointer' : 'default'
          }}
          title={item.previewUrl ? t('tools.lightboxPreview') : filename}
        >
          {item.previewUrl ? (
            <img src={item.previewUrl} alt={filename} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <span className="icon-centered"><ImageIcon size={26} color="var(--text-secondary)" /></span>
          )}
        </div>

        <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.2rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {filename}
        </span>
      </div>

      <button 
        onClick={() => onDelete(item.id)} 
        className="btn btn-danger" 
        style={{ padding: '6px 12px', fontSize: '0.95rem', flexShrink: 0, marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        title="Delete"
      >
        <span className="icon-centered"><Trash2 size={18} /></span>
      </button>
    </div>
  );
}

// --- Sortable Item component for Merge PDFs List ---
function SortablePdfItem({ item, index, onDelete, apiBase, onInspect, t }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 999 : 1
  };

  const filename = item.path.split(/[/\\]/).pop();

  return (
    <div
      ref={setNodeRef}
      style={{
        ...style,
        display: 'flex',
        flexDirection: 'column',
        padding: '12px 16px',
        background: '#ffffff',
        border: '2px solid var(--border-lead)',
        borderRadius: 'var(--wobbly-sm)',
        boxShadow: isDragging ? '4px 4px 0px 0px #2d2d2d' : '2px 2px 0px 0px #2d2d2d',
        marginBottom: '12px',
        gap: '10px'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1, minWidth: 0 }}>
          <button 
            {...attributes} 
            {...listeners} 
            style={{ background: 'transparent', border: 'none', cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
            title="Drag"
          >
            <span className="icon-centered"><GripVertical size={24} color="var(--text-primary)" /></span>
          </button>

          <span className="stamp-badge" style={{ background: '#4f46e5', color: '#ffffff', padding: '3px 8px', fontSize: '0.9rem', flexShrink: 0 }}>
            {t('tools.docBadge', { num: index + 1 })}
          </span>

          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.25rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {filename}
            </span>
            {item.pageCount && (
              <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '0.95rem', color: 'var(--text-secondary)' }}>
                {item.pageCount} {t('tools.pagesCount', { count: item.pageCount })}
              </span>
            )}
          </div>
        </div>

        <button 
          onClick={() => onDelete(item.id)} 
          className="btn btn-danger" 
          style={{ padding: '6px 12px', fontSize: '0.95rem', flexShrink: 0, marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          title="Delete"
        >
          <span className="icon-centered"><Trash2 size={18} /></span>
        </button>
      </div>

      {/* Visual Page Thumbnails Horizontal Preview Strip */}
      {item.pages && item.pages.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', padding: '6px 0', borderTop: '1px dashed var(--bg-muted)' }}>
          {item.pages.slice(0, 12).map((pg, pIdx) => (
            <div 
              key={pIdx} 
              onClick={() => onInspect(`${apiBase}${pg.url}`, `${filename} — ${t('tools.pageBadge', { num: pg.page_num })}`)}
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0, cursor: 'pointer' }}
              title={t('tools.lightboxPreview')}
            >
              <div style={{ width: '42px', height: '56px', borderRadius: '4px', border: '1px solid var(--border-lead)', overflow: 'hidden', background: '#e5e0d8' }}>
                <img src={`${apiBase}${pg.url}`} alt={`P.${pg.page_num}`} loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              <span style={{ fontSize: '0.7rem', fontFamily: 'Patrick Hand, cursive', color: 'var(--text-secondary)' }}>P.{pg.page_num}</span>
            </div>
          ))}
          {item.pages.length > 12 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', background: 'var(--bg-muted)', padding: '0 10px', borderRadius: '4px', border: '1px solid var(--border-lead)', flexShrink: 0, fontFamily: 'Kalam, cursive' }}>
              +{item.pages.length - 12}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function PdfToolsView({
  onShowModal,
  isActiveTab = true,
  requestedTool = null,
  requestedToolSeq = 0,
  onActiveToolChange = null,
  sessionAssignReq = null
}) {
  const { t, lang } = useLanguage();
  const { activeJob, isHeavyBusy, runHeavyJob, cancelActiveJob } = useJobs();
  const { refreshRecentFiles, recordWorkspaceFiles } = useWorkspaceFiles();
  const [activeTool, setActiveTool] = useState(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dragHoverCardId, setDragHoverCardId] = useState(null);

  useEffect(() => {
    if (onActiveToolChange) {
      onActiveToolChange(activeTool);
    }
  }, [activeTool, onActiveToolChange]);

  useEffect(() => {
    if (requestedToolSeq > 0 && requestedTool) {
      setActiveTool(requestedTool);
    }
  }, [requestedToolSeq, requestedTool]);

  // Virtualized page windows so 300-page PDFs never mount hundreds of heavy DOM nodes at once
  const [visibleReorderCount, setVisibleReorderCount] = useState(36);
  const [visibleExtractCount, setVisibleExtractCount] = useState(48);

  const toolsJob = activeJob?.tab === 'tools' ? activeJob : null;
  const busyTooltip = isHeavyBusy ? t('jobs.busyTooltip', { title: activeJob?.title || '' }) : '';

  // Lightbox Modal state for high-res preview inspection
  const [lightboxImage, setLightboxImage] = useState(null);

  // Tool 1: Reorder & Rotate
  const [reorderPdfPath, setReorderPdfPath] = useState('');
  const [reorderPages, setReorderPages] = useState([]);
  const [reorderOutputName, setReorderOutputName] = useState('Documento_Reordenado.pdf');
  const [loadingReorder, setLoadingReorder] = useState(false);
  const [savingReorder, setSavingReorder] = useState(false);
  const [reorderResultUrl, setReorderResultUrl] = useState('');

  // Tool 2: Format Conversions
  const [convertMode, setConvertMode] = useState('pdf_to_word');
  const [convertSourcePath, setConvertSourcePath] = useState('');
  const [convertOutputName, setConvertOutputName] = useState('Documento_Convertido');
  const [convertingFormat, setConvertingFormat] = useState(false);
  const [convertResult, setConvertResult] = useState(null);

  // Tool 3: Extract Images
  const [extractPdfPath, setExtractPdfPath] = useState('');
  const [extractPdfInfo, setExtractPdfInfo] = useState(null);
  const [extractPdfThumbnails, setExtractPdfThumbnails] = useState([]);
  const [extractRange, setExtractRange] = useState('todas');
  const [extractFormat, setExtractFormat] = useState('PNG');
  const [extractDpi, setExtractDpi] = useState(300);
  const [extracting, setExtracting] = useState(false);
  const [extractZipUrl, setExtractZipUrl] = useState('');

  // Tool 4: Images to PDF
  const [selectedImages, setSelectedImages] = useState([]); // [{id, path, previewUrl}]
  const [outputPdfName, setOutputPdfName] = useState('Imagenes_Unidas.pdf');
  const [convertingImages, setConvertingImages] = useState(false);
  const [convertedPdfUrl, setConvertedPdfUrl] = useState('');

  // Tool 5: Split PDF
  const [splitPdfPath, setSplitPdfPath] = useState('');
  const [splitPdfInfo, setSplitPdfInfo] = useState(null);
  const [splitRanges, setSplitRanges] = useState('1-3, 4, 5-10');
  const [splitThumbnails, setSplitThumbnails] = useState([]);
  const [splitting, setSplitting] = useState(false);
  const [splitZipUrl, setSplitZipUrl] = useState('');

  // Tool 6: Merge PDFs
  const [selectedMergePdfs, setSelectedMergePdfs] = useState([]); // [{id, path, pages}]
  const [mergeOutputName, setMergeOutputName] = useState('Documentos_Combinados.pdf');
  const [merging, setMerging] = useState(false);
  const [mergedResult, setMergedResult] = useState(null);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Dynamic i18n Range Sync Effect
  useEffect(() => {
    if (extractRange === 'todas' || extractRange === 'all') {
      setExtractRange(t('tools.allDefault'));
    }
  }, [lang]);

  const openLightbox = (url, title = '', subtitle = '') => {
    setLightboxImage({ url, title, subtitle });
  };

  const fetchPdfInfo = async (path, setInfoFn) => {
    if (!path) { setInfoFn(null); return; }
    try {
      const res = await fetch(`${API_BASE}/api/tools/pdf-info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdf_path: path })
      });
      if (res.ok) {
        const data = await res.json();
        setInfoFn(data.info || null);
      }
    } catch (err) { console.error(err); }
  };

  const loadExtractPdf = async (pdfPath) => {
    setExtractPdfPath(pdfPath);
    setExtractZipUrl('');
    setVisibleExtractCount(48);
    setExtractRange(t('tools.allDefault'));
    fetchPdfInfo(pdfPath, setExtractPdfInfo);
    try {
      const res = await fetch(`${API_BASE}/api/tools/pdf-thumbnails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdf_path: pdfPath })
      });
      if (res.ok) {
        const data = await res.json();
        setExtractPdfThumbnails(data.pages || []);
        refreshRecentFiles();
      }
    } catch (err) { console.error(err); }
  };

  const handleSelectExtractPdf = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('tools.selectPdfBtn'),
        filters: [{ name: 'Documentos PDF (.pdf)', extensions: ['pdf'] }],
        multiSelections: false
      });
      if (paths !== null) {
        if (paths.length > 0) loadExtractPdf(paths[0]);
        return;
      }
    } catch (err) { console.error(err); return; }
    document.getElementById("extract-pdf-input").click();
  };

  const handleSelectSplitPdf = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('tools.selectPdfBtn'),
        filters: [{ name: 'Documentos PDF (.pdf)', extensions: ['pdf'] }],
        multiSelections: false
      });
      if (paths !== null) {
        if (paths.length > 0) loadSplitPdf(paths[0]);
        return;
      }
    } catch (err) { console.error(err); return; }
    document.getElementById("split-pdf-input").click();
  };

  const handleWebUpload = async (fileList, onPathsReady, onInfoDictReady) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    const directPaths = extractDroppedPaths(files);
    if (directPaths.length === files.length) {
      onPathsReady(directPaths);
      if (directPaths[0] && directPaths[0].toLowerCase().endsWith('.pdf') && onInfoDictReady) {
        fetchPdfInfo(directPaths[0], onInfoDictReady);
      }
      return;
    }
    const formData = new FormData();
    files.forEach(f => formData.append('files', f));
    try {
      const res = await fetch(`${API_BASE}/api/tools/upload-temp`, {
        method: 'POST',
        body: formData
      });
      if (res.ok) {
        const data = await res.json();
        if (data.paths && data.paths.length > 0) {
          onPathsReady(data.paths);
          if (onInfoDictReady && data.info_dict && data.paths[0]) {
            onInfoDictReady(data.info_dict[data.paths[0]] || null);
          }
        }
      }
    } catch (err) { console.error(err); }
  };

  // Reorder & Rotate Handlers
  const handleSelectReorderPdf = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('tools.selectPdfBtn'),
        filters: [{ name: 'Documentos PDF (.pdf)', extensions: ['pdf'] }],
        multiSelections: false
      });
      if (paths !== null) {
        if (paths.length > 0) loadReorderPdf(paths[0]);
        return;
      }
    } catch (err) { console.error(err); return; }
    document.getElementById("reorder-pdf-input").click();
  };

  const loadReorderPdf = async (pdfPath) => {
    setReorderPdfPath(pdfPath);
    setReorderResultUrl('');
    setVisibleReorderCount(36);
    const baseName = pdfPath.split(/[/\\]/).pop().replace(/\.[^.]+$/, '');
    if (baseName) {
      setReorderOutputName(`${baseName}_Reordenado.pdf`);
    }
    setLoadingReorder(true);
    try {
      const res = await fetch(`${API_BASE}/api/tools/pdf-thumbnails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdf_path: pdfPath })
      });
      if (res.ok) {
        const data = await res.json();
        setReorderPages(data.pages || []);
        refreshRecentFiles();
      }
    } catch (err) { console.error(err); } finally { setLoadingReorder(false); }
  };

  const handleReorderDragEnd = (event) => {
    const { active, over } = event;
    if (active.id !== over?.id) {
      setReorderPages((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id);
        const newIndex = items.findIndex((i) => i.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  };

  const handleRotatePage = (pageId, degrees) => {
    setReorderPages(prev => prev.map(p => p.id === pageId ? { ...p, rotation: (p.rotation + degrees) % 360 } : p));
  };

  const handleDeleteReorderPage = (pageId) => {
    setReorderPages(prev => prev.filter(p => p.id !== pageId));
  };

  const runToolJob = async (toolName, payload, onComplete) => {
    await runHeavyJob({
      startEndpoint: '/api/tools/start-job',
      payload: { tool: toolName, payload },
      onComplete,
      onConflict: (msg, runningJob) => {
        if (onShowModal) {
          onShowModal({
            title: t('jobs.busyTitle'),
            message: t('jobs.busyMsg', { title: runningJob?.title || msg })
          });
        }
      },
      onError: (errMsg) => {
        if (onShowModal) {
          onShowModal({
            title: t('tools.toolErrorTitle'),
            message: errMsg || t('tools.toolErrorDefault')
          });
        }
      }
    });
  };

  const handleSaveReorderedPdf = async () => {
    if (reorderPages.length === 0) return;
    setSavingReorder(true);
    try {
      await runToolJob(
        'reorder_rotate',
        {
          pdf_path: reorderPdfPath,
          page_items: reorderPages.map(p => ({ original_index: p.original_index, rotation: p.rotation })),
          output_filename: reorderOutputName
        },
        (data) => {
          setReorderResultUrl(data?.url || '');
          if (onShowModal) {
            onShowModal({
              title: t('tools.reorderedSuccessTitle'),
              message: t('tools.reorderedSuccessMsg', { count: reorderPages.length })
            });
          }
        }
      );
    } finally { setSavingReorder(false); }
  };

  // Split PDF Load Thumbnails
  const loadSplitPdf = async (pdfPath) => {
    setSplitPdfPath(pdfPath);
    setSplitZipUrl('');
    fetchPdfInfo(pdfPath, setSplitPdfInfo);
    try {
      const res = await fetch(`${API_BASE}/api/tools/pdf-thumbnails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdf_path: pdfPath })
      });
      if (res.ok) {
        const data = await res.json();
        setSplitThumbnails(data.pages || []);
        refreshRecentFiles();
      }
    } catch (err) { console.error(err); }
  };

  // Format Conversion Handlers with Dynamic File Filters
  const applyConvertSourcePath = (path) => {
    setConvertSourcePath(path);
    setConvertResult(null);
    recordWorkspaceFiles([path], 'tools');
    const baseName = path.split(/[/\\]/).pop().replace(/\.[^.]+$/, '');
    if (baseName) {
      setConvertOutputName(baseName);
    }
  };

  const getConversionFilters = () => {
    if (convertMode === 'word_to_pdf') {
      return [{ name: 'Documentos Word (.docx, .doc)', extensions: ['docx', 'doc'] }];
    }
    if (convertMode === 'excel_to_pdf') {
      return [{ name: 'Hojas de Cálculo Excel (.xlsx, .xls)', extensions: ['xlsx', 'xls'] }];
    }
    if (convertMode === 'pptx_to_pdf') {
      return [{ name: 'Presentaciones PowerPoint (.pptx, .ppt)', extensions: ['pptx', 'ppt'] }];
    }
    return [{ name: 'Documentos PDF (.pdf)', extensions: ['pdf'] }];
  };

  const handleSelectConvertSource = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('tools.selectFileBtn'),
        filters: getConversionFilters(),
        multiSelections: false
      });
      if (paths !== null) {
        if (paths.length > 0) applyConvertSourcePath(paths[0]);
        return;
      }
    } catch (err) { console.error(err); return; }
    document.getElementById("convert-source-input").click();
  };

  const handleRunConversion = async () => {
    if (!convertSourcePath) return;
    setConvertingFormat(true);
    setConvertResult(null);
    try {
      await runToolJob(
        'convert_format',
        {
          source_path: convertSourcePath,
          conversion_type: convertMode,
          output_filename: convertOutputName
        },
        (data) => setConvertResult(data)
      );
    } finally { setConvertingFormat(false); }
  };

  const handleDownloadOutput = async (url, filename) => {
    try {
      const result = await saveRemoteFile({
        sourceUrl: url,
        suggestedName: filename
      });
      if (result.saved && result.path && onShowModal) {
        onShowModal({
          title: t('tools.savedSuccessTitle'),
          message: t('tools.savedSuccessMsg', { path: result.path }),
          savedPath: result.path
        });
      }
    } catch (err) { console.error(err); }
  };

  const addPdfToMergeList = async (paths) => {
    const loaded = await Promise.all(
      paths.map(async (p) => {
        let thumbUrl = null;
        let pageCount = null;
        let pages = [];
        try {
          const res = await fetch(`${API_BASE}/api/tools/pdf-thumbnails`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pdf_path: p })
          });
          if (res.ok) {
            const data = await res.json();
            pages = data.pages || [];
            if (pages.length > 0) {
              thumbUrl = `${API_BASE}${pages[0].url}`;
              pageCount = pages.length;
            }
          }
        } catch (err) { console.error(err); }
        return {
          id: `pdf_${Date.now()}_${Math.random()}`,
          path: p,
          thumbUrl,
          pageCount,
          pages
        };
      })
    );
    setSelectedMergePdfs(prev => [...prev, ...loaded]);
  };

  const addImageToUnionList = async (paths) => {
    if (!paths || paths.length === 0) return;
    let thumbMap = {};
    try {
      const res = await fetch(`${API_BASE}/api/tools/image-thumbnails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_paths: paths })
      });
      if (res.ok) {
        const data = await res.json();
        (data.items || []).forEach(it => {
          const thumbPath = it.preview_url || it.url;
          if (thumbPath) thumbMap[it.path] = `${API_BASE}${thumbPath}`;
        });
      }
    } catch (err) {
      console.error("Error generating image thumbnails:", err);
    }

    const newItems = paths.map(p => ({
      id: `img_${Date.now()}_${Math.random()}`,
      path: p,
      previewUrl: thumbMap[p] || (p.startsWith('http') || p.startsWith('blob:') ? p : null)
    }));
    setSelectedImages(prev => [...prev, ...newItems]);
  };

  const handleSelectImagesForUnion = async () => {
    const openImgFn = window.electronAPI?.openImageDialog;
    if (openImgFn) {
      try {
        const paths = await openImgFn();
        if (paths && paths.length > 0) await addImageToUnionList(paths);
      } catch (e) { console.error(e); }
      return;
    }
    try {
      const paths = await pickNativeFiles({
        title: t('tools.selectImagesBtn'),
        filters: [{ name: 'Imágenes (PNG, JPG, WEBP, BMP)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
      });
      if (paths !== null) {
        if (paths.length > 0) await addImageToUnionList(paths);
        return;
      }
    } catch (e) { console.error(e); return; }
    document.getElementById("img-to-pdf-input").click();
  };

  const handleSelectPdfsForMerge = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('tools.addMergePdfsBtn'),
        filters: [{ name: 'Documentos PDF (.pdf)', extensions: ['pdf'] }]
      });
      if (paths !== null) {
        if (paths.length > 0) addPdfToMergeList(paths);
        return;
      }
    } catch (e) { console.error(e); return; }
    document.getElementById("merge-pdf-input").click();
  };

  const applyPathsToTool = (toolId, rawPaths) => {
    const clean = (rawPaths || []).filter(Boolean);
    if (clean.length === 0 || !toolId) return;
    const pdfs = clean.filter((p) => /\.pdf$/i.test(p));
    const imgs = clean.filter((p) => /\.(png|jpg|jpeg|webp|bmp)$/i.test(p));

    if (toolId === 'reorder_rotate' && pdfs[0]) {
      loadReorderPdf(pdfs[0]);
    } else if (toolId === 'convert_word') {
      const match = clean.find((p) => /\.(pdf|docx|doc)$/i.test(p));
      if (match) {
        if (/\.(docx|doc)$/i.test(match)) setConvertMode('word_to_pdf');
        else setConvertMode('pdf_to_word');
        applyConvertSourcePath(match);
      }
    } else if (toolId === 'convert_excel') {
      const match = clean.find((p) => /\.(pdf|xlsx|xls)$/i.test(p));
      if (match) {
        if (/\.(xlsx|xls)$/i.test(match)) setConvertMode('excel_to_pdf');
        else setConvertMode('pdf_to_excel');
        applyConvertSourcePath(match);
      }
    } else if (toolId === 'convert_pptx') {
      const match = clean.find((p) => /\.(pdf|pptx|ppt)$/i.test(p));
      if (match) {
        if (/\.(pptx|ppt)$/i.test(match)) setConvertMode('pptx_to_pdf');
        else setConvertMode('pdf_to_pptx');
        applyConvertSourcePath(match);
      }
    } else if (toolId === 'extract_img' && pdfs[0]) {
      loadExtractPdf(pdfs[0]);
    } else if (toolId === 'images_to_pdf' && imgs.length > 0) {
      addImageToUnionList(imgs);
    } else if (toolId === 'split_pdf' && pdfs[0]) {
      loadSplitPdf(pdfs[0]);
    } else if (toolId === 'merge_pdfs' && pdfs.length > 0) {
      addPdfToMergeList(pdfs);
    }
  };

  useEffect(() => {
    if (!sessionAssignReq?.seq || !sessionAssignReq?.paths?.length) return;
    const incoming = sessionAssignReq.paths;
    if (activeTool) {
      applyPathsToTool(activeTool, incoming);
      return;
    }
    const allImgs = incoming.every((p) => /\.(png|jpg|jpeg|webp|bmp)$/i.test(p));
    const allPdfs = incoming.every((p) => /\.pdf$/i.test(p));
    if (allImgs) {
      setActiveTool('images_to_pdf');
      addImageToUnionList(incoming);
    } else if (allPdfs && incoming.length >= 2) {
      setActiveTool('merge_pdfs');
      addPdfToMergeList(incoming);
    } else if (/\.(docx|doc)$/i.test(incoming[0])) {
      setActiveTool('convert_word');
      setConvertMode('word_to_pdf');
      applyConvertSourcePath(incoming[0]);
    } else if (/\.(xlsx|xls)$/i.test(incoming[0])) {
      setActiveTool('convert_excel');
      setConvertMode('excel_to_pdf');
      applyConvertSourcePath(incoming[0]);
    } else if (/\.(pptx|ppt)$/i.test(incoming[0])) {
      setActiveTool('convert_pptx');
      setConvertMode('pptx_to_pdf');
      applyConvertSourcePath(incoming[0]);
    } else if (allPdfs && incoming[0]) {
      setActiveTool('reorder_rotate');
      loadReorderPdf(incoming[0]);
    }
  }, [sessionAssignReq?.seq]);

  // Drag & Drop support onto the active tool (from OS Explorer OR Hover Session Drawer!)
  const handleDragOver = (e) => {
    if (!activeTool) return;
    if (hasDroppedFilesOrSession(e.dataTransfer)) {
      e.preventDefault();
      e.stopPropagation();
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleDragLeave = (e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDraggingFiles(false);
  };

  const handleDrop = (e) => {
    if (!activeTool) return;
    const sessionPaths = extractSessionDroppedPaths(e.dataTransfer);
    if (sessionPaths.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setIsDraggingFiles(false);
      applyPathsToTool(activeTool, sessionPaths);
      return;
    }
    if (e.dataTransfer?.files?.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setIsDraggingFiles(false);
      const files = e.dataTransfer.files;
      if (activeTool === 'reorder_rotate') {
        handleWebUpload(files, (p) => loadReorderPdf(p[0]));
      } else if (activeTool === 'convert_word' || activeTool === 'convert_excel' || activeTool === 'convert_pptx') {
        handleWebUpload(files, (p) => applyConvertSourcePath(p[0]));
      } else if (activeTool === 'extract_img') {
        handleWebUpload(files, (p) => loadExtractPdf(p[0]));
      } else if (activeTool === 'images_to_pdf') {
        handleWebUpload(files, (paths) => addImageToUnionList(paths));
      } else if (activeTool === 'split_pdf') {
        handleWebUpload(files, (p) => loadSplitPdf(p[0]));
      } else if (activeTool === 'merge_pdfs') {
        handleWebUpload(files, (paths) => addPdfToMergeList(paths));
      }
    }
  };

  // Memoized page numbers + O(1) Set/Map lookups so 300-page PDFs never run O(P^2) linear scans!
  const totalExtractPages = extractPdfInfo?.page_count || extractPdfThumbnails.length;
  const selectedExtractPageNums = useMemo(() => {
    return parseExtractPageNums(extractRange, totalExtractPages);
  }, [extractRange, totalExtractPages]);
  const selectedExtractSet = useMemo(() => new Set(selectedExtractPageNums), [selectedExtractPageNums]);

  const parsedSplitGroups = useMemo(() => {
    return parseRangeSpec(splitRanges, splitPdfInfo?.page_count || splitThumbnails.length);
  }, [splitRanges, splitPdfInfo, splitThumbnails.length]);
  const splitThumbMap = useMemo(() => {
    const m = new Map();
    for (const tb of splitThumbnails) m.set(tb.page_num, tb);
    return m;
  }, [splitThumbnails]);

  const toggleExtractPageNum = (pageNum) => {
    const currentSet = new Set(selectedExtractPageNums);
    if (currentSet.has(pageNum)) {
      currentSet.delete(pageNum);
    } else {
      currentSet.add(pageNum);
    }
    const updatedRange = formatPageNumsToRange(Array.from(currentSet), totalExtractPages, t('tools.allDefault'));
    setExtractRange(updatedRange);
  };

  const toolCards = [
    {
      id: 'reorder_rotate',
      title: t('tools.reorderTitle'),
      badge: t('tools.reorderBadge'),
      icon: RotateCw,
      accentColor: '#ff4d4d',
      bgLight: '#fff5f5',
      desc: t('tools.reorderDesc')
    },
    {
      id: 'convert_word',
      title: t('tools.wordTitle'),
      badge: t('tools.wordBadge'),
      icon: FileText,
      accentColor: '#2d5da1',
      bgLight: '#f0f5ff',
      desc: t('tools.wordDesc')
    },
    {
      id: 'convert_excel',
      title: t('tools.excelTitle'),
      badge: t('tools.excelBadge'),
      icon: FileSpreadsheet,
      accentColor: '#16a34a',
      bgLight: '#f0fdf4',
      desc: t('tools.excelDesc')
    },
    {
      id: 'convert_pptx',
      title: t('tools.pptxTitle'),
      badge: t('tools.pptxBadge'),
      icon: Presentation,
      accentColor: '#f59e0b',
      bgLight: '#fffbe6',
      desc: t('tools.pptxDesc')
    },
    {
      id: 'extract_img',
      title: t('tools.extractTitle'),
      badge: t('tools.extractBadge'),
      icon: FileImage,
      accentColor: '#8b5cf6',
      bgLight: '#f5f3ff',
      desc: t('tools.extractDesc')
    },
    {
      id: 'images_to_pdf',
      title: t('tools.unionTitle'),
      badge: t('tools.unionBadge'),
      icon: ImageIcon,
      accentColor: '#0d9488',
      bgLight: '#f0fdfa',
      desc: t('tools.unionDesc')
    },
    {
      id: 'split_pdf',
      title: t('tools.splitTitle'),
      badge: t('tools.splitBadge'),
      icon: Scissors,
      accentColor: '#e11d48',
      bgLight: '#fff1f2',
      desc: t('tools.splitDesc')
    },
    {
      id: 'merge_pdfs',
      title: t('tools.mergeTitle'),
      badge: t('tools.mergeBadge'),
      icon: Layers,
      accentColor: '#4f46e5',
      bgLight: '#eeefeb',
      desc: t('tools.mergeDesc')
    }
  ];

  return (
    <div
      style={{ padding: '24px', width: '100%', height: '100%', overflowY: 'auto', background: 'var(--bg-paper)', boxSizing: 'border-box', position: 'relative' }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFiles && activeTool && (
        <div className="dropzone-overlay">
          <div className="dropzone-box">
            <Upload size={48} color="var(--accent-red)" />
            <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.8rem', margin: 0 }}>
              {t('tools.dropOverlay')}
            </h3>
          </div>
        </div>
      )}

      {/* Lightbox Modal for High-Res Inspection */}
      {lightboxImage && (
        <PageLightboxModal 
          imageInfo={lightboxImage} 
          onClose={() => setLightboxImage(null)} 
          t={t}
        />
      )}

      {/* Hidden File Inputs for Web Mode Fallback */}
      <input id="reorder-pdf-input" type="file" accept=".pdf" style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (p) => loadReorderPdf(p[0]))} />
      <input id="convert-source-input" type="file" accept="*/*" style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (p) => applyConvertSourcePath(p[0]))} />
      <input id="extract-pdf-input" type="file" accept=".pdf" style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (p) => loadExtractPdf(p[0]))} />
      <input id="split-pdf-input" type="file" accept=".pdf" style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (p) => loadSplitPdf(p[0]))} />
      <input id="img-to-pdf-input" type="file" accept=".png,.jpg,.jpeg,.webp,.bmp" multiple style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (paths) => addImageToUnionList(paths))} />
      <input id="merge-pdf-input" type="file" accept=".pdf" multiple style={{ display: 'none' }} onChange={(e) => handleWebUpload(e.target.files, (paths) => addPdfToMergeList(paths))} />

      {/* Header Banner */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '28px', flexWrap: 'wrap', gap: '16px', width: '100%' }}>
        <div>
          <h2 style={{ fontFamily: 'Kalam, cursive', fontSize: '2.2rem', margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><Sparkles size={32} color="var(--accent-red)" /></span>
            {t('tools.title')}
          </h2>
          <p style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.25rem', color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>
            {t('tools.subtitle')}
          </p>
        </div>

        {activeTool && (
          <button 
            onClick={() => setActiveTool(null)}
            className="btn btn-amber"
            style={{ padding: '10px 20px', fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
          >
            <span className="icon-centered"><ArrowLeft size={22} /></span> {t('tools.backBtn')}
          </button>
        )}
      </div>

      {toolsJob && (
        <div style={{ marginBottom: '20px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <ProgressBarCard job={toolsJob} onCancel={cancelActiveJob} />
          {!activeTool && toolsJob.sub_tab && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setActiveTool(toolsJob.sub_tab)}
                className="btn btn-secondary"
                style={{ padding: '6px 14px', fontSize: '0.95rem', background: '#ffffff' }}
              >
                <Eye size={16} color="var(--accent-blue)" />
                <span>{t('jobs.openRunningToolBtn')}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ================= VIEW 1: TOOL CATALOG DASHBOARD GRID ================= */}
      {!activeTool && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))', gap: '24px', width: '100%' }}>
          {toolCards.map((card) => {
            const IconComp = card.icon;
            const isCardDragTarget = dragHoverCardId === card.id;
            return (
              <div 
                key={card.id}
                onDragOver={(e) => {
                  if (hasDroppedFilesOrSession(e.dataTransfer)) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragHoverCardId !== card.id) setDragHoverCardId(card.id);
                  }
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget)) return;
                  if (dragHoverCardId === card.id) setDragHoverCardId(null);
                }}
                onDrop={(e) => {
                  const sessionPaths = extractSessionDroppedPaths(e.dataTransfer);
                  if (sessionPaths.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragHoverCardId(null);
                    setActiveTool(card.id);
                    applyPathsToTool(card.id, sessionPaths);
                    return;
                  }
                  if (e.dataTransfer?.files?.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragHoverCardId(null);
                    const dropped = e.dataTransfer.files;
                    setActiveTool(card.id);
                    handleWebUpload(dropped, (paths) => applyPathsToTool(card.id, paths));
                  }
                }}
                onClick={() => {
                  setActiveTool(card.id);
                  if (toolsJob?.sub_tab !== card.id) {
                    setConvertSourcePath('');
                    setConvertResult(null);
                    if (card.id === 'convert_word') setConvertMode('pdf_to_word');
                    if (card.id === 'convert_excel') setConvertMode('pdf_to_excel');
                    if (card.id === 'convert_pptx') setConvertMode('pdf_to_pptx');
                  }
                }}
                className="paper-card-thick tool-card-item"
                style={{
                  outline: isCardDragTarget ? `3px dashed ${card.accentColor}` : 'none',
                  outlineOffset: '3px',
                  padding: '24px',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  background: card.bgLight,
                  transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                  border: '3px solid var(--border-lead)',
                  width: '100%',
                  boxSizing: 'border-box'
                }}
                onMouseOver={(e) => {
                  e.currentTarget.style.transform = 'translateY(-4px) rotate(0.5deg)';
                  e.currentTarget.style.boxShadow = '8px 8px 0px 0px #2d2d2d';
                  const btn = e.currentTarget.querySelector('.tool-card-btn');
                  if (btn) {
                    btn.style.background = card.accentColor;
                    btn.style.color = '#ffffff';
                    btn.style.transform = 'scale(1.04)';
                  }
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.transform = 'translateY(0) rotate(0deg)';
                  e.currentTarget.style.boxShadow = 'var(--shadow-lg)';
                  const btn = e.currentTarget.querySelector('.tool-card-btn');
                  if (btn) {
                    btn.style.background = '#ffffff';
                    btn.style.color = 'var(--text-primary)';
                    btn.style.transform = 'scale(1)';
                  }
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                    <div style={{
                      width: '64px',
                      height: '64px',
                      minWidth: '64px',
                      minHeight: '64px',
                      borderRadius: 'var(--wobbly-sm)',
                      background: '#ffffff',
                      border: '3px solid var(--border-lead)',
                      boxShadow: '3px 3px 0px 0px #2d2d2d',
                      display: 'grid',
                      placeItems: 'center',
                      boxSizing: 'border-box',
                      flexShrink: 0
                    }}>
                      <IconComp 
                        size={36} 
                        color={card.accentColor} 
                        className="icon-geo-centered" 
                        style={{ display: 'block', width: '36px', height: '36px', margin: 0, padding: 0 }} 
                      />
                    </div>
                    <span className="stamp-badge" style={{ background: card.accentColor, color: '#ffffff', fontSize: '0.85rem', padding: '4px 10px' }}>
                      {card.badge}
                    </span>
                  </div>

                  <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.6rem', margin: '0 0 10px 0', color: 'var(--text-primary)' }}>
                    {card.title}
                  </h3>

                  <p style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.2rem', color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                    {card.desc}
                  </p>
                </div>

                <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                  <span className="btn tool-card-btn" style={{ padding: '8px 18px', fontSize: '1.1rem', background: '#ffffff', transition: 'all 0.15s ease', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                    {t('tools.openToolBtn')}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ================= VIEW 2: TOOL 1 - REORDER & ROTATE PDF ================= */}
      {activeTool === 'reorder_rotate' && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>
          <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><RotateCw size={32} color="var(--accent-red)" /></span>
            {t('tools.reorderTitle')}
          </h3>
          <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '24px' }}>
            {t('tools.reorderDesc')}
          </p>

          <div style={{ display: 'flex', gap: '16px', marginBottom: '24px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={handleSelectReorderPdf} className="btn btn-amber" style={{ fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <span className="icon-centered"><FolderOpen size={24} /></span> {reorderPdfPath ? t('tools.changePdfBtn') : t('tools.selectPdfBtn')}
            </button>

            {reorderPdfPath && (
              <span style={{ fontSize: '1.15rem', background: '#f4f1ea', padding: '8px 14px', borderRadius: 'var(--wobbly-sm)', border: '2px solid var(--border-lead)', fontWeight: 600 }}>
                {reorderPdfPath.split(/[/\\]/).pop()} ({reorderPages.length} {t('tools.pagesCount', { count: reorderPages.length })})
              </span>
            )}
          </div>

          {loadingReorder && (
            <div style={{ padding: '40px', textAlign: 'center', fontSize: '1.3rem', fontFamily: 'Kalam, cursive' }}>
              {t('tools.loadingPreviews')}
            </div>
          )}

          {reorderPages.length > 0 && !loadingReorder && isActiveTab && (
            <>
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleReorderDragEnd}>
                <SortableContext items={reorderPages.slice(0, visibleReorderCount).map(p => p.id)} strategy={rectSortingStrategy}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '20px', marginBottom: '18px' }}>
                    {reorderPages.slice(0, visibleReorderCount).map((page, index) => (
                      <SortablePdfPageCard 
                        key={page.id} 
                        page={page} 
                        index={index} 
                        onRotate={handleRotatePage} 
                        onDelete={handleDeleteReorderPage} 
                        onInspect={openLightbox}
                        t={t}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>

              {visibleReorderCount < reorderPages.length && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', marginBottom: '22px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setVisibleReorderCount((c) => Math.min(reorderPages.length, c + 48))}
                    className="btn btn-secondary"
                    style={{ padding: '8px 18px', fontSize: '1.02rem' }}
                  >
                    {t('workspace.loadMorePages', { shown: visibleReorderCount, total: reorderPages.length })}
                  </button>
                  {reorderPages.length <= 320 && (
                    <button
                      type="button"
                      onClick={() => setVisibleReorderCount(reorderPages.length)}
                      className="btn btn-amber"
                      style={{ padding: '8px 16px', fontSize: '1rem' }}
                    >
                      {t('workspace.showAllPages', { total: reorderPages.length })}
                    </button>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px', background: '#fdfbf7', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', flexWrap: 'wrap', gap: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <label style={{ fontWeight: 600, fontSize: '1.15rem' }}>{t('tools.outputNameLabel')}:</label>
                  <input 
                    type="text" 
                    value={reorderOutputName} 
                    onChange={(e) => setReorderOutputName(e.target.value)} 
                    style={{ padding: '8px 12px', fontSize: '1.1rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', fontFamily: 'Patrick Hand, cursive' }} 
                  />
                </div>

                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                  <button onClick={handleSaveReorderedPdf} disabled={savingReorder || isHeavyBusy} title={busyTooltip} className="btn btn-primary" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    <span className="icon-centered"><Check size={24} /></span> {savingReorder ? t('tools.savingReorderedBtn') : t('tools.saveReorderedBtn')}
                  </button>

                  {reorderResultUrl && (
                    <>
                      <button onClick={() => handleDownloadOutput(reorderResultUrl, reorderOutputName)} className="btn btn-amber" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                        <span className="icon-centered"><Download size={24} /></span> {t('tools.downloadPdfBtn')}
                      </button>
                      <ShareOutputMenu
                        sourceUrl={reorderResultUrl}
                        suggestedName={reorderOutputName}
                        onNotify={onShowModal}
                      />
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ================= VIEW 3: FORMAT CONVERSIONS ================= */}
      {(activeTool === 'convert_word' || activeTool === 'convert_excel' || activeTool === 'convert_pptx') && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>

          {activeTool === 'convert_word' && (
            <>
              <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="icon-centered"><FileText size={32} color="var(--accent-blue)" /></span> {t('tools.wordTitle')}
              </h3>
              <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '20px' }}>
                {t('tools.wordDesc')}
              </p>
              <div style={{ display: 'flex', gap: '12px', marginBottom: '24px', flexWrap: 'wrap' }}>
                <button onClick={() => { setConvertMode('pdf_to_word'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'pdf_to_word' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.pdfToWord')}
                </button>
                <button onClick={() => { setConvertMode('word_to_pdf'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'word_to_pdf' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.wordToPdf')}
                </button>
              </div>
            </>
          )}

          {activeTool === 'convert_excel' && (
            <>
              <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="icon-centered"><FileSpreadsheet size={32} color="#16a34a" /></span> {t('tools.excelTitle')}
              </h3>
              <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '20px' }}>
                {t('tools.excelDesc')}
              </p>
              <div style={{ display: 'flex', gap: '12px', marginBottom: '24px', flexWrap: 'wrap' }}>
                <button onClick={() => { setConvertMode('pdf_to_excel'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'pdf_to_excel' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.pdfToExcel')}
                </button>
                <button onClick={() => { setConvertMode('excel_to_pdf'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'excel_to_pdf' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.excelToPdf')}
                </button>
              </div>
            </>
          )}

          {activeTool === 'convert_pptx' && (
            <>
              <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="icon-centered"><Presentation size={32} color="#f59e0b" /></span> {t('tools.pptxTitle')}
              </h3>
              <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '20px' }}>
                {t('tools.pptxDesc')}
              </p>
              <div style={{ display: 'flex', gap: '12px', marginBottom: '24px', flexWrap: 'wrap' }}>
                <button onClick={() => { setConvertMode('pdf_to_pptx'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'pdf_to_pptx' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.pdfToPptx')}
                </button>
                <button onClick={() => { setConvertMode('pptx_to_pdf'); setConvertSourcePath(''); setConvertResult(null); }} className={`btn ${convertMode === 'pptx_to_pdf' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '1.15rem' }}>
                  {t('tools.pptxToPdf')}
                </button>
              </div>
            </>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', background: '#fdfbf7', padding: '24px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)' }}>
            <div>
              <label style={{ display: 'block', fontWeight: 600, fontSize: '1.2rem', marginBottom: '8px' }}>
                {t('tools.sourceFileLabel')}
              </label>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <button onClick={handleSelectConvertSource} className="btn btn-amber" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                  <span className="icon-centered"><FolderOpen size={22} /></span> {convertSourcePath ? t('tools.changeFileBtn') : t('tools.selectFileBtn')}
                </button>
              </div>

              {convertSourcePath && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', background: '#ffffff', padding: '16px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', boxShadow: '3px 3px 0px 0px #2d2d2d', marginTop: '14px' }}>
                  <div style={{ width: '56px', height: '56px', borderRadius: 'var(--wobbly-sm)', background: '#f4f1ea', border: '2px solid var(--border-lead)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    {convertMode.includes('excel') ? <span className="icon-centered"><FileSpreadsheet size={32} color="#16a34a" /></span> : (convertMode.includes('pptx') ? <span className="icon-centered"><Presentation size={32} color="#f59e0b" /></span> : <span className="icon-centered"><FileText size={32} color="#2d5da1" /></span>)}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                    <span style={{ fontFamily: 'Kalam, cursive', fontSize: '1.35rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {convertSourcePath.split(/[/\\]/).pop()}
                    </span>
                    <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.05rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                      {convertSourcePath}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label style={{ display: 'block', fontWeight: 600, fontSize: '1.2rem', marginBottom: '8px' }}>
                {t('tools.outputNameLabel')}
              </label>
              <input 
                type="text" 
                value={convertOutputName} 
                onChange={(e) => setConvertOutputName(e.target.value)} 
                style={{ padding: '10px 14px', fontSize: '1.15rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', width: '100%', maxWidth: '400px', fontFamily: 'Patrick Hand, cursive' }} 
              />
            </div>

            <div style={{ marginTop: '10px', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              <button onClick={handleRunConversion} disabled={convertingFormat || isHeavyBusy || !convertSourcePath} title={busyTooltip} className="btn btn-primary" style={{ padding: '12px 28px', fontSize: '1.25rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <span className="icon-centered"><Sparkles size={24} /></span> {convertingFormat ? t('tools.convertingDocBtn') : t('tools.convertDocBtn')}
              </button>

              {convertResult && (
                <>
                  <button onClick={() => handleDownloadOutput(convertResult.url, convertResult.filename)} className="btn btn-amber" style={{ padding: '12px 28px', fontSize: '1.25rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    <span className="icon-centered"><Download size={24} /></span> {t('tools.downloadFileBtn', { filename: convertResult.filename, size: convertResult.size_mb })}
                  </button>
                  <ShareOutputMenu
                    sourceUrl={convertResult.url}
                    suggestedName={convertResult.filename}
                    onNotify={onShowModal}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= VIEW 4: EXTRACT IMAGES ================= */}
      {activeTool === 'extract_img' && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>
          <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><FileImage size={32} color="#8b5cf6" /></span>
            {t('tools.extractTitle')}
          </h3>
          <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '24px' }}>
            {t('tools.extractDesc')}
          </p>

          <div style={{ display: 'flex', gap: '16px', marginBottom: '24px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={handleSelectExtractPdf} className="btn btn-amber" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <span className="icon-centered"><FolderOpen size={22} /></span> {extractPdfPath ? t('tools.changePdfBtn') : t('tools.selectPdfBtn')}
            </button>
            {extractPdfPath && (
              <span style={{ fontSize: '1.15rem', background: '#ffffff', padding: '8px 14px', borderRadius: 'var(--wobbly-sm)', border: '2px solid var(--border-lead)', fontWeight: 600 }}>
                {extractPdfPath.split(/[/\\]/).pop()} {extractPdfInfo && `(${extractPdfInfo.page_count} ${t('tools.pagesCount', { count: extractPdfInfo.page_count })})`}
              </span>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', marginBottom: '24px', background: '#fdfbf7', padding: '20px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)' }}>
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>{t('tools.rangeLabel')}</label>
              <input type="text" value={extractRange} onChange={(e) => setExtractRange(e.target.value)} placeholder={`${t('tools.allDefault')}, 1-3, 5`} style={{ padding: '8px 12px', fontSize: '1.1rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', width: '100%' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>{t('tools.formatLabel')}</label>
              <SketchSelect 
                value={extractFormat} 
                onChange={(val) => setExtractFormat(val)}
                options={[
                  { value: 'PNG', label: 'PNG (Lossless)' },
                  { value: 'JPG', label: 'JPG (Optimizado)' }
                ]}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>{t('tools.dpiLabel')}</label>
              <SketchSelect 
                value={extractDpi} 
                onChange={(val) => setExtractDpi(Number(val))}
                options={[
                  { value: 150, label: '150 DPI' },
                  { value: 300, label: '300 DPI' },
                  { value: 600, label: '600 DPI' }
                ]}
              />
            </div>
          </div>

          {/* REAL-TIME INTERACTIVE PAGE THUMBNAIL PREVIEW GALLERY (Virtualized + O(1) Set lookup!) */}
          {extractPdfPath && extractPdfThumbnails.length > 0 && isActiveTab && (
            <div style={{ marginBottom: '24px', background: '#fdfbf7', padding: '20px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
                <h4 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.4rem', margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span className="icon-centered"><Eye size={24} color="#8b5cf6" /></span>
                  {t('tools.previewHeading')} — {t('tools.selectedPagesPreview', { count: selectedExtractPageNums.length, total: totalExtractPages })}
                </h4>
                <span style={{ fontSize: '0.95rem', color: 'var(--accent-blue)', fontFamily: 'Patrick Hand, cursive', fontWeight: 600 }}>
                  {t('tools.clickThumbHint')}
                </span>
              </div>

              <div
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (visibleExtractCount < extractPdfThumbnails.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
                    setVisibleExtractCount((c) => Math.min(extractPdfThumbnails.length, c + 48));
                  }
                }}
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: '14px', maxHeight: '380px', overflowY: 'auto', paddingRight: '4px' }}
              >
                {extractPdfThumbnails.slice(0, visibleExtractCount).map((thumb) => {
                  const pNum = thumb.page_num;
                  const isPageSelected = selectedExtractSet.has(pNum);
                  return (
                    <div 
                      key={pNum} 
                      onClick={() => toggleExtractPageNum(pNum)}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        background: isPageSelected ? '#f5f3ff' : '#ffffff',
                        border: isPageSelected ? '3px solid #8b5cf6' : '2px dashed var(--border-lead)',
                        borderRadius: 'var(--wobbly-sm)',
                        padding: '8px',
                        boxShadow: isPageSelected ? '3px 3px 0px 0px #2d2d2d' : 'none',
                        opacity: isPageSelected ? 1 : 0.55,
                        cursor: 'pointer',
                        transition: 'all 0.12s ease'
                      }}
                      title={t('tools.clickThumbHint')}
                    >
                      {/* Selection Check Badge */}
                      <div style={{
                        position: 'absolute',
                        top: '6px',
                        left: '6px',
                        width: '22px',
                        height: '22px',
                        borderRadius: '50%',
                        background: isPageSelected ? '#8b5cf6' : '#ffffff',
                        border: '2px solid var(--border-lead)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 2
                      }}>
                        {isPageSelected && <Check size={13} color="#ffffff" strokeWidth={3} />}
                      </div>

                      {/* Lightbox Zoom Button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openLightbox(`${API_BASE}${thumb.url}`, t('tools.pageBadge', { num: pNum }));
                        }}
                        style={{
                          position: 'absolute',
                          top: '6px',
                          right: '6px',
                          width: '24px',
                          height: '24px',
                          borderRadius: '50%',
                          background: '#ffffff',
                          border: '2px solid var(--border-lead)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          zIndex: 2
                        }}
                        title={t('tools.lightboxPreview')}
                      >
                        <Eye size={13} color="var(--text-primary)" />
                      </button>

                      <div style={{ width: '100%', height: '110px', border: '1px solid var(--border-lead)', borderRadius: '4px', overflow: 'hidden', background: '#e5e0d8', marginBottom: '6px' }}>
                        <img src={`${API_BASE}${thumb.url}`} alt={`P.${pNum}`} loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      </div>
                      <span className="stamp-badge" style={{ background: isPageSelected ? '#8b5cf6' : 'var(--text-muted)', color: '#ffffff', fontSize: '0.75rem', padding: '1px 6px' }}>
                        {t('tools.pageBadge', { num: pNum })}
                      </span>
                    </div>
                  );
                })}
              </div>

              {selectedExtractPageNums.length === 0 && (
                <div style={{ paddingTop: '12px', color: 'var(--accent-red)', fontFamily: 'Patrick Hand, cursive', fontSize: '1.1rem' }}>
                  {t('tools.noPagesSelected')}
                </div>
              )}
            </div>
          )}

          <button onClick={async () => {
            if (!extractPdfPath || selectedExtractPageNums.length === 0) return;
            setExtracting(true);
            try {
              await runToolJob(
                'extract_images',
                { pdf_path: extractPdfPath, page_range: extractRange, format_type: extractFormat, dpi: extractDpi },
                (data) => setExtractZipUrl(data?.zip_url || '')
              );
            } finally { setExtracting(false); }
          }} disabled={extracting || isHeavyBusy || !extractPdfPath || selectedExtractPageNums.length === 0} title={busyTooltip} className="btn btn-primary" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><Sparkles size={24} /></span> {extracting ? t('tools.extractingBtn') : t('tools.extractBtn')}
          </button>

          {extractZipUrl && (
            <div style={{ marginTop: '20px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button onClick={() => handleDownloadOutput(extractZipUrl, "Imagenes_Extraidas.zip")} className="btn btn-amber" style={{ fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <span className="icon-centered"><Download size={22} /></span> {t('tools.downloadZipBtn')}
              </button>
              <ShareOutputMenu
                sourceUrl={extractZipUrl}
                suggestedName="Imagenes_Extraidas.zip"
                onNotify={onShowModal}
              />
            </div>
          )}
        </div>
      )}

      {/* ================= VIEW 5: IMAGES TO PDF ================= */}
      {activeTool === 'images_to_pdf' && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>
          <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><ImageIcon size={32} color="#0d9488" /></span>
            {t('tools.unionTitle')}
          </h3>
          <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '24px' }}>
            {t('tools.unionDesc')}
          </p>

          <button onClick={handleSelectImagesForUnion} className="btn btn-amber" style={{ marginBottom: '20px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><FolderOpen size={22} /></span> {t('tools.selectImagesBtn')}
          </button>

          {selectedImages.length > 0 && (
            <div style={{ background: '#fdfbf7', padding: '20px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', marginBottom: '20px' }}>
              <h4 style={{ margin: '0 0 14px 0', fontFamily: 'Kalam, cursive', fontSize: '1.4rem' }}>
                {t('tools.imagesToUnionHeading', { count: selectedImages.length })}
              </h4>

              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => {
                const { active, over } = e;
                if (active.id !== over?.id) {
                  setSelectedImages((items) => {
                    const oldIndex = items.findIndex((i) => i.id === active.id);
                    const newIndex = items.findIndex((i) => i.id === over.id);
                    return arrayMove(items, oldIndex, newIndex);
                  });
                }
              }}>
                <SortableContext items={selectedImages.map(img => img.id)} strategy={verticalListSortingStrategy}>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {selectedImages.map((img, idx) => (
                      <SortableImageItem 
                        key={img.id} 
                        item={img} 
                        index={idx} 
                        onDelete={(id) => setSelectedImages(prev => prev.filter(item => item.id !== id))} 
                        onInspect={openLightbox}
                        t={t}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '20px', flexWrap: 'wrap' }}>
            <label style={{ fontWeight: 600, fontSize: '1.15rem' }}>{t('tools.outputNameLabel')}:</label>
            <input 
              type="text" 
              value={outputPdfName} 
              onChange={(e) => setOutputPdfName(e.target.value)} 
              style={{ padding: '8px 12px', fontSize: '1.1rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', fontFamily: 'Patrick Hand, cursive' }} 
            />
          </div>

          <button onClick={async () => {
            if (selectedImages.length === 0) return;
            setConvertingImages(true);
            try {
              await runToolJob(
                'images_to_pdf',
                { image_paths: selectedImages.map(i => i.path), output_filename: outputPdfName },
                (data) => setConvertedPdfUrl(data?.url || '')
              );
            } finally { setConvertingImages(false); }
          }} disabled={convertingImages || isHeavyBusy || selectedImages.length === 0} title={busyTooltip} className="btn btn-primary" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><Sparkles size={24} /></span> {convertingImages ? t('tools.convertingBtn') : t('tools.convertBtn')}
          </button>

          {convertedPdfUrl && (
            <div style={{ marginTop: '20px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button onClick={() => handleDownloadOutput(convertedPdfUrl, outputPdfName)} className="btn btn-amber" style={{ fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <span className="icon-centered"><Download size={22} /></span> {t('tools.downloadPdfBtn')}
              </button>
              <ShareOutputMenu
                sourceUrl={convertedPdfUrl}
                suggestedName={outputPdfName}
                onNotify={onShowModal}
              />
            </div>
          )}
        </div>
      )}

      {/* ================= VIEW 6: SPLIT PDF ================= */}
      {activeTool === 'split_pdf' && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>
          <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><Scissors size={32} color="#e11d48" /></span>
            {t('tools.splitTitle')}
          </h3>
          <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '24px' }}>
            {t('tools.splitDesc')}
          </p>

          <div style={{ display: 'flex', gap: '16px', marginBottom: '24px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={handleSelectSplitPdf} className="btn btn-amber" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <span className="icon-centered"><FolderOpen size={22} /></span> {splitPdfPath ? t('tools.changePdfBtn') : t('tools.selectPdfBtn')}
            </button>
            {splitPdfPath && (
              <span style={{ fontSize: '1.15rem', background: '#ffffff', padding: '8px 14px', borderRadius: 'var(--wobbly-sm)', border: '2px solid var(--border-lead)', fontWeight: 600 }}>
                {splitPdfPath.split(/[/\\]/).pop()} {splitPdfInfo && `(${splitPdfInfo.page_count} ${t('tools.pagesCount', { count: splitPdfInfo.page_count })})`}
              </span>
            )}
          </div>

          <div style={{ marginBottom: '24px', background: '#fdfbf7', padding: '20px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)' }}>
            <label style={{ display: 'block', fontWeight: 600, fontSize: '1.2rem', marginBottom: '8px' }}>
              {t('tools.splitRangeLabel')}
            </label>
            <input 
              type="text" 
              value={splitRanges} 
              onChange={(e) => setSplitRanges(e.target.value)} 
              placeholder="1-3, 4, 5-10" 
              style={{ padding: '10px 14px', fontSize: '1.15rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', width: '100%', fontFamily: 'Patrick Hand, cursive' }} 
            />
          </div>

          {/* LIVE VISUAL GROUPING PREVIEW CARDS (O(1) Map lookup + Capped preview strip!) */}
          {splitPdfPath && splitThumbnails.length > 0 && isActiveTab && (
            <div style={{ marginBottom: '28px' }}>
              <h4 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.4rem', margin: '0 0 16px 0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span className="icon-centered"><Layers size={24} color="var(--accent-red)" /></span>
                {t('tools.groupPreview')}
              </h4>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '20px' }}>
                {parsedSplitGroups.slice(0, 36).map((group, gIdx) => (
                  <div 
                    key={gIdx} 
                    style={{
                      background: '#ffffff',
                      border: '2px solid var(--border-lead)',
                      borderRadius: 'var(--wobbly-sm)',
                      boxShadow: '3px 3px 0px 0px #2d2d2d',
                      padding: '16px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between'
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                        <span className="stamp-badge" style={{ background: '#e11d48', color: '#ffffff', fontSize: '0.85rem' }}>
                          PDF #{gIdx + 1}
                        </span>
                        <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive' }}>
                          {t('tools.sheetsCount', { count: group.pages.length })}
                        </span>
                      </div>

                      <h5 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.2rem', margin: '0 0 12px 0' }}>
                        {group.label}
                      </h5>

                      <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '8px' }}>
                        {group.pages.slice(0, 10).map((pNum) => {
                          const thumb = splitThumbMap.get(pNum);
                          return (
                            <div 
                              key={pNum} 
                              onClick={() => thumb && openLightbox(`${API_BASE}${thumb.url}`, `PDF #${gIdx + 1}`, t('tools.pageBadge', { num: pNum }))}
                              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0, cursor: thumb ? 'pointer' : 'default' }}
                              title={t('tools.lightboxPreview')}
                            >
                              <div style={{ width: '60px', height: '80px', border: '1px solid var(--border-lead)', borderRadius: '4px', overflow: 'hidden', background: '#e5e0d8' }}>
                                {thumb ? (
                                  <img src={`${API_BASE}${thumb.url}`} alt={`P.${pNum}`} loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                ) : (
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', fontSize: '0.8rem' }}>
                                    #{pNum}
                                  </div>
                                )}
                              </div>
                              <span style={{ fontSize: '0.75rem', fontFamily: 'Patrick Hand, cursive', marginTop: '2px' }}>{t('tools.pageBadge', { num: pNum })}</span>
                            </div>
                          );
                        })}
                        {group.pages.length > 10 && (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 10px', background: 'var(--bg-muted)', border: '1px solid var(--border-lead)', borderRadius: '4px', fontFamily: 'Kalam, cursive', fontSize: '0.85rem', flexShrink: 0 }}>
                            +{group.pages.length - 10}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button onClick={async () => {
            if (!splitPdfPath) return;
            setSplitting(true);
            try {
              await runToolJob(
                'split_pdf',
                { pdf_path: splitPdfPath, range_spec: splitRanges },
                (data) => setSplitZipUrl(data?.zip_url || '')
              );
            } finally { setSplitting(false); }
          }} disabled={splitting || isHeavyBusy || !splitPdfPath} title={busyTooltip} className="btn btn-primary" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><Scissors size={24} /></span> {splitting ? t('tools.splittingBtn') : t('tools.splitBtn')}
          </button>

          {splitZipUrl && (
            <div style={{ marginTop: '20px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button onClick={() => handleDownloadOutput(splitZipUrl, "Extractos_PDF.zip")} className="btn btn-amber" style={{ fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <span className="icon-centered"><Download size={22} /></span> {t('tools.downloadSplitZipBtn')}
              </button>
              <ShareOutputMenu
                sourceUrl={splitZipUrl}
                suggestedName="Extractos_PDF.zip"
                onNotify={onShowModal}
              />
            </div>
          )}
        </div>
      )}

      {/* ================= VIEW 7: MERGE PDFS ================= */}
      {activeTool === 'merge_pdfs' && (
        <div className="paper-card-thick" style={{ padding: '28px', background: 'var(--bg-surface)', width: '100%', boxSizing: 'border-box', position: 'relative' }}>
          <h3 style={{ fontSize: '1.8rem', fontFamily: 'Kalam, cursive', margin: '0 0 12px 0', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="icon-centered"><Layers size={32} color="#4f46e5" /></span>
            {t('tools.mergeTitle')}
          </h3>
          <p style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '24px' }}>
            {t('tools.mergeDesc')}
          </p>

          <button onClick={handleSelectPdfsForMerge} className="btn btn-amber" style={{ marginBottom: '20px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><FolderOpen size={22} /></span> {t('tools.addMergePdfsBtn')}
          </button>

          {selectedMergePdfs.length > 0 && (
            <div style={{ background: '#fdfbf7', padding: '20px', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', marginBottom: '20px' }}>
              <h4 style={{ margin: '0 0 14px 0', fontFamily: 'Kalam, cursive', fontSize: '1.4rem' }}>
                {t('tools.pdfsToMergeHeading', { count: selectedMergePdfs.length })}
              </h4>

              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => {
                const { active, over } = e;
                if (active.id !== over?.id) {
                  setSelectedMergePdfs((items) => {
                    const oldIndex = items.findIndex((i) => i.id === active.id);
                    const newIndex = items.findIndex((i) => i.id === over.id);
                    return arrayMove(items, oldIndex, newIndex);
                  });
                }
              }}>
                <SortableContext items={selectedMergePdfs.map(p => p.id)} strategy={verticalListSortingStrategy}>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {selectedMergePdfs.map((pdf, idx) => (
                      <SortablePdfItem 
                        key={pdf.id} 
                        item={pdf} 
                        index={idx} 
                        onDelete={(id) => setSelectedMergePdfs(prev => prev.filter(item => item.id !== id))} 
                        apiBase={API_BASE}
                        onInspect={openLightbox}
                        t={t}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '20px', flexWrap: 'wrap' }}>
            <label style={{ fontWeight: 600, fontSize: '1.15rem' }}>{t('tools.outputNameLabel')}:</label>
            <input 
              type="text" 
              value={mergeOutputName} 
              onChange={(e) => setMergeOutputName(e.target.value)} 
              style={{ padding: '8px 12px', fontSize: '1.1rem', border: '2px solid var(--border-lead)', borderRadius: 'var(--wobbly-sm)', fontFamily: 'Patrick Hand, cursive' }} 
            />
          </div>

          <button onClick={async () => {
            if (selectedMergePdfs.length < 2) return;
            setMerging(true);
            try {
              await runToolJob(
                'merge_pdfs',
                { pdf_paths: selectedMergePdfs.map(p => p.path), output_filename: mergeOutputName },
                (data) => setMergedResult(data)
              );
            } finally { setMerging(false); }
          }} disabled={merging || isHeavyBusy || selectedMergePdfs.length < 2} title={busyTooltip} className="btn btn-primary" style={{ fontSize: '1.25rem', padding: '12px 24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span className="icon-centered"><Layers size={24} /></span> {merging ? t('tools.mergingBtn') : t('tools.mergeBtn')}
          </button>

          {mergedResult && (
            <div style={{ marginTop: '20px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button onClick={() => handleDownloadOutput(mergedResult.url, mergeOutputName)} className="btn btn-amber" style={{ fontSize: '1.2rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <span className="icon-centered"><Download size={22} /></span> {t('tools.downloadMergedBtn')}
              </button>
              <ShareOutputMenu
                sourceUrl={mergedResult.url}
                suggestedName={mergeOutputName}
                onNotify={onShowModal}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

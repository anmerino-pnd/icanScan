import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  GitCompareArrows,
  FolderOpen,
  ArrowLeftRight,
  FileText,
  FileCode2,
  FileJson,
  Sparkles,
  Search,
  ChevronUp,
  ChevronDown,
  Download,
  RefreshCcw,
  Trash2,
  Columns2,
  AlignLeft,
  Table2,
  Eye,
  AlertTriangle,
  CheckCircle2,
  ListTree,
  ClipboardPaste,
  SlidersHorizontal,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  X
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useJobs } from '../context/JobContext';
import { useWorkspaceFiles } from '../context/WorkspaceFilesContext';
import SketchSelect from './SketchSelect';
import ProgressBarCard from './ProgressBarCard';
import { API_BASE } from '../utils/api';
import {
  pickNativeFiles,
  hasDroppedFilesOrSession,
  extractSessionDroppedPaths
} from '../utils/fileActions';

const DIFF_EXTENSIONS = [
  'pdf', 'docx', 'doc', 'json', 'xml', 'txt', 'md', 'csv', 'log',
  'ipynb', 'py', 'js', 'jsx', 'ts', 'tsx', 'java', 'kt', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'sql',
  'sh', 'ps1', 'bat', 'html', 'css', 'scss', 'yaml', 'yml', 'toml', 'ini', 'env', 'r', 'dart', 'vue', 'svelte'
];

const FORMAT_COLORS = {
  pdf: '#e11d48',
  docx: '#2d5da1',
  json: '#d97706',
  xml: '#7c3aed',
  ipynb: '#ea580c',
  py: '#2563eb',
  js: '#ca8a04',
  jsx: '#0284c7',
  ts: '#1d4ed8',
  tsx: '#1d4ed8',
  sql: '#0f766e',
  yaml: '#be185d',
  html: '#c2410c',
  css: '#4338ca',
  txt: '#0d9488'
};

const SAMPLES = {
  es: {
    leftName: 'Contrato_y_Factura_v1.xml',
    rightName: 'Contrato_y_Factura_v2.xml',
    leftText: `<Comprobante Version="4.0" Folio="A-1042" Moneda="MXN" SubTotal="12500.00" Total="14500.00">
  <Emisor Rfc="ACM010203AB1" Nombre="Soluciones Digitales ACME S.A." RegimenFiscal="601" />
  <Receptor Rfc="CLI990807XY9" Nombre="Corporativo Norte S.A. de C.V." UsoCFDI="G03" />
  <Conceptos>
    <Concepto Cantidad="1" Descripcion="Licencia Anual iCanScan Studio Empresarial" ValorUnitario="8500.00" Importe="8500.00" />
    <Concepto Cantidad="4" Descripcion="Horas de capacitacion remota" ValorUnitario="1000.00" Importe="4000.00" />
  </Conceptos>
  <Notas>Pago neto a 30 dias naturales a partir de la emision del comprobante.</Notas>
</Comprobante>`,
    rightText: `<Comprobante Version="4.0" Folio="A-1042" Total="16820.00" SubTotal="14500.00" Moneda="MXN">
  <Emisor Rfc="ACM010203AB1" Nombre="Soluciones Digitales ACME S.A. de C.V." RegimenFiscal="601" />
  <Receptor Rfc="CLI990807XY9" Nombre="Corporativo Norte S.A. de C.V." UsoCFDI="G03" />
  <Conceptos>
    <Concepto Cantidad="1" Descripcion="Licencia Anual iCanScan Studio Empresarial" ValorUnitario="9500.00" Importe="9500.00" />
    <Concepto Cantidad="5" Descripcion="Horas de capacitacion y soporte prioritario" ValorUnitario="1000.00" Importe="5000.00" />
  </Conceptos>
  <Notas>Pago neto a 15 dias naturales a partir de la emision del comprobante.</Notas>
</Comprobante>`
  },
  en: {
    leftName: 'config_prod_v1.json',
    rightName: 'config_prod_v2.json',
    leftText: `{
  "service": "icanscan-engine",
  "version": "1.2.0",
  "security": {
    "offlineOnly": true,
    "telemetry": false,
    "maxUploadMb": 25
  },
  "features": ["wia-scan", "pdf-compress", "office-convert"],
  "timeouts": {
    "startupSeconds": 90,
    "ocrSeconds": 30
  }
}`,
    rightText: `{
  "version": "1.3.0",
  "service": "icanscan-engine",
  "timeouts": {
    "startupSeconds": 45,
    "ocrSeconds": 30
  },
  "security": {
    "offlineOnly": true,
    "telemetry": false,
    "maxUploadMb": 50
  },
  "features": ["wia-scan", "pdf-compress", "office-convert", "diff-studio"]
}`
  }
};

function guessFormatFromName(name = '') {
  const lower = (name || '').toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = lower.slice(dotIdx + 1);
    if (ext === 'doc') return 'docx';
    if (ext === 'cfdi') return 'xml';
    if (DIFF_EXTENSIONS.includes(ext)) return ext;
  }
  return 'txt';
}

function renderInlineSpans(spans, fallbackText) {
  if (!spans || spans.length === 0) return fallbackText || '';
  return spans.map((sp, idx) => {
    if (sp.t === 'delete') {
      return <mark key={idx} className="diff-hl-del">{sp.v}</mark>;
    }
    if (sp.t === 'insert') {
      return <mark key={idx} className="diff-hl-ins">{sp.v}</mark>;
    }
    return <React.Fragment key={idx}>{sp.v}</React.Fragment>;
  });
}

function rowHasImages(row) {
  return Boolean((row.left_images && row.left_images.length > 0) || (row.right_images && row.right_images.length > 0));
}

function rowHasChangedImages(row) {
  const lChanged = (row.left_images || []).some((im) => im.status !== 'unchanged');
  const rChanged = (row.right_images || []).some((im) => im.status !== 'unchanged');
  return lChanged || rChanged;
}

// Collapse long consecutive unchanged runs while never hiding inline manual figures when showImages is on
function buildFoldedRows(rows, onlyChanges, expandedFolds, showImages) {
  if (!rows || rows.length === 0) return [];
  if (onlyChanges) {
    return rows
      .filter((r) => r.type !== 'equal' || (showImages && rowHasChangedImages(r)))
      .map((r) => ({ kind: 'row', row: r }));
  }

  const isImportant = (r) => r.type !== 'equal' || (showImages && rowHasImages(r));

  const out = [];
  let i = 0;
  const CONTEXT = 3;
  const MIN_FOLD = 8;

  while (i < rows.length) {
    if (isImportant(rows[i])) {
      out.push({ kind: 'row', row: rows[i] });
      i++;
      continue;
    }
    let j = i;
    while (j < rows.length && !isImportant(rows[j])) j++;
    const runLen = j - i;

    if (runLen > CONTEXT * 2 + MIN_FOLD) {
      const topKeep = i === 0 ? 2 : CONTEXT;
      const botKeep = j === rows.length ? 2 : CONTEXT;
      for (let k = i; k < i + topKeep; k++) {
        out.push({ kind: 'row', row: rows[k] });
      }
      const foldId = `fold_${i}_${j}`;
      const hiddenStart = i + topKeep;
      const hiddenEnd = j - botKeep;
      if (expandedFolds[foldId]) {
        for (let k = hiddenStart; k < hiddenEnd; k++) {
          out.push({ kind: 'row', row: rows[k] });
        }
      } else {
        out.push({
          kind: 'fold',
          foldId,
          count: hiddenEnd - hiddenStart
        });
      }
      for (let k = j - botKeep; k < j; k++) {
        out.push({ kind: 'row', row: rows[k] });
      }
    } else {
      for (let k = i; k < j; k++) {
        out.push({ kind: 'row', row: rows[k] });
      }
    }
    i = j;
  }
  return out;
}

const DiffFigureLightbox = React.memo(function DiffFigureLightbox({ figure, onClose, t }) {
  const [zoom, setZoom] = useState(1.0);

  useEffect(() => {
    if (!figure) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [figure, onClose]);

  if (!figure) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3500,
        background: 'rgba(25, 25, 25, 0.88)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="paper-card-thick"
        style={{
          maxWidth: '94vw',
          maxHeight: '92vh',
          width: '860px',
          display: 'flex',
          flexDirection: 'column',
          background: '#ffffff',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            background: '#f4f1ea',
            borderBottom: '2.5px solid var(--border-lead)',
            gap: '10px',
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span className="stamp-badge" style={{ background: 'var(--accent-blue)', color: '#fff', fontSize: '0.82rem' }}>
              {figure.label || t('tools.lightboxPreview')}
            </span>
            {figure.width && figure.height && (
              <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1rem', color: 'var(--text-secondary)' }}>
                {figure.width} × {figure.height} px
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              className="btn btn-secondary"
              style={{ padding: '3px 9px', fontSize: '0.88rem' }}
            >
              <ZoomOut size={15} />
            </button>
            <span style={{ fontFamily: 'Kalam, cursive', width: '48px', textAlign: 'center', fontWeight: 700 }}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3.0, Number((z + 0.25).toFixed(2))))}
              className="btn btn-secondary"
              style={{ padding: '3px 9px', fontSize: '0.88rem' }}
            >
              <ZoomIn size={15} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="btn btn-danger"
              style={{ padding: '3px 9px', fontSize: '0.88rem', marginLeft: '6px' }}
              title={t('modal.close')}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          style={{
            flex: 1,
            background: '#e5e0d8',
            padding: '20px',
            overflow: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '320px',
            maxHeight: '78vh'
          }}
        >
          <img
            src={`${API_BASE}${figure.url}`}
            alt={figure.label || 'Figure'}
            style={{
              maxWidth: zoom === 1 ? '100%' : 'none',
              maxHeight: zoom === 1 ? '100%' : 'none',
              transform: `scale(${zoom})`,
              transformOrigin: 'center center',
              transition: 'transform 0.14s ease',
              background: '#ffffff',
              border: '2px solid var(--border-lead)',
              boxShadow: '4px 4px 0px 0px rgba(0,0,0,0.22)'
            }}
          />
        </div>
      </div>
    </div>
  );
});

const InlineFigureStrip = React.memo(function InlineFigureStrip({ images, maxImgHeight, onOpenLightbox, t }) {
  if (!images || images.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '4px' }}>
      {images.map((img, idx) => {
        const cls =
          img.status === 'added'
            ? 'diff-figure-card fig-added'
            : img.status === 'removed'
              ? 'diff-figure-card fig-removed'
              : 'diff-figure-card';
        const statusText =
          img.status === 'added'
            ? t('diff.figAddedBadge')
            : img.status === 'removed'
              ? t('diff.figRemovedBadge')
              : t('diff.figKeptBadge');
        const badgeBg = img.status === 'added' ? '#dcfce7' : img.status === 'removed' ? '#fee2e2' : '#f3f0e8';
        const badgeCol = img.status === 'added' ? '#166534' : img.status === 'removed' ? '#991b1b' : '#57534e';

        return (
          <div
            key={`${img.url}_${idx}`}
            className={cls}
            onClick={() => onOpenLightbox(img)}
            title={t('diff.figZoomHint')}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '0.78rem', fontFamily: 'Patrick Hand, cursive' }}>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <ImageIcon size={13} />
                {img.label}
              </span>
              <span style={{ background: badgeBg, color: badgeCol, padding: '1px 7px', borderRadius: '999px', fontWeight: 700 }}>
                {statusText}
              </span>
            </div>
            <img
              src={`${API_BASE}${img.url}`}
              alt={img.label}
              loading="lazy"
              style={{
                maxWidth: '100%',
                maxHeight: `${maxImgHeight}px`,
                width: 'auto',
                height: 'auto',
                objectFit: 'contain',
                borderRadius: '4px',
                background: '#ffffff',
                alignSelf: 'flex-start'
              }}
            />
          </div>
        );
      })}
    </div>
  );
});

export default function DocumentDiffView({ onShowModal, isActiveTab = true, sessionAssignReq = null }) {
  const { t, lang } = useLanguage();
  const { activeJob, isHeavyBusy, runHeavyJob, cancelActiveJob } = useJobs();
  const { recordWorkspaceFiles, refreshRecentFiles } = useWorkspaceFiles();
  const diffJob = activeJob?.tab === 'diff' ? activeJob : null;

  // Left & Right side states
  const [leftSide, setLeftSide] = useState({ mode: 'file', path: '', filename: '', text: '', format: 'txt' });
  const [rightSide, setRightSide] = useState({ mode: 'file', path: '', filename: '', text: '', format: 'txt' });
  const [dragOverSide, setDragOverSide] = useState(null);

  // Comparison options
  const [formatHint, setFormatHint] = useState('auto');
  const [granularity, setGranularity] = useState('word');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [ignoreCase, setIgnoreCase] = useState(false);
  const [ignoreBlankLines, setIgnoreBlankLines] = useState(false);
  const [sortKeys, setSortKeys] = useState(true);
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [showImages, setShowImages] = useState(true);

  // Diff results & progressive UI layout states
  const [comparing, setComparing] = useState(false);
  const [diffResult, setDiffResult] = useState(null);
  const [isUploadExpanded, setIsUploadExpanded] = useState(true);
  const [isMaximized, setIsMaximized] = useState(false);
  const [openPopover, setOpenPopover] = useState(null); // null | 'filters' | 'export' | 'pre_options'
  const [viewMode, setViewMode] = useState('split'); // 'split' | 'doc_illustrated' | 'unified' | 'semantic' | 'visual_pdf'
  const [zoomScale, setZoomScale] = useState(1.0); // 0.85 .. 1.45
  const [splitPct, setSplitPct] = useState(50); // 28 .. 72
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeChangeIdx, setActiveChangeIdx] = useState(0);
  const [showNavSidebar, setShowNavSidebar] = useState(false);
  const [expandedFolds, setExpandedFolds] = useState({});
  const [exporting, setExporting] = useState(false);
  const [lightboxFigure, setLightboxFigure] = useState(null);

  // Sliding O(1) DOM window so 35,000+ line diffs never exhaust Chromium renderer memory!
  const DIFF_WINDOW_INITIAL = 320;
  const DIFF_WINDOW_STEP = 260;
  const DIFF_WINDOW_MAX = 900;
  const [windowStart, setWindowStart] = useState(0);
  const [windowCount, setWindowCount] = useState(DIFF_WINDOW_INITIAL);

  // Visual PDF Pixel-Diff continuous scroll state
  const [visualData, setVisualData] = useState(null);
  const [loadingVisual, setLoadingVisual] = useState(false);
  const [visualSubMode, setVisualSubMode] = useState('overlay'); // 'overlay' | 'slider' | 'side'
  const [visualOnlyChanged, setVisualOnlyChanged] = useState(false);
  const [visibleVisualCount, setVisibleVisualCount] = useState(12);
  const [activeVisualDiffCursor, setActiveVisualDiffCursor] = useState(0);
  const [curtainPos, setCurtainPos] = useState(50);

  const rowRefs = useRef({});
  const visualPageRefs = useRef({});
  const hasComparedOnce = useRef(false);
  const splitContainerRef = useRef(null);
  const toolbarRef = useRef(null);

  // Close popovers on outside click
  useEffect(() => {
    if (!openPopover) return;
    const handleDocClick = (e) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target)) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, [openPopover]);

  // Escape exits Maximized mode (when Lightbox is not open)
  useEffect(() => {
    if (!isMaximized || lightboxFigure) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setIsMaximized(false);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isMaximized, lightboxFigure]);

  // Resizable split pane drag listener
  useEffect(() => {
    if (!isDraggingSplit) return;
    const handleMove = (e) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 100) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(28, Math.min(72, Math.round(pct))));
    };
    const handleUp = () => setIsDraggingSplit(false);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDraggingSplit]);

  const canCompare = Boolean(
    (leftSide.mode === 'file' ? leftSide.path : leftSide.text.trim().length > 0) &&
    (rightSide.mode === 'file' ? rightSide.path : rightSide.text.trim().length > 0)
  );

  const loadFileIntoSide = async (sideKey, fileOrPath) => {
    const setSide = sideKey === 'left' ? setLeftSide : setRightSide;

    if (typeof fileOrPath === 'string') {
      const filename = fileOrPath.split(/[/\\]/).pop();
      setSide({
        mode: 'file',
        path: fileOrPath,
        filename,
        text: '',
        format: guessFormatFromName(filename)
      });
      setVisualData(null);
      recordWorkspaceFiles([fileOrPath], 'diff');
      return;
    }

    const nativePath = window.electronAPI?.getFilePath ? window.electronAPI.getFilePath(fileOrPath) : fileOrPath.path;
    if (nativePath) {
      const filename = fileOrPath.name || nativePath.split(/[/\\]/).pop();
      setSide({
        mode: 'file',
        path: nativePath,
        filename,
        text: '',
        format: guessFormatFromName(filename)
      });
      setVisualData(null);
      recordWorkspaceFiles([nativePath], 'diff');
      return;
    }

    try {
      const formData = new FormData();
      formData.append('file', fileOrPath);
      const res = await fetch(`${API_BASE}/api/diff/upload-side`, {
        method: 'POST',
        body: formData
      });
      if (res.ok) {
        const data = await res.json();
        setSide({
          mode: 'file',
          path: data.path,
          filename: data.filename,
          text: '',
          format: data.format || guessFormatFromName(data.filename)
        });
        setVisualData(null);
      }
    } catch (err) {
      console.error('Error uploading diff file:', err);
    }
  };

  const handleBrowseFile = async (sideKey) => {
    try {
      const paths = await pickNativeFiles({
        title: sideKey === 'left' ? t('diff.leftLabel') : t('diff.rightLabel'),
        multiSelections: false,
        filters: [
          { name: 'Documentos, Datos y Código (PDF, Word, JSON, XML, IPYNB, PY, JS, TXT...)', extensions: DIFF_EXTENSIONS },
          { name: 'Código y Notebooks (*.ipynb, *.py, *.js, *.ts, *.sql, *.yaml, *.html)', extensions: ['ipynb', 'py', 'js', 'jsx', 'ts', 'tsx', 'java', 'cpp', 'c', 'cs', 'go', 'rs', 'sql', 'yaml', 'yml', 'html', 'css', 'sh', 'ps1'] },
          { name: 'Documentos Office y PDF (*.pdf, *.docx)', extensions: ['pdf', 'docx', 'doc'] },
          { name: 'Todos los archivos (*.*)', extensions: ['*'] }
        ]
      });
      if (paths !== null) {
        if (paths.length > 0) await loadFileIntoSide(sideKey, paths[0]);
        return;
      }
    } catch (err) {
      console.error(err);
      return;
    }
    const el = document.getElementById(`diff-input-${sideKey}`);
    if (el) el.click();
  };

  const handleSwapSides = () => {
    setLeftSide(rightSide);
    setRightSide(leftSide);
    setVisualData(null);
  };

  useEffect(() => {
    if (!sessionAssignReq?.seq || !sessionAssignReq?.paths?.length) return;
    const incoming = sessionAssignReq.paths;
    const explicitSide = sessionAssignReq.targetSide;
    setIsUploadExpanded(true);
    if (explicitSide === 'left' || explicitSide === 'right') {
      loadFileIntoSide(explicitSide, incoming[0]);
    } else if (incoming.length >= 2) {
      loadFileIntoSide('left', incoming[0]);
      loadFileIntoSide('right', incoming[1]);
    } else if (incoming.length === 1) {
      const target = !leftSide.path ? 'left' : 'right';
      loadFileIntoSide(target, incoming[0]);
    }
  }, [sessionAssignReq?.seq]);

  const handleLoadSample = () => {
    const sample = SAMPLES[lang] || SAMPLES.es;
    setLeftSide({
      mode: 'paste',
      path: '',
      filename: sample.leftName,
      text: sample.leftText,
      format: guessFormatFromName(sample.leftName)
    });
    setRightSide({
      mode: 'paste',
      path: '',
      filename: sample.rightName,
      text: sample.rightText,
      format: guessFormatFromName(sample.rightName)
    });
    setFormatHint('auto');
    setVisualData(null);
    setIsUploadExpanded(true);
  };

  const buildPayload = useCallback(() => ({
    left_path: leftSide.mode === 'file' ? leftSide.path : null,
    right_path: rightSide.mode === 'file' ? rightSide.path : null,
    left_text: leftSide.mode === 'paste' ? leftSide.text : null,
    right_text: rightSide.mode === 'paste' ? rightSide.text : null,
    left_name: leftSide.filename || (leftSide.mode === 'paste' ? 'Original.txt' : 'Original'),
    right_name: rightSide.filename || (rightSide.mode === 'paste' ? 'Modificado.txt' : 'Modificado'),
    format_hint: formatHint,
    granularity,
    ignore_whitespace: ignoreWhitespace,
    ignore_case: ignoreCase,
    ignore_blank_lines: ignoreBlankLines,
    sort_keys: sortKeys,
    ignore_comments: true
  }), [leftSide, rightSide, formatHint, granularity, ignoreWhitespace, ignoreCase, ignoreBlankLines, sortKeys]);

  const applyDiffData = useCallback((data, collapseUploadOnSuccess) => {
    setDiffResult(data);
    setWindowStart(0);
    setWindowCount(DIFF_WINDOW_INITIAL);
    hasComparedOnce.current = true;
    refreshRecentFiles();
    const isHugeDoc = (data?.rows?.length || 0) > 4000;
    if (collapseUploadOnSuccess) {
      setIsUploadExpanded(false);
      if (data.has_images) {
        // On huge 280-page books (>4,000 lines), keep images toggle ready in 1 click without eagerly decoding dozens at once
        setShowImages(!isHugeDoc);
        setViewMode('doc_illustrated');
      } else if (
        viewMode === 'doc_illustrated' &&
        !['docx', 'pdf'].includes(data.left?.format) &&
        !['docx', 'pdf'].includes(data.right?.format)
      ) {
        setViewMode('split');
      }
    }
    if (viewMode === 'visual_pdf' && !data.can_visual_pdf) {
      setViewMode(data.has_images ? 'doc_illustrated' : 'split');
    }
    if (viewMode === 'semantic' && (!data.semantic_changes || data.semantic_changes.length === 0)) {
      setViewMode(data.has_images ? 'doc_illustrated' : 'split');
    }
  }, [refreshRecentFiles, viewMode]);

  const runComparison = useCallback(async (collapseUploadOnSuccess = false) => {
    if (!canCompare) return;
    setComparing(true);
    setExpandedFolds({});
    setActiveChangeIdx(0);
    setOpenPopover(null);

    const payload = buildPayload();
    const isHeavyFileDiff =
      (leftSide.mode === 'file' && ['pdf', 'docx'].includes(leftSide.format)) ||
      (rightSide.mode === 'file' && ['pdf', 'docx'].includes(rightSide.format));

    try {
      if (isHeavyFileDiff) {
        await runHeavyJob({
          startEndpoint: '/api/diff/compare-job',
          payload,
          onComplete: (data) => applyDiffData(data, collapseUploadOnSuccess),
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
                title: t('diff.compareErrorTitle'),
                message: errMsg || t('tools.toolErrorDefault')
              });
            }
          }
        });
      } else {
        const res = await fetch(`${API_BASE}/api/diff/compare`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const data = await res.json();
          applyDiffData(data, collapseUploadOnSuccess);
        } else {
          const err = await res.json().catch(() => ({}));
          if (onShowModal) {
            onShowModal({
              title: t('diff.compareErrorTitle'),
              message: err.detail || t('tools.toolErrorDefault')
            });
          }
        }
      }
    } catch (err) {
      console.error('Diff compare failed:', err);
      if (onShowModal) {
        onShowModal({
          title: t('diff.compareErrorTitle'),
          message: t('app.errors.backendMsg')
        });
      }
    } finally {
      setComparing(false);
    }
  }, [canCompare, buildPayload, leftSide.mode, leftSide.format, rightSide.mode, rightSide.format, runHeavyJob, applyDiffData, onShowModal, t]);

  // Auto re-compare when user toggles ignore/granularity rules after a diff is already visible
  useEffect(() => {
    if (hasComparedOnce.current && canCompare) {
      runComparison(false);
    }
  }, [formatHint, granularity, ignoreWhitespace, ignoreCase, ignoreBlankLines, sortKeys]);

  const loadVisualPdfDiff = async () => {
    if (!diffResult?.can_visual_pdf || !leftSide.path || !rightSide.path) return;
    setViewMode('visual_pdf');
    if (visualData) return;
    setLoadingVisual(true);
    try {
      await runHeavyJob({
        startEndpoint: '/api/diff/visual-pdf-job',
        payload: { left_path: leftSide.path, right_path: rightSide.path, dpi: 120 },
        onComplete: (data) => {
          setVisualData(data);
          setVisualOnlyChanged(false);
          setVisibleVisualCount(12);
          setActiveVisualDiffCursor(0);
        },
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
              title: t('diff.compareErrorTitle'),
              message: errMsg || t('tools.toolErrorDefault')
            });
          }
        }
      });
    } finally {
      setLoadingVisual(false);
    }
  };

  const handleExportReport = async (exportFmt) => {
    if (!diffResult) return;
    setOpenPopover(null);
    setExporting(true);
    try {
      const defaultName =
        exportFmt === 'pdf'
          ? 'Diff_Redline_Report.pdf'
          : exportFmt === 'html'
            ? 'Diff_Report_Interactive.html'
            : exportFmt === 'md'
              ? 'Diff_Report.md'
              : 'Diff_Changes.patch';

      if (window.electronAPI?.saveFileDialog) {
        const chosenPath = await window.electronAPI.saveFileDialog(defaultName);
        if (!chosenPath) {
          setExporting(false);
          return;
        }
        const res = await fetch(`${API_BASE}/api/diff/export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...buildPayload(),
            export_format: exportFmt,
            only_changes: onlyChanges,
            target_path: chosenPath
          })
        });
        if (res.ok) {
          if (onShowModal) {
            onShowModal({
              title: t('diff.exportSuccessTitle'),
              message: t('diff.exportSuccessMsg', { path: chosenPath }),
              savedPath: chosenPath
            });
          }
        } else {
          const err = await res.json().catch(() => ({}));
          if (onShowModal) {
            onShowModal({ title: t('diff.exportErrorTitle'), message: err.detail || t('tools.toolErrorDefault') });
          }
        }
        return;
      }

      const res = await fetch(`${API_BASE}/api/diff/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...buildPayload(),
          export_format: exportFmt,
          only_changes: onlyChanges
        })
      });
      if (res.ok) {
        const data = await res.json();
        const dlRes = await fetch(`${API_BASE}${data.url}`);
        const blob = await dlRes.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.filename || defaultName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      }
    } catch (err) {
      console.error('Export diff failed:', err);
      if (onShowModal) {
        onShowModal({ title: t('diff.exportErrorTitle'), message: t('tools.toolErrorDefault') });
      }
    } finally {
      setExporting(false);
    }
  };

  // Filtered & folded rows
  const displayItems = useMemo(() => {
    if (!diffResult?.rows) return [];
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return diffResult.rows
        .filter((r) => {
          if (onlyChanges && r.type === 'equal' && !(showImages && rowHasChangedImages(r))) return false;
          return (r.left_text || '').toLowerCase().includes(q) || (r.right_text || '').toLowerCase().includes(q);
        })
        .map((r) => ({ kind: 'row', row: r }));
    }
    return buildFoldedRows(diffResult.rows, onlyChanges, expandedFolds, showImages);
  }, [diffResult, onlyChanges, expandedFolds, searchQuery, showImages]);

  // Reset virtual window to top when filters or search change
  useEffect(() => {
    setWindowStart(0);
    setWindowCount(DIFF_WINDOW_INITIAL);
  }, [onlyChanges, searchQuery]);

  // Sliding O(1) slice of displayItems so DOM never holds > 900 rows even on 35,000-row books!
  const windowedItems = useMemo(() => {
    return displayItems.slice(windowStart, windowStart + windowCount);
  }, [displayItems, windowStart, windowCount]);

  const handleDiffTableScroll = useCallback((e) => {
    const el = e.currentTarget;
    if (windowStart + windowCount < displayItems.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
      setWindowCount((prevCount) => {
        const nextTotal = Math.min(displayItems.length - windowStart, prevCount + DIFF_WINDOW_STEP);
        if (nextTotal > DIFF_WINDOW_MAX) {
          const shift = DIFF_WINDOW_STEP;
          setWindowStart((ws) => Math.min(Math.max(0, displayItems.length - DIFF_WINDOW_INITIAL), ws + shift));
          return DIFF_WINDOW_MAX - shift + DIFF_WINDOW_STEP;
        }
        return nextTotal;
      });
    }
  }, [windowStart, windowCount, displayItems.length]);

  const shiftWindowUp = () => {
    setWindowStart((ws) => Math.max(0, ws - DIFF_WINDOW_STEP));
    setWindowCount(DIFF_WINDOW_INITIAL + DIFF_WINDOW_STEP);
  };

  const shiftWindowDown = () => {
    setWindowCount((prevCount) => Math.min(displayItems.length - windowStart, prevCount + DIFF_WINDOW_STEP));
  };

  const changeGroups = diffResult?.change_groups || [];

  const jumpToChange = (groupIndex) => {
    if (!changeGroups.length) return;
    const bounded = ((groupIndex % changeGroups.length) + changeGroups.length) % changeGroups.length;
    setActiveChangeIdx(bounded);
    const targetRowId = changeGroups[bounded].row_index;

    // Ensure targetRowId is inside our active virtual DOM window before scrolling!
    const idxInDisplay = displayItems.findIndex((it) => it.kind === 'row' && it.row.row_id === targetRowId);
    if (idxInDisplay !== -1 && (idxInDisplay < windowStart || idxInDisplay >= windowStart + windowCount)) {
      const newStart = Math.max(0, idxInDisplay - 80);
      setWindowStart(newStart);
      setWindowCount(DIFF_WINDOW_INITIAL);
      setTimeout(() => {
        const el = rowRefs.current[targetRowId];
        if (el && el.scrollIntoView) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 30);
      return;
    }

    const el = rowRefs.current[targetRowId];
    if (el && el.scrollIntoView) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const activeFilterCount = useMemo(() => {
    let c = 0;
    if (onlyChanges) c++;
    if (ignoreWhitespace) c++;
    if (ignoreCase) c++;
    if (ignoreBlankLines) c++;
    if (!sortKeys) c++;
    if (granularity === 'char') c++;
    return c;
  }, [onlyChanges, ignoreWhitespace, ignoreCase, ignoreBlankLines, sortKeys, granularity]);

  const isDocLike = Boolean(
    diffResult &&
    (diffResult.has_images ||
      ['docx', 'pdf'].includes(diffResult.left?.format) ||
      ['docx', 'pdf'].includes(diffResult.right?.format))
  );
  const totalImagesCount = (diffResult?.stats?.images_left || 0) + (diffResult?.stats?.images_right || 0);
  const codeFontPx = Math.round(13.5 * zoomScale * 10) / 10;
  const docFontPx = Math.round(15 * zoomScale * 10) / 10;
  const maxImgHeight = Math.round(250 * zoomScale);

  const renderFormatIcon = (fmt) => {
    const color = FORMAT_COLORS[fmt] || '#4b5563';
    if (fmt === 'json' || fmt === 'ipynb') return <FileJson size={18} color={color} />;
    if (fmt === 'xml' || (DIFF_EXTENSIONS.includes(fmt) && !['pdf', 'docx', 'txt'].includes(fmt))) {
      return <FileCode2 size={18} color={color} />;
    }
    return <FileText size={18} color={color} />;
  };

  const renderSideCard = (sideKey, sideState, setSideState) => {
    const isLeft = sideKey === 'left';
    const hasContent = sideState.mode === 'file' ? Boolean(sideState.path) : sideState.text.trim().length > 0;
    const isDragging = dragOverSide === sideKey;
    const badgeColor = FORMAT_COLORS[sideState.format] || '#57534e';

    return (
      <div
        className={`diff-drop-card ${hasContent ? 'has-file' : ''} ${isDragging ? 'drag-over' : ''}`}
        onDragOver={(e) => {
          if (hasDroppedFilesOrSession(e.dataTransfer)) {
            e.preventDefault();
            e.stopPropagation();
            if (dragOverSide !== sideKey) setDragOverSide(sideKey);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          setDragOverSide(null);
        }}
        onDrop={async (e) => {
          const sessionPaths = extractSessionDroppedPaths(e.dataTransfer);
          if (sessionPaths.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setDragOverSide(null);
            if (sessionPaths.length >= 2) {
              await loadFileIntoSide('left', sessionPaths[0]);
              await loadFileIntoSide('right', sessionPaths[1]);
            } else {
              await loadFileIntoSide(sideKey, sessionPaths[0]);
            }
            return;
          }
          if (e.dataTransfer?.files?.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setDragOverSide(null);
            if (e.dataTransfer.files.length >= 2) {
              await loadFileIntoSide('left', e.dataTransfer.files[0]);
              await loadFileIntoSide('right', e.dataTransfer.files[1]);
            } else {
              await loadFileIntoSide(sideKey, e.dataTransfer.files[0]);
            }
          }
        }}
      >
        <input
          id={`diff-input-${sideKey}`}
          type="file"
          accept={DIFF_EXTENSIONS.map((ext) => `.${ext}`).join(',')}
          style={{ display: 'none' }}
          onChange={async (e) => {
            if (e.target.files && e.target.files[0]) {
              await loadFileIntoSide(sideKey, e.target.files[0]);
              e.target.value = '';
            }
          }}
        />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span
              className="stamp-badge"
              style={{
                background: isLeft ? 'var(--accent-red)' : 'var(--accent-green)',
                color: '#ffffff',
                fontSize: '0.78rem',
                padding: '2px 9px'
              }}
            >
              {isLeft ? t('diff.leftLabel') : t('diff.rightLabel')}
            </span>
            {hasContent && (
              <span
                style={{
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  padding: '2px 7px',
                  borderRadius: '6px',
                  background: badgeColor,
                  color: '#ffffff',
                  fontFamily: 'Kalam, cursive'
                }}
              >
                {sideState.format}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              onClick={() => {
                const nextMode = sideState.mode === 'file' ? 'paste' : 'file';
                setSideState((prev) => ({
                  ...prev,
                  mode: nextMode,
                  filename: nextMode === 'paste' && !prev.filename ? (isLeft ? 'Original.txt' : 'Modificado.txt') : prev.filename
                }));
              }}
              className="btn btn-secondary"
              style={{ padding: '4px 10px', fontSize: '0.88rem' }}
            >
              {sideState.mode === 'file' ? (
                <>
                  <ClipboardPaste size={14} /> {t('diff.pasteMode')}
                </>
              ) : (
                <>
                  <FolderOpen size={14} /> {t('diff.fileMode')}
                </>
              )}
            </button>

            {hasContent && (
              <button
                type="button"
                onClick={() => {
                  setSideState({ mode: sideState.mode, path: '', filename: '', text: '', format: 'txt' });
                  setVisualData(null);
                }}
                className="btn btn-danger"
                style={{ padding: '4px 8px', fontSize: '0.85rem' }}
                title={t('diff.clearSide')}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>

        {sideState.mode === 'file' ? (
          sideState.path ? (
            <div
              onClick={() => handleBrowseFile(sideKey)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                padding: '10px 12px',
                background: '#fdfbf7',
                border: '2px solid var(--border-lead)',
                borderRadius: '8px',
                cursor: 'pointer'
              }}
            >
              <div style={{ width: '38px', height: '38px', borderRadius: '8px', background: '#ffffff', border: '2px solid var(--border-lead)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                {renderFormatIcon(sideState.format)}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontFamily: 'Kalam, cursive', fontSize: '1.1rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sideState.filename}
                </div>
                <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sideState.path}
                </div>
              </div>
            </div>
          ) : (
            <div
              onClick={() => handleBrowseFile(sideKey)}
              style={{
                padding: '18px 14px',
                textAlign: 'center',
                cursor: 'pointer',
                borderRadius: '8px',
                background: '#faf8f4',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <FolderOpen size={26} color={isLeft ? 'var(--accent-red)' : 'var(--accent-blue)'} />
              <div style={{ fontFamily: 'Kalam, cursive', fontSize: '1.08rem', fontWeight: 700 }}>
                {t('diff.dropOrClick')}
              </div>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                {t('diff.supportedFormats')}
              </div>
            </div>
          )
        ) : (
          <textarea
            className="diff-textarea"
            value={sideState.text}
            placeholder={isLeft ? t('diff.pastePlaceholderLeft') : t('diff.pastePlaceholderRight')}
            onChange={(e) => {
              const val = e.target.value;
              const trimmed = val.trimStart();
              const autoFmt = trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : trimmed.startsWith('<') ? 'xml' : 'txt';
              setSideState((prev) => ({
                ...prev,
                text: val,
                format: autoFmt,
                filename: prev.filename || (isLeft ? `Original.${autoFmt}` : `Modificado.${autoFmt}`)
              }));
            }}
          />
        )}
      </div>
    );
  };

  const renderFiltersPopoverContent = () => (
    <div className="diff-popover-panel" style={{ minWidth: '295px' }}>
      {(diffResult?.has_images || isDocLike) && (
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '1rem', fontWeight: 700, color: 'var(--accent-blue)' }}>
          <input type="checkbox" checked={showImages} onChange={(e) => setShowImages(e.target.checked)} />
          <span>{t('diff.optShowImages')}</span>
        </label>
      )}
      {diffResult && (
        <>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.98rem', fontWeight: 600 }}>
            <input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} />
            <span>{t('diff.optOnlyChanges')}</span>
          </label>
          {changeGroups.length > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.98rem', fontWeight: 600 }}>
              <input type="checkbox" checked={showNavSidebar} onChange={(e) => setShowNavSidebar(e.target.checked)} />
              <span>{t('diff.optShowNav')}</span>
            </label>
          )}
          <hr style={{ border: 'none', borderTop: '1.5px dashed #d5cfc3', margin: '4px 0' }} />
        </>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontWeight: 700, fontSize: '0.94rem' }}>{t('diff.granularityLabel')}</span>
        <div style={{ display: 'inline-flex', gap: '4px' }}>
          <button
            type="button"
            onClick={() => setGranularity('word')}
            className={`diff-chip ${granularity === 'word' ? 'active' : ''}`}
            style={{ padding: '2px 9px', fontSize: '0.86rem' }}
          >
            {t('diff.granWord')}
          </button>
          <button
            type="button"
            onClick={() => setGranularity('char')}
            className={`diff-chip ${granularity === 'char' ? 'active' : ''}`}
            style={{ padding: '2px 9px', fontSize: '0.86rem' }}
          >
            {t('diff.granChar')}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontWeight: 700, fontSize: '0.94rem' }}>{t('diff.formatLabel')}</span>
        <div style={{ width: '165px' }}>
          <SketchSelect
            value={formatHint}
            onChange={(val) => setFormatHint(val)}
            minWidth="150px"
            options={[
              { value: 'auto', label: t('diff.formatAuto') },
              { value: 'docx', label: 'Word (.docx)' },
              { value: 'pdf', label: 'PDF (.pdf)' },
              { value: 'ipynb', label: 'Notebook (.ipynb)' },
              { value: 'code', label: t('diff.formatCode') },
              { value: 'json', label: 'JSON (.json)' },
              { value: 'xml', label: 'XML (.xml)' },
              { value: 'txt', label: 'Texto (.txt)' }
            ]}
          />
        </div>
      </div>

      <hr style={{ border: 'none', borderTop: '1.5px dashed #d5cfc3', margin: '4px 0' }} />

      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.96rem' }}>
        <input type="checkbox" checked={ignoreWhitespace} onChange={(e) => setIgnoreWhitespace(e.target.checked)} />
        <span>{t('diff.optWhitespace')}</span>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.96rem' }}>
        <input type="checkbox" checked={ignoreCase} onChange={(e) => setIgnoreCase(e.target.checked)} />
        <span>{t('diff.optCase')}</span>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.96rem' }}>
        <input type="checkbox" checked={ignoreBlankLines} onChange={(e) => setIgnoreBlankLines(e.target.checked)} />
        <span>{t('diff.optBlank')}</span>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.96rem' }}>
        <input type="checkbox" checked={sortKeys} onChange={(e) => setSortKeys(e.target.checked)} />
        <span>{t('diff.optSortKeys')}</span>
      </label>
    </div>
  );

  const visualChangedPages = useMemo(() => {
    if (!visualData?.pages?.length) return [];
    return visualData.pages.filter((p) => p.status !== 'identical' || p.changed_regions > 0);
  }, [visualData]);

  const filteredVisualPages = useMemo(() => {
    if (!visualData?.pages?.length) return [];
    return visualOnlyChanged ? visualChangedPages : visualData.pages;
  }, [visualData, visualOnlyChanged, visualChangedPages]);

  const jumpToNextVisualChange = () => {
    if (visualChangedPages.length === 0) return;
    const nextIdx = activeVisualDiffCursor % visualChangedPages.length;
    const targetPageNum = visualChangedPages[nextIdx].page_num;
    setActiveVisualDiffCursor((nextIdx + 1) % visualChangedPages.length);

    // Ensure progressive scroll window includes targetPageNum before scrolling
    const posInFeed = filteredVisualPages.findIndex((p) => p.page_num === targetPageNum);
    if (posInFeed >= visibleVisualCount) {
      setVisibleVisualCount(posInFeed + 6);
    }
    requestAnimationFrame(() => {
      const el = visualPageRefs.current[targetPageNum];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const formatDocLineStyle = (txt) => {
    if (!txt) return undefined;
    if (txt.startsWith('=== ') && txt.endsWith(' ===')) {
      return { fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.08em', color: 'var(--accent-blue)', paddingTop: '6px' };
    }
    if (txt.startsWith('[Heading')) {
      return { fontWeight: 700, fontSize: '1.06em', color: 'var(--text-primary)', paddingTop: '4px' };
    }
    if (txt.startsWith('--- Tabla #')) {
      return { fontWeight: 700, color: '#7c3aed' };
    }
    return undefined;
  };

  return (
    <div
      className={isMaximized ? 'diff-studio-maximized' : ''}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden',
        padding: diffResult ? '14px 24px' : '22px 32px',
        background: 'var(--bg-paper)',
        gap: '10px',
        boxSizing: 'border-box'
      }}
    >
      {/* Figure Zoom Lightbox */}
      <DiffFigureLightbox figure={lightboxFigure} onClose={() => setLightboxFigure(null)} t={t} />

      {/* STATE 1 HEADER (Only when no diff is loaded yet) */}
      {!diffResult && (
        <div ref={toolbarRef} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', flexShrink: 0 }}>
          <div>
            <h2 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.9rem', margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
              <GitCompareArrows size={28} color="var(--accent-red)" />
              {t('diff.title')}
            </h2>
            <p style={{ margin: '2px 0 0 0', fontSize: '1.1rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive' }}>
              {t('diff.subtitle')}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button type="button" onClick={handleLoadSample} className="btn btn-amber" style={{ padding: '7px 15px', fontSize: '1rem' }}>
              <Sparkles size={16} />
              {t('diff.loadSampleBtn')}
            </button>

            <div className="diff-popover-wrap">
              <button
                type="button"
                onClick={() => setOpenPopover((p) => (p === 'pre_options' ? null : 'pre_options'))}
                className="btn btn-secondary"
                style={{ padding: '7px 14px', fontSize: '1rem' }}
              >
                <SlidersHorizontal size={16} />
                <span>{t('diff.optionsBtn')}</span>
                {activeFilterCount > 0 && (
                  <span style={{ background: 'var(--accent-blue)', color: '#fff', borderRadius: '999px', padding: '0 6px', fontSize: '0.78rem', fontWeight: 700 }}>
                    {activeFilterCount}
                  </span>
                )}
                <ChevronDown size={14} />
              </button>
              {openPopover === 'pre_options' && renderFiltersPopoverContent()}
            </div>
          </div>
        </div>
      )}

      {/* STATE 2 COMPACT DOCUMENT SUMMARY BAR (42px collapsed header once diffResult exists!) */}
      {diffResult && !isMaximized && (
        <div
          className="paper-card"
          style={{
            padding: '7px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            flexShrink: 0,
            background: '#ffffff'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.02rem' }}>
              {renderFormatIcon(diffResult.left.format)}
              <span style={{ maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {diffResult.left.filename}
              </span>
            </span>

            <button
              type="button"
              onClick={handleSwapSides}
              className="btn btn-secondary"
              style={{ padding: '2px 7px', fontSize: '0.82rem' }}
              title={t('diff.swapBtn')}
            >
              <ArrowLeftRight size={13} />
            </button>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.02rem' }}>
              {renderFormatIcon(diffResult.right.format)}
              <span style={{ maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {diffResult.right.filename}
              </span>
            </span>

            <button
              type="button"
              onClick={() => setIsUploadExpanded((v) => !v)}
              className={`diff-chip ${isUploadExpanded ? 'active' : ''}`}
              style={{ padding: '2px 10px', fontSize: '0.88rem' }}
            >
              <FolderOpen size={13} />
              <span>{t('diff.filesToggleBtn')}</span>
              {isUploadExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {diffResult.cross_format && (
              <span className="stamp-badge" style={{ background: '#f3e8ff', color: '#6b21a8', fontSize: '0.72rem', padding: '1px 7px' }}>
                {diffResult.left.format.toUpperCase()} ↔ {diffResult.right.format.toUpperCase()}
              </span>
            )}
          </div>

          {/* Compact Stats + Images Quick Toggle + Maximize */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '3px 10px',
                borderRadius: '8px',
                border: '1.8px solid var(--border-lead)',
                background: '#fdfbf7',
                fontFamily: 'Patrick Hand, cursive',
                fontSize: '0.95rem',
                fontWeight: 700
              }}
            >
              <span style={{ color: 'var(--text-primary)' }}>{diffResult.stats.similarity_pct}%</span>
              <span style={{ color: '#166534' }}>+{diffResult.stats.added}</span>
              <span style={{ color: '#991b1b' }}>-{diffResult.stats.deleted}</span>
              <span style={{ color: '#92400e' }}>~{diffResult.stats.modified}</span>
              {diffResult.stats.moved > 0 && <span style={{ color: '#1e40af' }}>⇄{diffResult.stats.moved}</span>}
            </div>

            {diffResult.has_images && (
              <button
                type="button"
                onClick={() => setShowImages((v) => !v)}
                className={`diff-chip ${showImages ? 'active' : ''}`}
                style={{ padding: '3px 10px', fontSize: '0.88rem' }}
                title={t('diff.optShowImages')}
              >
                <ImageIcon size={14} />
                <span>{t('diff.imagesPill', { count: totalImagesCount })}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsMaximized(true)}
              className="btn btn-secondary"
              style={{ padding: '4px 10px', fontSize: '0.88rem', background: '#ffffff' }}
              title={t('diff.maximizeBtn')}
            >
              <Maximize2 size={14} />
              <span>{t('diff.maximizeBtn')}</span>
            </button>
          </div>
        </div>
      )}

      {/* COLLAPSIBLE A & B UPLOAD CARDS */}
      {(!diffResult || (isUploadExpanded && !isMaximized)) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', gap: '12px', alignItems: 'stretch' }}>
            {renderSideCard('left', leftSide, setLeftSide)}

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={handleSwapSides}
                className="btn btn-secondary"
                style={{ padding: '9px 11px' }}
                title={t('diff.swapBtn')}
              >
                <ArrowLeftRight size={18} />
              </button>
              {diffResult && (
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="btn btn-amber"
                  style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                  title={t('diff.loadSampleBtn')}
                >
                  <Sparkles size={14} />
                </button>
              )}
            </div>

            {renderSideCard('right', rightSide, setRightSide)}
          </div>

          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={() => runComparison(true)}
              disabled={!canCompare || comparing || isHeavyBusy}
              className="btn btn-primary"
              style={{
                padding: '9px 28px',
                fontSize: '1.15rem',
                fontFamily: 'Kalam, cursive',
                fontWeight: 700,
                background: 'var(--accent-red)',
                color: '#ffffff'
              }}
            >
              {comparing ? (
                <>
                  <RefreshCcw size={18} className="animate-spin" />
                  {t('diff.comparingBtn')}
                </>
              ) : (
                <>
                  <GitCompareArrows size={19} />
                  {t('diff.compareBtn')}
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {diffJob && diffJob.kind === 'diff_compare' && (
        <ProgressBarCard job={diffJob} onCancel={cancelActiveJob} />
      )}

      {/* MAIN DIFF WORKSPACE (Fills all remaining viewport height!) */}
      {diffResult ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {/* SINGLE-ROW CONSOLIDATED TOOLBAR (6 clean controls) */}
          <div
            ref={toolbarRef}
            className="paper-card"
            style={{
              padding: '7px 12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              flexShrink: 0,
              background: '#fdfbf7',
              zIndex: 30
            }}
          >
            {/* 1. Segmented View Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setViewMode('split')}
                className={`diff-chip ${viewMode === 'split' ? 'active' : ''}`}
                style={{ padding: '4px 10px', fontSize: '0.9rem' }}
              >
                <Columns2 size={14} /> {t('diff.viewSplit')}
              </button>

              {isDocLike && (
                <button
                  type="button"
                  onClick={() => {
                    setShowImages(true);
                    setViewMode('doc_illustrated');
                  }}
                  className={`diff-chip ${viewMode === 'doc_illustrated' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: '0.9rem' }}
                >
                  <ImageIcon size={14} /> {t('diff.viewDocImages')}
                </button>
              )}

              <button
                type="button"
                onClick={() => setViewMode('unified')}
                className={`diff-chip ${viewMode === 'unified' ? 'active' : ''}`}
                style={{ padding: '4px 10px', fontSize: '0.9rem' }}
              >
                <AlignLeft size={14} /> {t('diff.viewUnified')}
              </button>

              {diffResult.semantic_changes && diffResult.semantic_changes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewMode('semantic')}
                  className={`diff-chip ${viewMode === 'semantic' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: '0.9rem' }}
                >
                  <Table2 size={14} /> {t('diff.viewSemantic', { count: diffResult.semantic_changes.length })}
                </button>
              )}

              {diffResult.can_visual_pdf && (
                <button
                  type="button"
                  onClick={loadVisualPdfDiff}
                  className={`diff-chip ${viewMode === 'visual_pdf' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: '0.9rem' }}
                >
                  <Eye size={14} /> {t('diff.viewVisualPdf')}
                </button>
              )}
            </div>

            {/* 2–6. Search + Change Stepper + Zoom + Filters Popover + Export Popover (+ Restore when maximized) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {(viewMode === 'split' || viewMode === 'doc_illustrated' || viewMode === 'unified') && (
                <>
                  {/* 2. Compact Search */}
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Search size={14} style={{ position: 'absolute', left: '9px', color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('diff.searchPlaceholder')}
                      style={{
                        padding: '4px 10px 4px 28px',
                        borderRadius: '8px',
                        border: '2px solid var(--border-lead)',
                        fontFamily: 'Patrick Hand, cursive',
                        fontSize: '0.92rem',
                        width: '155px',
                        background: '#ffffff'
                      }}
                    />
                  </div>

                  {/* 3. Prev / Counter / Next Stepper */}
                  {changeGroups.length > 0 && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#ffffff', border: '2px solid var(--border-lead)', borderRadius: '8px', padding: '1px 4px' }}>
                      <button
                        type="button"
                        onClick={() => jumpToChange(activeChangeIdx - 1)}
                        style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '2px 4px', display: 'grid', placeItems: 'center' }}
                        title={t('diff.prevChange')}
                      >
                        <ChevronUp size={15} />
                      </button>
                      <span style={{ fontFamily: 'Kalam, cursive', fontSize: '0.86rem', fontWeight: 700, padding: '0 4px' }}>
                        {activeChangeIdx + 1}/{changeGroups.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => jumpToChange(activeChangeIdx + 1)}
                        style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '2px 4px', display: 'grid', placeItems: 'center' }}
                        title={t('diff.nextChange')}
                      >
                        <ChevronDown size={15} />
                      </button>
                    </div>
                  )}

                  {/* 4. Text & Figure Zoom (A- / A+) */}
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', background: '#ffffff', border: '2px solid var(--border-lead)', borderRadius: '8px', padding: '1px 5px' }}>
                    <button
                      type="button"
                      onClick={() => setZoomScale((z) => Math.max(0.85, Number((z - 0.1).toFixed(2))))}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.84rem', padding: '1px 5px' }}
                      title={t('diff.zoomOutTooltip')}
                    >
                      A-
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoomScale(1.0)}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'Patrick Hand, cursive', fontSize: '0.82rem', color: 'var(--text-secondary)', padding: '1px 3px' }}
                    >
                      {Math.round(zoomScale * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoomScale((z) => Math.min(1.45, Number((z + 0.1).toFixed(2))))}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.92rem', padding: '1px 5px' }}
                      title={t('diff.zoomInTooltip')}
                    >
                      A+
                    </button>
                  </div>
                </>
              )}

              {/* 5. Consolidated Filters Popover */}
              <div className="diff-popover-wrap">
                <button
                  type="button"
                  onClick={() => setOpenPopover((p) => (p === 'filters' ? null : 'filters'))}
                  className={`diff-chip ${openPopover === 'filters' || activeFilterCount > 0 ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: '0.9rem' }}
                >
                  <SlidersHorizontal size={14} />
                  <span>{t('diff.filtersBtn')}</span>
                  {activeFilterCount > 0 && (
                    <span style={{ background: '#fff9c4', color: '#1a1a1a', borderRadius: '999px', padding: '0 6px', fontSize: '0.75rem', fontWeight: 700 }}>
                      {activeFilterCount}
                    </span>
                  )}
                  <ChevronDown size={13} />
                </button>
                {openPopover === 'filters' && renderFiltersPopoverContent()}
              </div>

              {/* 6. Consolidated Export Dropdown */}
              <div className="diff-popover-wrap">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => setOpenPopover((p) => (p === 'export' ? null : 'export'))}
                  className="diff-chip"
                  style={{ padding: '4px 10px', fontSize: '0.9rem', background: 'var(--bg-postit)' }}
                >
                  <Download size={14} />
                  <span>{t('diff.exportMenuBtn')}</span>
                  <ChevronDown size={13} />
                </button>
                {openPopover === 'export' && (
                  <div className="diff-popover-panel" style={{ minWidth: '235px' }}>
                    <button type="button" onClick={() => handleExportReport('pdf')} className="diff-menu-item">
                      <FileText size={16} color="var(--accent-red)" />
                      <span>{t('diff.exportPdf')} (.pdf)</span>
                    </button>
                    <button type="button" onClick={() => handleExportReport('html')} className="diff-menu-item">
                      <FileCode2 size={16} color="var(--accent-blue)" />
                      <span>{t('diff.exportHtml')} (.html)</span>
                    </button>
                    <button type="button" onClick={() => handleExportReport('md')} className="diff-menu-item">
                      <AlignLeft size={16} color="#0f766e" />
                      <span>{t('diff.exportMd')} (.md)</span>
                    </button>
                    <button type="button" onClick={() => handleExportReport('patch')} className="diff-menu-item">
                      <GitCompareArrows size={16} color="#7c3aed" />
                      <span>{t('diff.exportPatch')}</span>
                    </button>
                  </div>
                )}
              </div>

              {isMaximized && (
                <button
                  type="button"
                  onClick={() => setIsMaximized(false)}
                  className="btn btn-amber"
                  style={{ padding: '4px 10px', fontSize: '0.88rem' }}
                  title="Esc"
                >
                  <Minimize2 size={14} />
                  <span>{t('diff.restoreBtn')}</span>
                </button>
              )}
            </div>
          </div>

          {/* Warnings or Identical compact strip */}
          {diffResult.warnings && diffResult.warnings.length > 0 && (
            <div style={{ background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: '8px', padding: '6px 12px', display: 'flex', alignItems: 'center', gap: '8px', color: '#92400e', fontSize: '0.92rem', flexShrink: 0 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{diffResult.warnings[0]}</span>
            </div>
          )}

          {diffResult.stats.identical && (
            <div style={{ background: '#dcfce7', border: '1.5px solid #16a34a', borderRadius: '8px', padding: '6px 12px', display: 'flex', alignItems: 'center', gap: '8px', color: '#166534', fontWeight: 700, fontSize: '0.95rem', flexShrink: 0 }}>
              <CheckCircle2 size={17} />
              <span>{t('diff.identicalBanner')}</span>
            </div>
          )}

          {/* VIEW 1 & 1B: SPLIT SIDE-BY-SIDE & DOCUMENT + IMAGES (Flexible full-height viewport + Resizable Splitter!) */}
          {(viewMode === 'split' || viewMode === 'doc_illustrated' || viewMode === 'unified') && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: '10px', alignItems: 'stretch' }}>
              {showNavSidebar && changeGroups.length > 0 && (
                <aside
                  className="paper-card"
                  style={{
                    width: '225px',
                    flexShrink: 0,
                    padding: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    overflowY: 'auto'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.98rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <ListTree size={15} />
                      {t('diff.navTitle', { count: changeGroups.length })}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNavSidebar(false)}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '2px' }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  {changeGroups.map((cg, idx) => {
                    const color = cg.type === 'insert' ? '#166534' : cg.type === 'delete' ? '#991b1b' : '#92400e';
                    const prefix = cg.type === 'insert' ? '+' : cg.type === 'delete' ? '−' : '~';
                    return (
                      <button
                        key={cg.id}
                        type="button"
                        onClick={() => jumpToChange(idx)}
                        className={`diff-nav-item ${activeChangeIdx === idx ? 'active' : ''}`}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', fontWeight: 700, color }}>
                          <span>{prefix} #{cg.id}</span>
                          <span>L{cg.right_line || cg.left_line || 1}</span>
                        </div>
                        <div style={{ fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>
                          {cg.summary}
                        </div>
                      </button>
                    );
                  })}
                </aside>
              )}

              <div
                ref={splitContainerRef}
                onScroll={handleDiffTableScroll}
                className="paper-table-frame"
                style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto', padding: 0 }}
              >
                {!isActiveTab ? null : viewMode === 'split' || viewMode === 'doc_illustrated' ? (
                  <table
                    className={viewMode === 'doc_illustrated' ? 'diff-doc-table' : 'diff-view-table'}
                    style={{ fontSize: `${viewMode === 'doc_illustrated' ? docFontPx : codeFontPx}px` }}
                  >
                    <colgroup>
                      <col style={{ width: '44px' }} />
                      <col style={{ width: '20px' }} />
                      <col style={{ width: `calc(${splitPct}% - 68px)` }} />
                      <col style={{ width: '8px' }} />
                      <col style={{ width: '44px' }} />
                      <col style={{ width: '20px' }} />
                      <col style={{ width: `calc(${100 - splitPct}% - 68px)` }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'right' }}>#</th>
                        <th />
                        <th>A: {diffResult.left.filename}</th>
                        <th
                          className={`diff-splitter-col ${isDraggingSplit ? 'dragging' : ''}`}
                          onMouseDown={() => setIsDraggingSplit(true)}
                          onDoubleClick={() => setSplitPct(50)}
                          title={t('diff.splitterHint')}
                        />
                        <th style={{ textAlign: 'right' }}>#</th>
                        <th />
                        <th>B: {diffResult.right.filename}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {windowStart > 0 && (
                        <tr className="diff-fold-row" onClick={shiftWindowUp}>
                          <td colSpan={7}>
                            {t('workspace.prevRowsBanner', { start: windowStart + 1, total: displayItems.length })}
                          </td>
                        </tr>
                      )}
                      {windowedItems.map((item) => {
                        if (item.kind === 'fold') {
                          return (
                            <tr
                              key={item.foldId}
                              className="diff-fold-row"
                              onClick={() => setExpandedFolds((prev) => ({ ...prev, [item.foldId]: true }))}
                            >
                              <td colSpan={7}>{t('diff.expandContext', { count: item.count })}</td>
                            </tr>
                          );
                        }
                        const r = item.row;
                        const isFocused = changeGroups[activeChangeIdx]?.row_index === r.row_id;
                        const leftMarker = r.type === 'delete' ? '−' : r.type === 'replace' ? '~' : r.type === 'moved_from' ? '⇄' : '';
                        const rightMarker = r.type === 'insert' ? '+' : r.type === 'replace' ? '~' : r.type === 'moved_to' ? '⇄' : '';
                        const lStyle = viewMode === 'doc_illustrated' ? formatDocLineStyle(r.left_text) : undefined;
                        const rStyle = viewMode === 'doc_illustrated' ? formatDocLineStyle(r.right_text) : undefined;

                        return (
                          <tr
                            key={r.row_id}
                            ref={(el) => {
                              if (el) rowRefs.current[r.row_id] = el;
                            }}
                            className={`diff-row-${r.type} ${isFocused ? 'diff-row-focused' : ''}`}
                          >
                            <td className="diff-ln">{r.left_line ?? ''}</td>
                            <td className="diff-gutter" style={{ color: '#b91c1c' }}>{leftMarker}</td>
                            <td className="diff-cell-left" style={lStyle}>
                              {renderInlineSpans(r.left_spans, r.left_text)}
                              {r.type === 'moved_from' && r.moved_target_line && (
                                <span style={{ marginLeft: '8px', fontSize: '0.73rem', background: '#dbeafe', color: '#1e40af', padding: '1px 6px', borderRadius: '4px', fontWeight: 700 }}>
                                  {t('diff.movedFromBadge', { line: r.moved_target_line })}
                                </span>
                              )}
                              {showImages && r.left_images && (
                                <InlineFigureStrip
                                  images={r.left_images}
                                  maxImgHeight={maxImgHeight}
                                  onOpenLightbox={setLightboxFigure}
                                  t={t}
                                />
                              )}
                            </td>

                            <td
                              className={`diff-splitter-col ${isDraggingSplit ? 'dragging' : ''}`}
                              onMouseDown={() => setIsDraggingSplit(true)}
                              onDoubleClick={() => setSplitPct(50)}
                            />

                            <td className="diff-ln">{r.right_line ?? ''}</td>
                            <td className="diff-gutter" style={{ color: '#15803d' }}>{rightMarker}</td>
                            <td className="diff-cell-right" style={rStyle}>
                              {renderInlineSpans(r.right_spans, r.right_text)}
                              {r.type === 'moved_to' && r.moved_target_line && (
                                <span style={{ marginLeft: '8px', fontSize: '0.73rem', background: '#dbeafe', color: '#1e40af', padding: '1px 6px', borderRadius: '4px', fontWeight: 700 }}>
                                  {t('diff.movedToBadge', { line: r.moved_target_line })}
                                </span>
                              )}
                              {showImages && r.right_images && (
                                <InlineFigureStrip
                                  images={r.right_images}
                                  maxImgHeight={maxImgHeight}
                                  onOpenLightbox={setLightboxFigure}
                                  t={t}
                                />
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {windowStart + windowCount < displayItems.length && (
                        <tr className="diff-fold-row" onClick={shiftWindowDown}>
                          <td colSpan={7}>
                            {t('workspace.nextRowsBanner', {
                              shown: Math.min(displayItems.length, windowStart + windowCount),
                              total: displayItems.length
                            })}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                ) : (
                  /* VIEW 2: UNIFIED SINGLE-COLUMN INLINE DIFF */
                  <table className="diff-view-table" style={{ fontSize: `${codeFontPx}px` }}>
                    <thead>
                      <tr>
                        <th style={{ width: '48px', textAlign: 'right' }}>A#</th>
                        <th style={{ width: '48px', textAlign: 'right' }}>B#</th>
                        <th style={{ width: '24px' }} />
                        <th>{diffResult.left.filename} → {diffResult.right.filename}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {windowStart > 0 && (
                        <tr className="diff-fold-row" onClick={shiftWindowUp}>
                          <td colSpan={4}>
                            {t('workspace.prevRowsBanner', { start: windowStart + 1, total: displayItems.length })}
                          </td>
                        </tr>
                      )}
                      {windowedItems.map((item) => {
                        if (item.kind === 'fold') {
                          return (
                            <tr
                              key={item.foldId}
                              className="diff-fold-row"
                              onClick={() => setExpandedFolds((prev) => ({ ...prev, [item.foldId]: true }))}
                            >
                              <td colSpan={4}>{t('diff.expandContext', { count: item.count })}</td>
                            </tr>
                          );
                        }
                        const r = item.row;
                        const isFocused = changeGroups[activeChangeIdx]?.row_index === r.row_id;

                        if (r.type === 'replace') {
                          return (
                            <React.Fragment key={r.row_id}>
                              <tr
                                ref={(el) => {
                                  if (el) rowRefs.current[r.row_id] = el;
                                }}
                                className={`diff-row-delete diff-unified-row ${isFocused ? 'diff-row-focused' : ''}`}
                              >
                                <td className="diff-ln">{r.left_line ?? ''}</td>
                                <td className="diff-ln" />
                                <td className="diff-gutter">−</td>
                                <td>
                                  {renderInlineSpans(r.left_spans, r.left_text)}
                                  {showImages && r.left_images && (
                                    <InlineFigureStrip images={r.left_images} maxImgHeight={maxImgHeight} onOpenLightbox={setLightboxFigure} t={t} />
                                  )}
                                </td>
                              </tr>
                              <tr className={`diff-row-insert diff-unified-row ${isFocused ? 'diff-row-focused' : ''}`}>
                                <td className="diff-ln" />
                                <td className="diff-ln">{r.right_line ?? ''}</td>
                                <td className="diff-gutter">+</td>
                                <td>
                                  {renderInlineSpans(r.right_spans, r.right_text)}
                                  {showImages && r.right_images && (
                                    <InlineFigureStrip images={r.right_images} maxImgHeight={maxImgHeight} onOpenLightbox={setLightboxFigure} t={t} />
                                  )}
                                </td>
                              </tr>
                            </React.Fragment>
                          );
                        }

                        const marker = r.type === 'delete' ? '−' : r.type === 'insert' ? '+' : r.type.startsWith('moved') ? '⇄' : ' ';
                        const textContent = r.type === 'insert' || r.type === 'moved_to' ? r.right_text : r.left_text;

                        return (
                          <tr
                            key={r.row_id}
                            ref={(el) => {
                              if (el) rowRefs.current[r.row_id] = el;
                            }}
                            className={`diff-row-${r.type} diff-unified-row ${isFocused ? 'diff-row-focused' : ''}`}
                          >
                            <td className="diff-ln">{r.left_line ?? ''}</td>
                            <td className="diff-ln">{r.right_line ?? ''}</td>
                            <td className="diff-gutter">{marker}</td>
                            <td>
                              {textContent}
                              {showImages && (r.left_images || r.right_images) && (
                                <InlineFigureStrip
                                  images={r.type === 'insert' ? r.right_images : (r.right_images || r.left_images)}
                                  maxImgHeight={maxImgHeight}
                                  onOpenLightbox={setLightboxFigure}
                                  t={t}
                                />
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {windowStart + windowCount < displayItems.length && (
                        <tr className="diff-fold-row" onClick={shiftWindowDown}>
                          <td colSpan={4}>
                            {t('workspace.nextRowsBanner', {
                              shown: Math.min(displayItems.length, windowStart + windowCount),
                              total: displayItems.length
                            })}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* VIEW 3: SEMANTIC STRUCTURAL DIFF */}
          {viewMode === 'semantic' && (
            <div className="paper-card" style={{ flex: 1, minHeight: 0, padding: 0, overflow: 'auto' }}>
              {diffResult.semantic_changes && diffResult.semantic_changes.length > 0 ? (
                <table className="diff-view-table" style={{ fontSize: `${codeFontPx}px` }}>
                  <thead>
                    <tr>
                      <th style={{ width: '115px' }}>{t('diff.semType')}</th>
                      <th style={{ width: '32%' }}>{t('diff.semPath')}</th>
                      <th>{t('diff.semOld')}</th>
                      <th>{t('diff.semNew')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffResult.semantic_changes.map((sc, idx) => {
                      const badgeBg = sc.kind === 'added' ? '#dcfce7' : sc.kind === 'removed' ? '#fee2e2' : '#fef3c7';
                      const badgeCol = sc.kind === 'added' ? '#166534' : sc.kind === 'removed' ? '#991b1b' : '#92400e';
                      return (
                        <tr key={idx}>
                          <td>
                            <span style={{ background: badgeBg, color: badgeCol, padding: '2px 7px', borderRadius: '5px', fontWeight: 700, fontSize: '0.75rem', textTransform: 'uppercase' }}>
                              {sc.kind}
                            </span>
                          </td>
                          <td style={{ fontWeight: 700, color: 'var(--accent-blue)' }}>{sc.path}</td>
                          <td style={{ background: sc.old_value ? '#fef2f2' : 'transparent', color: '#991b1b' }}>{sc.old_value || '—'}</td>
                          <td style={{ background: sc.new_value ? '#f0fdf4' : 'transparent', color: '#166534' }}>{sc.new_value || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div style={{ padding: '28px', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('diff.semEmpty')}</div>
              )}
            </div>
          )}

          {/* VIEW 4: CONTINUOUS-SCROLL VISUAL PDF PIXEL-DIFF READER */}
          {viewMode === 'visual_pdf' && (
            <div className="paper-table-frame" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              {loadingVisual ? (
                <div style={{ padding: '20px' }}>
                  {diffJob ? (
                    <ProgressBarCard job={diffJob} onCancel={cancelActiveJob} />
                  ) : (
                    <div style={{ padding: '48px', textAlign: 'center', fontFamily: 'Kalam, cursive', fontSize: '1.3rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
                      <RefreshCcw size={22} className="animate-spin" color="var(--accent-red)" />
                      {t('diff.visualLoading')}
                    </div>
                  )}
                </div>
              ) : visualData && visualData.pages?.length > 0 ? (
                <>
                  {/* Sticky Visual Reader Control Bar (No page-button clutter — scroll naturally!) */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '10px',
                      padding: '10px 16px',
                      background: '#f7f4ec',
                      borderBottom: '2px solid var(--border-lead)',
                      flexShrink: 0
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span
                        className="stamp-badge"
                        style={{
                          background: visualChangedPages.length > 0 ? '#fee2e2' : '#dcfce7',
                          color: visualChangedPages.length > 0 ? '#991b1b' : '#166534',
                          fontSize: '0.8rem',
                          padding: '2px 10px'
                        }}
                      >
                        {t('diff.visualScrollSummary', {
                          total: visualData.pages.length,
                          changed: visualChangedPages.length
                        })}
                      </span>

                      {visualChangedPages.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setVisualOnlyChanged((v) => !v);
                              setVisibleVisualCount(12);
                            }}
                            className={`diff-chip ${visualOnlyChanged ? 'active' : ''}`}
                            style={{ padding: '3px 10px', fontSize: '0.88rem' }}
                          >
                            {t('diff.visualOnlyChangedBtn', { count: visualChangedPages.length })}
                          </button>

                          <button
                            type="button"
                            onClick={jumpToNextVisualChange}
                            className="diff-chip"
                            style={{ padding: '3px 10px', fontSize: '0.88rem', background: '#fff9c4' }}
                          >
                            <span>{t('diff.visualJumpNextBtn')}</span>
                            <ChevronDown size={14} />
                          </button>
                        </>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {visualSubMode === 'slider' && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', background: '#ffffff', padding: '3px 10px', borderRadius: '8px', border: '1.8px solid var(--border-lead)', width: '210px' }}>
                          <span className="stamp-badge" style={{ background: 'var(--accent-red)', color: '#fff', fontSize: '0.7rem', padding: '0 6px' }}>A</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={curtainPos}
                            onChange={(e) => setCurtainPos(Number(e.target.value))}
                          />
                          <span className="stamp-badge" style={{ background: 'var(--accent-green)', color: '#fff', fontSize: '0.7rem', padding: '0 6px' }}>B</span>
                        </div>
                      )}

                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                        <button type="button" onClick={() => setVisualSubMode('overlay')} className={`diff-chip ${visualSubMode === 'overlay' ? 'active' : ''}`} style={{ padding: '3px 10px', fontSize: '0.88rem' }}>
                          {t('diff.visualModeOverlay')}
                        </button>
                        <button type="button" onClick={() => setVisualSubMode('slider')} className={`diff-chip ${visualSubMode === 'slider' ? 'active' : ''}`} style={{ padding: '3px 10px', fontSize: '0.88rem' }}>
                          {t('diff.visualModeSlider')}
                        </button>
                        <button type="button" onClick={() => setVisualSubMode('side')} className={`diff-chip ${visualSubMode === 'side' ? 'active' : ''}`} style={{ padding: '3px 10px', fontSize: '0.88rem' }}>
                          {t('diff.visualModeSide')}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Legend Strip */}
                  <div
                    style={{
                      padding: '5px 16px',
                      background: '#fdfbf7',
                      borderBottom: '1.5px dashed #d5cfc3',
                      fontSize: '0.86rem',
                      color: 'var(--text-secondary)',
                      fontFamily: 'Patrick Hand, cursive',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px',
                      flexShrink: 0
                    }}
                  >
                    <span>{t('diff.visualLegend')}</span>
                    <span style={{ fontWeight: 700, color: 'var(--accent-blue)' }}>{t('diff.visualScrollHint')}</span>
                  </div>

                  {/* Continuous Vertical Scrollable PDF Diff Stream */}
                  <div
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      if (
                        visibleVisualCount < filteredVisualPages.length &&
                        el.scrollTop + el.clientHeight >= el.scrollHeight - 420
                      ) {
                        setVisibleVisualCount((c) => Math.min(filteredVisualPages.length, c + 10));
                      }
                    }}
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: 'auto',
                      background: '#e5e0d8',
                      padding: '20px 24px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '24px'
                    }}
                  >
                    {filteredVisualPages.slice(0, visibleVisualCount).map((pg) => {
                      const hasDiff = pg.status !== 'identical' || pg.changed_regions > 0;
                      return (
                        <div
                          key={pg.page_num}
                          ref={(el) => {
                            if (el) visualPageRefs.current[pg.page_num] = el;
                          }}
                          style={{
                            width: '100%',
                            maxWidth: visualSubMode === 'side' ? '1240px' : '880px',
                            background: '#ffffff',
                            border: hasDiff ? '3px solid var(--accent-red)' : '2.5px solid var(--border-lead)',
                            borderRadius: 'var(--sheet-radius)',
                            boxShadow: hasDiff ? '6px 6px 0px 0px rgba(239, 68, 68, 0.32)' : '5px 5px 0px 0px rgba(45, 45, 45, 0.25)',
                            overflow: 'hidden',
                            display: 'flex',
                            flexDirection: 'column',
                            flexShrink: 0
                          }}
                        >
                          {/* Per-Page Header Ribbon */}
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: '8px',
                              padding: '8px 16px',
                              background: hasDiff ? '#fff5f5' : '#faf8f4',
                              borderBottom: '2px solid var(--border-lead)'
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                              <span
                                className="stamp-badge"
                                style={{
                                  background: hasDiff ? 'var(--accent-red)' : '#2d2d2d',
                                  color: '#ffffff',
                                  fontSize: '0.82rem',
                                  padding: '2px 10px'
                                }}
                              >
                                {t('diff.visualPageLabel', { num: pg.page_num })}
                              </span>
                              <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.96rem' }}>
                                {t('diff.similarityLabel')}: {pg.similarity_pct}%
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <span
                                style={{
                                  fontFamily: 'Patrick Hand, cursive',
                                  fontWeight: 700,
                                  fontSize: '0.95rem',
                                  color: hasDiff ? 'var(--accent-red)' : 'var(--accent-green)'
                                }}
                              >
                                {pg.changed_regions > 0
                                  ? t('diff.visualRegions', { count: pg.changed_regions })
                                  : hasDiff
                                    ? t('diff.visualChangedBadge')
                                    : t('diff.visualIdentical')}
                              </span>

                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxFigure({
                                    url: pg.overlay_url,
                                    label: `${t('diff.visualPageLabel', { num: pg.page_num })} — ${
                                      pg.changed_regions > 0
                                        ? t('diff.visualRegions', { count: pg.changed_regions })
                                        : t('diff.visualIdentical')
                                    }`,
                                    status: hasDiff ? 'added' : 'kept'
                                  })
                                }
                                className="diff-chip"
                                style={{ padding: '2px 8px', fontSize: '0.82rem' }}
                                title={t('diff.figZoomHint')}
                              >
                                <ZoomIn size={13} />
                              </button>
                            </div>
                          </div>

                          {/* Per-Page Visual Diff Canvas */}
                          <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', background: '#fcfbf9' }}>
                            {visualSubMode === 'overlay' && (
                              <img
                                src={`${API_BASE}${pg.overlay_url}`}
                                alt={`Visual Diff Page ${pg.page_num}`}
                                loading="lazy"
                                decoding="async"
                                onClick={() =>
                                  setLightboxFigure({
                                    url: pg.overlay_url,
                                    label: `${t('diff.visualPageLabel', { num: pg.page_num })}`,
                                    status: hasDiff ? 'added' : 'kept'
                                  })
                                }
                                style={{
                                  maxWidth: '100%',
                                  height: 'auto',
                                  border: '2px solid var(--border-lead)',
                                  background: '#ffffff',
                                  cursor: 'zoom-in',
                                  display: 'block'
                                }}
                              />
                            )}

                            {visualSubMode === 'slider' && (
                              <div className="diff-curtain-wrap">
                                <img
                                  src={`${API_BASE}${pg.right_url}`}
                                  alt={`Modified Page ${pg.page_num}`}
                                  loading="lazy"
                                  decoding="async"
                                  style={{ display: 'block', maxWidth: '100%', height: 'auto' }}
                                />
                                <img
                                  src={`${API_BASE}${pg.left_url}`}
                                  alt={`Original Page ${pg.page_num}`}
                                  loading="lazy"
                                  decoding="async"
                                  style={{
                                    position: 'absolute',
                                    inset: 0,
                                    width: '100%',
                                    height: '100%',
                                    objectFit: 'contain',
                                    clipPath: `inset(0 ${100 - curtainPos}% 0 0)`
                                  }}
                                />
                                <div className="diff-curtain-divider" style={{ left: `${curtainPos}%` }} />
                              </div>
                            )}

                            {visualSubMode === 'side' && (
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', width: '100%' }}>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.92rem', marginBottom: '6px', color: 'var(--accent-red)' }}>
                                    {t('diff.leftLabel')}
                                  </div>
                                  <img
                                    src={`${API_BASE}${pg.left_url}`}
                                    alt={`Page A ${pg.page_num}`}
                                    loading="lazy"
                                    decoding="async"
                                    style={{ maxWidth: '100%', height: 'auto', border: '2px solid var(--border-lead)', background: '#fff' }}
                                  />
                                </div>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.92rem', marginBottom: '6px', color: 'var(--accent-green)' }}>
                                    {t('diff.rightLabel')}
                                  </div>
                                  <img
                                    src={`${API_BASE}${pg.right_url}`}
                                    alt={`Page B ${pg.page_num}`}
                                    loading="lazy"
                                    decoding="async"
                                    style={{ maxWidth: '100%', height: 'auto', border: '2px solid var(--border-lead)', background: '#fff' }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {visibleVisualCount < filteredVisualPages.length && (
                      <button
                        type="button"
                        onClick={() => setVisibleVisualCount((c) => Math.min(filteredVisualPages.length, c + 12))}
                        className="btn btn-secondary"
                        style={{ padding: '8px 20px', fontSize: '1rem', background: '#ffffff' }}
                      >
                        {t('workspace.loadMorePages', {
                          shown: visibleVisualCount,
                          total: filteredVisualPages.length
                        })}
                      </button>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        /* Clean Empty Ready State when no comparison has been run yet */
        <div
          className="postit-card"
          style={{
            flex: 1,
            padding: '32px 24px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center'
          }}
        >
          <div className="tape-decoration" />
          <GitCompareArrows size={42} color="var(--accent-blue)" style={{ marginBottom: '10px' }} />
          <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.5rem', margin: '0 0 6px 0' }}>
            {t('diff.emptyReadyTitle')}
          </h3>
          <p style={{ margin: 0, maxWidth: '580px', fontSize: '1.1rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive' }}>
            {t('diff.emptyReadyDesc')}
          </p>
        </div>
      )}
    </div>
  );
}

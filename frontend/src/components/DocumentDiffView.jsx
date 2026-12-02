import React, { useState, useMemo, useRef, useEffect } from 'react';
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
  SlidersHorizontal
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import SketchSelect from './SketchSelect';

const API_BASE = typeof window !== 'undefined' && window.location.protocol.startsWith('http')
  ? window.location.origin
  : "http://127.0.0.1:8000";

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

// Collapse long consecutive unchanged runs (> 10 lines) while keeping 3 lines of context around changes
function buildFoldedRows(rows, onlyChanges, expandedFolds) {
  if (!rows || rows.length === 0) return [];
  if (onlyChanges) {
    return rows.filter(r => r.type !== 'equal').map(r => ({ kind: 'row', row: r }));
  }

  const out = [];
  let i = 0;
  const CONTEXT = 3;
  const MIN_FOLD = 8;

  while (i < rows.length) {
    if (rows[i].type !== 'equal') {
      out.push({ kind: 'row', row: rows[i] });
      i++;
      continue;
    }
    let j = i;
    while (j < rows.length && rows[j].type === 'equal') j++;
    const runLen = j - i;

    const foldKey = `${i}-${j}`;
    if (runLen > CONTEXT * 2 + MIN_FOLD && !expandedFolds[foldKey]) {
      const topKeep = i === 0 ? 0 : CONTEXT;
      const botKeep = j === rows.length ? 0 : CONTEXT;
      for (let k = i; k < i + topKeep; k++) {
        out.push({ kind: 'row', row: rows[k] });
      }
      const hiddenCount = runLen - topKeep - botKeep;
      out.push({ kind: 'fold', key: foldKey, count: hiddenCount, startIdx: i + topKeep, endIdx: j - botKeep });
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

export default function DocumentDiffView({ onShowModal }) {
  const { t, lang } = useLanguage();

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

  // Diff results & UI view mode
  const [comparing, setComparing] = useState(false);
  const [diffResult, setDiffResult] = useState(null);
  const [viewMode, setViewMode] = useState('split'); // 'split' | 'unified' | 'semantic' | 'visual_pdf'
  const [searchQuery, setSearchQuery] = useState('');
  const [activeChangeIdx, setActiveChangeIdx] = useState(0);
  const [showNavSidebar, setShowNavSidebar] = useState(false);
  const [expandedFolds, setExpandedFolds] = useState({});
  const [exporting, setExporting] = useState(false);

  // Visual PDF Pixel-Diff state
  const [visualData, setVisualData] = useState(null);
  const [loadingVisual, setLoadingVisual] = useState(false);
  const [visualSubMode, setVisualSubMode] = useState('overlay'); // 'overlay' | 'slider' | 'side'
  const [selectedVisualPage, setSelectedVisualPage] = useState(1);
  const [curtainPos, setCurtainPos] = useState(50);

  const rowRefs = useRef({});
  const hasComparedOnce = useRef(false);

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
      return;
    }

    // Native path via Electron webUtils if available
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
      return;
    }

    // Browser / Fallback upload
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
    if (window.electronAPI && window.electronAPI.openFileDialog) {
      try {
        const paths = await window.electronAPI.openFileDialog({
          title: sideKey === 'left' ? t('diff.leftLabel') : t('diff.rightLabel'),
          multiSelections: false,
          filters: [
            { name: 'Documentos, Datos y Código (PDF, Word, JSON, XML, IPYNB, PY, JS, TXT...)', extensions: DIFF_EXTENSIONS },
            { name: 'Código y Notebooks (*.ipynb, *.py, *.js, *.ts, *.sql, *.yaml, *.html)', extensions: ['ipynb', 'py', 'js', 'jsx', 'ts', 'tsx', 'java', 'cpp', 'c', 'cs', 'go', 'rs', 'sql', 'yaml', 'yml', 'html', 'css', 'sh', 'ps1'] },
            { name: 'Documentos Office y PDF (*.pdf, *.docx)', extensions: ['pdf', 'docx', 'doc'] },
            { name: 'Todos los archivos (*.*)', extensions: ['*'] }
          ]
        });
        if (paths && paths.length > 0) {
          await loadFileIntoSide(sideKey, paths[0]);
        }
      } catch (err) {
        console.error(err);
      }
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
  };

  const buildPayload = () => ({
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
  });

  const runComparison = async () => {
    if (!canCompare) return;
    setComparing(true);
    setExpandedFolds({});
    setActiveChangeIdx(0);
    try {
      const res = await fetch(`${API_BASE}/api/diff/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload())
      });
      if (res.ok) {
        const data = await res.json();
        setDiffResult(data);
        hasComparedOnce.current = true;
        if (viewMode === 'visual_pdf' && !data.can_visual_pdf) {
          setViewMode('split');
        }
        if (viewMode === 'semantic' && (!data.semantic_changes || data.semantic_changes.length === 0)) {
          setViewMode('split');
        }
      } else {
        const err = await res.json().catch(() => ({}));
        onShowModal && onShowModal({
          title: t('diff.compareErrorTitle'),
          message: err.detail || t('tools.toolErrorDefault')
        });
      }
    } catch (err) {
      console.error('Diff compare failed:', err);
      onShowModal && onShowModal({
        title: t('diff.compareErrorTitle'),
        message: t('app.errors.backendMsg')
      });
    } finally {
      setComparing(false);
    }
  };

  // Auto re-compare when user toggles ignore/granularity rules after a diff is already visible
  useEffect(() => {
    if (hasComparedOnce.current && canCompare) {
      runComparison();
    }
  }, [formatHint, granularity, ignoreWhitespace, ignoreCase, ignoreBlankLines, sortKeys]);

  const loadVisualPdfDiff = async () => {
    if (!diffResult?.can_visual_pdf || !leftSide.path || !rightSide.path) return;
    setViewMode('visual_pdf');
    if (visualData) return;
    setLoadingVisual(true);
    try {
      const res = await fetch(`${API_BASE}/api/diff/visual-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ left_path: leftSide.path, right_path: rightSide.path, dpi: 120 })
      });
      if (res.ok) {
        const data = await res.json();
        setVisualData(data);
        const firstChanged = (data.pages || []).find(p => p.status !== 'identical');
        setSelectedVisualPage(firstChanged ? firstChanged.page_num : 1);
      } else {
        const err = await res.json().catch(() => ({}));
        onShowModal && onShowModal({
          title: t('diff.compareErrorTitle'),
          message: err.detail || t('tools.toolErrorDefault')
        });
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingVisual(false);
    }
  };

  const handleExportReport = async (exportFmt) => {
    if (!diffResult) return;
    setExporting(true);
    try {
      const defaultName = exportFmt === 'pdf'
        ? 'Diff_Redline_Report.pdf'
        : exportFmt === 'html'
          ? 'Diff_Report_Interactive.html'
          : exportFmt === 'md'
            ? 'Diff_Report.md'
            : 'Diff_Changes.patch';

      const saveFn = window.electronAPI?.saveFileDialog || window.pywebview?.api?.save_file_dialog;
      if (saveFn) {
        const chosenPath = await saveFn(defaultName);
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
          onShowModal && onShowModal({
            title: t('diff.exportSuccessTitle'),
            message: t('diff.exportSuccessMsg', { path: chosenPath }),
            savedPath: chosenPath
          });
        } else {
          const err = await res.json().catch(() => ({}));
          onShowModal && onShowModal({ title: t('diff.exportErrorTitle'), message: err.detail || t('tools.toolErrorDefault') });
        }
        return;
      }

      // Browser download fallback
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
      onShowModal && onShowModal({ title: t('diff.exportErrorTitle'), message: t('tools.toolErrorDefault') });
    } finally {
      setExporting(false);
    }
  };

  // Filter rows by searchQuery & fold unchanged blocks
  const filteredRows = useMemo(() => {
    if (!diffResult?.rows) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return diffResult.rows;
    return diffResult.rows.filter(
      r => (r.left_text || '').toLowerCase().includes(q) || (r.right_text || '').toLowerCase().includes(q)
    );
  }, [diffResult, searchQuery]);

  const foldedItems = useMemo(() => {
    return buildFoldedRows(filteredRows, onlyChanges, expandedFolds);
  }, [filteredRows, onlyChanges, expandedFolds]);

  const changeGroups = diffResult?.change_groups || [];

  const jumpToChange = (idx) => {
    if (!changeGroups.length) return;
    const wrapped = (idx + changeGroups.length) % changeGroups.length;
    setActiveChangeIdx(wrapped);
    const targetRowId = changeGroups[wrapped].row_index;
    const el = rowRefs.current[targetRowId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const renderSideCard = (sideKey, sideState, setSideState, label, accentColor) => {
    const isFileMode = sideState.mode === 'file';
    const fmtBadge = (sideState.format || 'txt').toUpperCase();
    const badgeColor = FORMAT_COLORS[sideState.format] || '#2d5da1';

    return (
      <div
        className={`diff-drop-card ${sideState.path ? 'has-file' : ''} ${dragOverSide === sideKey ? 'drag-over' : ''}`}
        style={{ flex: 1, minWidth: '280px' }}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            setDragOverSide(sideKey);
          }
        }}
        onDragLeave={() => setDragOverSide(null)}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setDragOverSide(null);
            loadFileIntoSide(sideKey, e.dataTransfer.files[0]);
          }
        }}
      >
        <input
          id={`diff-input-${sideKey}`}
          type="file"
          accept={DIFF_EXTENSIONS.map(e => `.${e}`).join(',')}
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.[0]) {
              loadFileIntoSide(sideKey, e.target.files[0]);
              e.target.value = '';
            }
          }}
        />

        {/* Card Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="stamp-badge" style={{ background: accentColor, color: '#ffffff', fontSize: '0.8rem', padding: '2px 9px' }}>
              {sideKey === 'left' ? 'A' : 'B'}
            </span>
            <strong style={{ fontFamily: 'Kalam, cursive', fontSize: '1.15rem' }}>{label}</strong>
            {(sideState.path || sideState.text) && (
              <span className="stamp-badge" style={{ background: badgeColor, color: '#ffffff', fontSize: '0.72rem', padding: '1px 7px' }}>
                {fmtBadge}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              onClick={() => setSideState(prev => ({ ...prev, mode: prev.mode === 'file' ? 'paste' : 'file' }))}
              className="btn btn-secondary"
              style={{ padding: '4px 10px', fontSize: '0.88rem' }}
            >
              {isFileMode ? <><ClipboardPaste size={14} /> {t('diff.pasteMode')}</> : <><FolderOpen size={14} /> {t('diff.fileMode')}</>}
            </button>
            {(sideState.path || sideState.text) && (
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

        {/* Body: File Drop or Live Textarea */}
        {isFileMode ? (
          sideState.path ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', background: '#fdfbf7', padding: '12px 14px', border: '2px solid var(--border-lead)', borderRadius: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                {sideState.format === 'json' ? <FileJson size={28} color={badgeColor} /> : (['xml', 'ipynb', 'py', 'js', 'jsx', 'ts', 'tsx', 'sql', 'html', 'css', 'yaml', 'yml', 'cpp', 'c', 'cs', 'java', 'go', 'rs', 'sh', 'ps1'].includes(sideState.format)) ? <FileCode2 size={28} color={badgeColor} /> : <FileText size={28} color={badgeColor} />}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.1rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sideState.filename}
                  </div>
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sideState.path}
                  </div>
                </div>
              </div>
              <button type="button" onClick={() => handleBrowseFile(sideKey)} className="btn btn-secondary" style={{ padding: '6px 12px', fontSize: '0.9rem', flexShrink: 0 }}>
                {t('tools.changeFileBtn')}
              </button>
            </div>
          ) : (
            <div
              onClick={() => handleBrowseFile(sideKey)}
              style={{
                cursor: 'pointer',
                padding: '18px 14px',
                textAlign: 'center',
                background: '#fdfbf7',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <FolderOpen size={28} color={accentColor} />
              <span style={{ fontFamily: 'Kalam, cursive', fontSize: '1.08rem', fontWeight: 700 }}>
                {t('diff.dropOrClick')}
              </span>
              <span style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                {t('diff.supportedFormats')}
              </span>
            </div>
          )
        ) : (
          <textarea
            className="diff-textarea"
            value={sideState.text}
            onChange={(e) => {
              const val = e.target.value;
              const trimmed = val.trimStart();
              const autoFmt = trimmed.startsWith('{') || trimmed.startsWith('[')
                ? 'json'
                : trimmed.startsWith('<') ? 'xml' : 'txt';
              setSideState(prev => ({
                ...prev,
                text: val,
                format: autoFmt,
                filename: prev.filename || (sideKey === 'left' ? `Original.${autoFmt}` : `Modificado.${autoFmt}`)
              }));
            }}
            placeholder={sideKey === 'left' ? t('diff.pastePlaceholderLeft') : t('diff.pastePlaceholderRight')}
            spellCheck={false}
          />
        )}
      </div>
    );
  };

  const activeVisualPageObj = useMemo(() => {
    if (!visualData?.pages) return null;
    return visualData.pages.find(p => p.page_num === selectedVisualPage) || visualData.pages[0];
  }, [visualData, selectedVisualPage]);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%', overflowY: 'auto', padding: '22px 30px', background: 'var(--bg-paper)', gap: '16px', boxSizing: 'border-box' }}>
      {/* Header Banner */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.9rem', margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
            <GitCompareArrows size={30} color="var(--accent-red)" />
            {t('diff.title')}
          </h2>
          <p style={{ margin: '4px 0 0 0', fontSize: '1.08rem', color: 'var(--text-secondary)' }}>
            {t('diff.subtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadSample}
          className="btn btn-secondary"
          style={{ padding: '8px 16px', fontSize: '0.98rem' }}
        >
          <Sparkles size={16} color="var(--accent-blue)" />
          {t('diff.loadSampleBtn')}
        </button>
      </div>

      {/* Dual Input Dropzones (A ↔ B) */}
      <div style={{ display: 'flex', alignItems: 'stretch', gap: '12px', flexWrap: 'wrap' }}>
        {renderSideCard('left', leftSide, setLeftSide, t('diff.leftLabel'), '#2d5da1')}

        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={handleSwapSides}
            className="btn btn-secondary"
            style={{ padding: '10px', borderRadius: '50%' }}
            title={t('diff.swapBtn')}
          >
            <ArrowLeftRight size={20} />
          </button>
        </div>

        {renderSideCard('right', rightSide, setRightSide, t('diff.rightLabel'), '#ff4d4d')}
      </div>

      {/* Action & Options Control Strip */}
      <div className="paper-card" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <SlidersHorizontal size={18} color="var(--accent-red)" />
            <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1rem' }}>{t('diff.formatLabel')}</span>
            <SketchSelect
              value={formatHint}
              onChange={(val) => setFormatHint(val)}
              minWidth="148px"
              style={{ width: 'auto' }}
              options={[
                { value: 'auto', label: t('diff.formatAuto') },
                { value: 'pdf', label: 'PDF (.pdf)' },
                { value: 'docx', label: 'Word (.docx)' },
                { value: 'ipynb', label: 'Notebook (.ipynb)' },
                { value: 'json', label: 'JSON (.json)' },
                { value: 'xml', label: 'XML (.xml)' },
                { value: 'code', label: t('diff.formatCode') },
                { value: 'txt', label: 'Texto (.txt)' }
              ]}
            />

            <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1rem', marginLeft: '6px' }}>{t('diff.granularityLabel')}</span>
            <button
              type="button"
              onClick={() => setGranularity('word')}
              className={`diff-chip ${granularity === 'word' ? 'active' : ''}`}
            >
              {t('diff.granWord')}
            </button>
            <button
              type="button"
              onClick={() => setGranularity('char')}
              className={`diff-chip ${granularity === 'char' ? 'active' : ''}`}
            >
              {t('diff.granChar')}
            </button>
          </div>

          <button
            type="button"
            onClick={runComparison}
            disabled={!canCompare || comparing}
            className="btn btn-primary"
            style={{
              padding: '10px 24px',
              background: 'var(--accent-red)',
              color: '#ffffff',
              fontFamily: 'Kalam, cursive',
              fontSize: '1.2rem',
              fontWeight: 700,
              boxShadow: '4px 4px 0px 0px #2d2d2d'
            }}
          >
            {comparing ? (
              <><RefreshCcw size={18} className="animate-spin" /> {t('diff.comparingBtn')}</>
            ) : (
              <><GitCompareArrows size={20} /> {t('diff.compareBtn')}</>
            )}
          </button>
        </div>

        {/* Smart Ignore Chips */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingTop: '4px', borderTop: '1.5px dashed var(--bg-muted)' }}>
          <button type="button" onClick={() => setIgnoreWhitespace(v => !v)} className={`diff-chip ${ignoreWhitespace ? 'active' : ''}`}>
            {t('diff.optWhitespace')}
          </button>
          <button type="button" onClick={() => setIgnoreCase(v => !v)} className={`diff-chip ${ignoreCase ? 'active' : ''}`}>
            {t('diff.optCase')}
          </button>
          <button type="button" onClick={() => setIgnoreBlankLines(v => !v)} className={`diff-chip ${ignoreBlankLines ? 'active' : ''}`}>
            {t('diff.optBlank')}
          </button>
          <button type="button" onClick={() => setSortKeys(v => !v)} className={`diff-chip ${sortKeys ? 'active' : ''}`}>
            {t('diff.optSortKeys')}
          </button>
          <button type="button" onClick={() => setOnlyChanges(v => !v)} className={`diff-chip ${onlyChanges ? 'active' : ''}`}>
            {t('diff.optOnlyChanges')}
          </button>
        </div>
      </div>

      {/* Empty Ready Callout */}
      {!diffResult && (
        <div className="postit-card" style={{ padding: '36px 28px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', transform: 'rotate(-0.3deg)' }}>
          <div className="tape-decoration" />
          <GitCompareArrows size={46} color="var(--accent-blue)" />
          <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.55rem', margin: 0 }}>{t('diff.emptyReadyTitle')}</h3>
          <p style={{ maxWidth: '580px', margin: 0, fontSize: '1.1rem', color: 'var(--text-secondary)' }}>
            {t('diff.emptyReadyDesc')}
          </p>
        </div>
      )}

      {/* Results Area */}
      {diffResult && (
        <>
          {/* Warnings (e.g. Scanned PDF or malformed JSON/XML) */}
          {diffResult.warnings && diffResult.warnings.length > 0 && (
            <div className="postit-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: '10px', borderColor: '#d97706' }}>
              <AlertTriangle size={22} color="#d97706" style={{ flexShrink: 0 }} />
              <div style={{ fontSize: '1rem' }}>
                {diffResult.warnings.map((w, i) => <div key={i}>{w}</div>)}
              </div>
            </div>
          )}

          {/* Identical Banner */}
          {diffResult.stats.identical && (
            <div className="paper-card" style={{ padding: '14px 20px', background: '#f0fdf4', borderColor: '#16a34a', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <CheckCircle2 size={24} color="#16a34a" />
              <strong style={{ fontFamily: 'Kalam, cursive', fontSize: '1.2rem', color: '#166534' }}>
                {t('diff.identicalBanner')}
              </strong>
            </div>
          )}

          {/* Executive Stats, View Switcher, Navigator & Export Bar */}
          <div className="paper-card" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {/* Row 1: Stats + View Mode Tabs */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span className="stamp-badge" style={{ background: 'var(--bg-postit)', color: 'var(--text-primary)', fontSize: '0.95rem' }}>
                  {t('diff.similarityLabel')}: {diffResult.stats.similarity_pct}%
                </span>
                <span className="stamp-badge" style={{ background: '#dcfce7', color: '#166534', fontSize: '0.85rem' }}>
                  {t('diff.statAdded', { count: diffResult.stats.added })}
                </span>
                <span className="stamp-badge" style={{ background: '#fee2e2', color: '#991b1b', fontSize: '0.85rem' }}>
                  {t('diff.statDeleted', { count: diffResult.stats.deleted })}
                </span>
                <span className="stamp-badge" style={{ background: '#fef3c7', color: '#92400e', fontSize: '0.85rem' }}>
                  {t('diff.statModified', { count: diffResult.stats.modified })}
                </span>
                {diffResult.stats.moved > 0 && (
                  <span className="stamp-badge" style={{ background: '#dbeafe', color: '#1e40af', fontSize: '0.85rem' }}>
                    {t('diff.statMoved', { count: diffResult.stats.moved })}
                  </span>
                )}
                {diffResult.cross_format && (
                  <span className="stamp-badge" style={{ background: '#f3e8ff', color: '#6b21a8', fontSize: '0.82rem' }}>
                    {t('diff.crossFormatBadge', { left: diffResult.left.format.toUpperCase(), right: diffResult.right.format.toUpperCase() })}
                  </span>
                )}
              </div>

              {/* View Mode Switcher */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setViewMode('split')} className={`diff-chip ${viewMode === 'split' ? 'active' : ''}`}>
                  <Columns2 size={15} /> {t('diff.viewSplit')}
                </button>
                <button type="button" onClick={() => setViewMode('unified')} className={`diff-chip ${viewMode === 'unified' ? 'active' : ''}`}>
                  <AlignLeft size={15} /> {t('diff.viewUnified')}
                </button>
                {diffResult.semantic_changes && diffResult.semantic_changes.length > 0 && (
                  <button type="button" onClick={() => setViewMode('semantic')} className={`diff-chip ${viewMode === 'semantic' ? 'active' : ''}`}>
                    <Table2 size={15} /> {t('diff.viewSemantic', { count: diffResult.semantic_changes.length })}
                  </button>
                )}
                {diffResult.can_visual_pdf && (
                  <button type="button" onClick={loadVisualPdfDiff} className={`diff-chip ${viewMode === 'visual_pdf' ? 'active' : ''}`}>
                    <Eye size={15} /> {t('diff.viewVisualPdf')}
                  </button>
                )}
              </div>
            </div>

            {/* Row 2: Search + Change Navigation + Offline Export Buttons */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', paddingTop: '8px', borderTop: '1.5px dashed var(--bg-muted)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {(viewMode === 'split' || viewMode === 'unified') && (
                  <>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <Search size={15} color="var(--text-muted)" style={{ position: 'absolute', left: '10px', pointerEvents: 'none' }} />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={t('diff.searchPlaceholder')}
                        style={{ padding: '5px 10px 5px 30px', fontSize: '0.95rem', width: '210px' }}
                      />
                    </div>

                    {changeGroups.length > 0 && (
                      <>
                        <button type="button" onClick={() => jumpToChange(activeChangeIdx - 1)} className="btn btn-secondary" style={{ padding: '5px 10px', fontSize: '0.9rem' }}>
                          <ChevronUp size={15} /> {t('diff.prevChange')}
                        </button>
                        <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.95rem' }}>
                          {t('diff.changeCounter', { current: activeChangeIdx + 1, total: changeGroups.length })}
                        </span>
                        <button type="button" onClick={() => jumpToChange(activeChangeIdx + 1)} className="btn btn-secondary" style={{ padding: '5px 10px', fontSize: '0.9rem' }}>
                          <ChevronDown size={15} /> {t('diff.nextChange')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowNavSidebar(v => !v)}
                          className={`diff-chip ${showNavSidebar ? 'active' : ''}`}
                        >
                          <ListTree size={15} /> {t('diff.navTitle', { count: changeGroups.length })}
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>

              {/* Offline Export Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '0.95rem', color: 'var(--text-secondary)' }}>
                  {t('diff.exportLabel')}
                </span>
                <button type="button" disabled={exporting} onClick={() => handleExportReport('pdf')} className="btn btn-amber" style={{ padding: '5px 11px', fontSize: '0.9rem' }}>
                  <Download size={14} /> {t('diff.exportPdf')}
                </button>
                <button type="button" disabled={exporting} onClick={() => handleExportReport('html')} className="btn btn-secondary" style={{ padding: '5px 11px', fontSize: '0.9rem' }}>
                  <Download size={14} /> {t('diff.exportHtml')}
                </button>
                <button type="button" disabled={exporting} onClick={() => handleExportReport('md')} className="btn btn-secondary" style={{ padding: '5px 11px', fontSize: '0.9rem' }}>
                  <Download size={14} /> {t('diff.exportMd')}
                </button>
                <button type="button" disabled={exporting} onClick={() => handleExportReport('patch')} className="btn btn-secondary" style={{ padding: '5px 11px', fontSize: '0.9rem' }}>
                  <Download size={14} /> {t('diff.exportPatch')}
                </button>
              </div>
            </div>
          </div>

          {/* VIEW 1 & 2: SPLIT OR UNIFIED DIFF VIEWER (with optional Change Navigator Drawer) */}
          {(viewMode === 'split' || viewMode === 'unified') && (
            <div style={{ display: 'flex', gap: '14px', alignItems: 'flex-start', minHeight: '360px' }}>
              {showNavSidebar && changeGroups.length > 0 && (
                <div className="paper-card" style={{ width: '260px', flexShrink: 0, maxHeight: '62vh', overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <strong style={{ fontFamily: 'Kalam, cursive', fontSize: '1.05rem', marginBottom: '4px' }}>
                    {t('diff.navTitle', { count: changeGroups.length })}
                  </strong>
                  {changeGroups.map((grp, idx) => (
                    <button
                      key={grp.id}
                      type="button"
                      onClick={() => jumpToChange(idx)}
                      className={`diff-nav-item ${idx === activeChangeIdx ? 'active' : ''}`}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem', fontWeight: 700 }}>
                        <span style={{ color: grp.type === 'delete' ? '#b91c1c' : grp.type === 'insert' ? '#15803d' : '#b45309' }}>
                          #{grp.id} • {grp.type.toUpperCase()} ({grp.count})
                        </span>
                        <span style={{ color: 'var(--text-muted)' }}>L{grp.left_line || grp.right_line}</span>
                      </div>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                        {grp.summary}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="paper-card" style={{ flex: 1, minWidth: 0, overflow: 'auto', maxHeight: '62vh', padding: 0 }}>
                {viewMode === 'split' ? (
                  <table className="diff-view-table">
                    <thead>
                      <tr>
                        <th style={{ width: '48px' }}>#</th>
                        <th>A: {diffResult.left.filename}</th>
                        <th style={{ width: '48px' }}>#</th>
                        <th>B: {diffResult.right.filename}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {foldedItems.map((item) => {
                        if (item.kind === 'fold') {
                          return (
                            <tr
                              key={`fold-${item.key}`}
                              className="diff-fold-row"
                              onClick={() => setExpandedFolds(prev => ({ ...prev, [item.key]: true }))}
                            >
                              <td colSpan={4}>{t('diff.expandContext', { count: item.count })}</td>
                            </tr>
                          );
                        }
                        const r = item.row;
                        const isFocused = changeGroups[activeChangeIdx]?.row_index === r.row_id;
                        return (
                          <tr
                            key={r.row_id}
                            ref={(el) => { if (el) rowRefs.current[r.row_id] = el; }}
                            className={`diff-row-${r.type} ${isFocused ? 'diff-row-focused' : ''}`}
                          >
                            <td className="diff-ln">{r.left_line ?? ''}</td>
                            <td className="diff-cell-left">
                              {r.type === 'moved_from' && (
                                <span style={{ display: 'inline-block', marginRight: '6px', padding: '0 5px', borderRadius: '4px', background: '#bfdbfe', fontSize: '0.72rem', fontWeight: 700 }}>
                                  ⇄ {t('diff.movedFromBadge', { line: r.move_peer_line })}
                                </span>
                              )}
                              {renderInlineSpans(r.left_spans, r.left_text)}
                            </td>
                            <td className="diff-ln">{r.right_line ?? ''}</td>
                            <td className="diff-cell-right">
                              {r.type === 'moved_to' && (
                                <span style={{ display: 'inline-block', marginRight: '6px', padding: '0 5px', borderRadius: '4px', background: '#bfdbfe', fontSize: '0.72rem', fontWeight: 700 }}>
                                  ⇄ {t('diff.movedToBadge', { line: r.move_peer_line })}
                                </span>
                              )}
                              {renderInlineSpans(r.right_spans, r.right_text)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table className="diff-view-table">
                    <thead>
                      <tr>
                        <th style={{ width: '48px' }}>A</th>
                        <th style={{ width: '48px' }}>B</th>
                        <th style={{ width: '24px' }}></th>
                        <th>{diffResult.left.filename} ↔ {diffResult.right.filename}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {foldedItems.map((item) => {
                        if (item.kind === 'fold') {
                          return (
                            <tr
                              key={`ufold-${item.key}`}
                              className="diff-fold-row"
                              onClick={() => setExpandedFolds(prev => ({ ...prev, [item.key]: true }))}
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
                              <tr ref={(el) => { if (el) rowRefs.current[r.row_id] = el; }} className={`diff-row-delete diff-unified-row ${isFocused ? 'diff-row-focused' : ''}`}>
                                <td className="diff-ln">{r.left_line}</td>
                                <td className="diff-ln"></td>
                                <td className="diff-gutter">-</td>
                                <td>{renderInlineSpans(r.left_spans, r.left_text)}</td>
                              </tr>
                              <tr className="diff-row-insert diff-unified-row">
                                <td className="diff-ln"></td>
                                <td className="diff-ln">{r.right_line}</td>
                                <td className="diff-gutter">+</td>
                                <td>{renderInlineSpans(r.right_spans, r.right_text)}</td>
                              </tr>
                            </React.Fragment>
                          );
                        }
                        const sym = r.type === 'delete' ? '-' : r.type === 'insert' ? '+' : (r.type === 'moved_from' || r.type === 'moved_to') ? '⇄' : ' ';
                        const txt = r.type === 'insert' || r.type === 'moved_to' ? r.right_text : r.left_text;
                        return (
                          <tr
                            key={r.row_id}
                            ref={(el) => { if (el) rowRefs.current[r.row_id] = el; }}
                            className={`diff-row-${r.type} diff-unified-row ${isFocused ? 'diff-row-focused' : ''}`}
                          >
                            <td className="diff-ln">{r.left_line ?? ''}</td>
                            <td className="diff-ln">{r.right_line ?? ''}</td>
                            <td className="diff-gutter">{sym}</td>
                            <td>{txt}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* VIEW 3: SEMANTIC STRUCTURAL DIFF (JSONPath / XPath / Word Tables) */}
          {viewMode === 'semantic' && (
            <div className="paper-card" style={{ padding: 0, overflow: 'auto', maxHeight: '62vh' }}>
              {diffResult.semantic_changes && diffResult.semantic_changes.length > 0 ? (
                <table className="diff-view-table">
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

          {/* VIEW 4: VISUAL PDF PIXEL-DIFF OVERLAY & BEFORE/AFTER CURTAIN */}
          {viewMode === 'visual_pdf' && (
            <div className="paper-card" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {loadingVisual ? (
                <div style={{ padding: '48px', textAlign: 'center', fontFamily: 'Kalam, cursive', fontSize: '1.3rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
                  <RefreshCcw size={22} className="animate-spin" color="var(--accent-red)" />
                  {t('diff.visualLoading')}
                </div>
              ) : visualData && activeVisualPageObj ? (
                <>
                  {/* Page Selector Strip + Visual Sub-Mode Toggle */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      {visualData.pages.map((pg) => {
                        const isSel = pg.page_num === activeVisualPageObj.page_num;
                        const isDiff = pg.status !== 'identical';
                        return (
                          <button
                            key={pg.page_num}
                            type="button"
                            onClick={() => setSelectedVisualPage(pg.page_num)}
                            className={`diff-chip ${isSel ? 'active' : ''}`}
                            style={!isSel && isDiff ? { borderColor: 'var(--accent-red)', background: '#fff5f5' } : undefined}
                          >
                            {t('diff.visualPageLabel', { num: pg.page_num })}
                            {isDiff && <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: isSel ? '#fff9c4' : 'var(--accent-red)' }} />}
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <button type="button" onClick={() => setVisualSubMode('overlay')} className={`diff-chip ${visualSubMode === 'overlay' ? 'active' : ''}`}>
                        {t('diff.visualModeOverlay')}
                      </button>
                      <button type="button" onClick={() => setVisualSubMode('slider')} className={`diff-chip ${visualSubMode === 'slider' ? 'active' : ''}`}>
                        {t('diff.visualModeSlider')}
                      </button>
                      <button type="button" onClick={() => setVisualSubMode('side')} className={`diff-chip ${visualSubMode === 'side' ? 'active' : ''}`}>
                        {t('diff.visualModeSide')}
                      </button>
                    </div>
                  </div>

                  {/* Page Info Legend */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', background: '#fdfbf7', padding: '10px 14px', border: '1.5px solid var(--border-lead)', borderRadius: '8px', fontSize: '0.95rem' }}>
                    <div>
                      <strong style={{ fontFamily: 'Kalam, cursive', marginRight: '10px' }}>
                        {t('diff.visualPageLabel', { num: activeVisualPageObj.page_num })} — {t('diff.similarityLabel')}: {activeVisualPageObj.similarity_pct}%
                      </strong>
                      <span style={{ color: activeVisualPageObj.status === 'identical' ? '#166534' : 'var(--accent-red)', fontWeight: 700 }}>
                        {activeVisualPageObj.status === 'identical'
                          ? t('diff.visualIdentical')
                          : t('diff.visualRegions', { count: activeVisualPageObj.changed_regions })}
                      </span>
                    </div>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                      {t('diff.visualLegend')}
                    </span>
                  </div>

                  {/* Visual Stage */}
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'flex-start', background: '#e5e0d8', padding: '20px', borderRadius: '10px', border: '2px solid var(--border-lead)', overflow: 'auto' }}>
                    {visualSubMode === 'overlay' && (
                      <img
                        src={`${API_BASE}${activeVisualPageObj.overlay_url}`}
                        alt="Visual PDF Diff Overlay"
                        style={{ maxWidth: '100%', maxHeight: '68vh', border: '3px solid var(--border-lead)', boxShadow: '6px 6px 0px 0px #2d2d2d', background: '#ffffff' }}
                      />
                    )}

                    {visualSubMode === 'slider' && (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', width: '100%' }}>
                        <div style={{ width: '100%', maxWidth: '460px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <span className="stamp-badge" style={{ background: '#2d5da1', color: '#fff', fontSize: '0.75rem' }}>A</span>
                          <input
                            type="range"
                            min="0"
                            max="100"
                            value={curtainPos}
                            onChange={(e) => setCurtainPos(Number(e.target.value))}
                          />
                          <span className="stamp-badge" style={{ background: '#ff4d4d', color: '#fff', fontSize: '0.75rem' }}>B</span>
                        </div>
                        <div className="diff-curtain-wrap">
                          <img
                            src={`${API_BASE}${activeVisualPageObj.right_url}`}
                            alt="Modified PDF Page B"
                            style={{ display: 'block', maxHeight: '64vh', maxWidth: '100%' }}
                          />
                          <img
                            src={`${API_BASE}${activeVisualPageObj.left_url}`}
                            alt="Original PDF Page A"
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
                      </div>
                    )}

                    {visualSubMode === 'side' && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '18px', width: '100%' }}>
                        <div style={{ textAlign: 'center' }}>
                          <div className="stamp-badge" style={{ background: '#2d5da1', color: '#fff', marginBottom: '8px', fontSize: '0.8rem' }}>A: {diffResult.left.filename}</div>
                          <img src={`${API_BASE}${activeVisualPageObj.left_url}`} alt="Page A" style={{ maxWidth: '100%', border: '2.5px solid var(--border-lead)', boxShadow: '4px 4px 0 #2d2d2d', background: '#fff' }} />
                        </div>
                        <div style={{ textAlign: 'center' }}>
                          <div className="stamp-badge" style={{ background: '#ff4d4d', color: '#fff', marginBottom: '8px', fontSize: '0.8rem' }}>B: {diffResult.right.filename}</div>
                          <img src={`${API_BASE}${activeVisualPageObj.right_url}`} alt="Page B" style={{ maxWidth: '100%', border: '2.5px solid var(--border-lead)', boxShadow: '4px 4px 0 #2d2d2d', background: '#fff' }} />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}

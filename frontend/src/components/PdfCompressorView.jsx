import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  FolderOpen,
  Download,
  Trash2,
  Archive,
  AlertTriangle,
  CheckCircle2,
  RefreshCcw,
  Sparkles,
  Sliders,
  Upload,
  TrendingDown,
  Info,
  Target,
  Check,
  Loader2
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

export default function PdfCompressorView({ onShowModal, sessionAssignReq = null }) {
  const { t } = useLanguage();
  const { activeJob, isHeavyBusy, runHeavyJob, cancelActiveJob } = useJobs();
  const { refreshRecentFiles } = useWorkspaceFiles();

  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState({ pct: 0, text: '' });
  const [compressing, setCompressing] = useState(false);
  const [globalMode, setGlobalMode] = useState('drive_25mb');
  const [selectedFileId, setSelectedFileId] = useState(null);
  const [fileTargets, setFileTargets] = useState({}); // fileId -> string/number MB
  const [fallbackTargetInput, setFallbackTargetInput] = useState('20');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const compressorJob = activeJob?.tab === 'compressor' ? activeJob : null;
  const busyOtherTab = isHeavyBusy && !compressorJob;
  const busyTooltip = busyOtherTab ? t('jobs.busyTooltip', { title: activeJob?.title || '' }) : '';

  const syncFileSelectionAndTargets = (nextFiles) => {
    setFiles(nextFiles);
    if (!nextFiles || nextFiles.length === 0) {
      setSelectedFileId(null);
      return;
    }
    setSelectedFileId((prevId) => {
      if (prevId && nextFiles.some((f) => f.id === prevId)) return prevId;
      return nextFiles[0].id;
    });
    setFileTargets((prev) => {
      const copy = { ...prev };
      for (const f of nextFiles) {
        if (copy[f.id] === undefined) {
          const defVal =
            f.default_target_mb ??
            Number(
              Math.max(
                f.estimated_min_mb || 0.2,
                Math.min((f.original_size_mb || 1) * 0.95, (f.original_size_mb || 1) * 0.65)
              ).toFixed(1)
            );
          copy[f.id] = String(defVal);
        }
      }
      return copy;
    });
  };

  const fetchFiles = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/compress/files`);
      if (res.ok) {
        const data = await res.json();
        syncFileSelectionAndTargets(data.files || []);
      }
    } catch (err) {
      console.error('Error fetching compressor files:', err);
    }
  };

  useEffect(() => {
    fetchFiles();
  }, []);

  useEffect(() => {
    if (!sessionAssignReq?.seq || !sessionAssignReq?.paths?.length) return;
    const pdfPaths = sessionAssignReq.paths.filter((p) => /\.pdf$/i.test(p));
    if (pdfPaths.length > 0) {
      registerPathsWithProgress(pdfPaths);
    }
  }, [sessionAssignReq?.seq]);

  const activeFile = useMemo(() => {
    if (!files.length) return null;
    return files.find((f) => f.id === selectedFileId) || files[0];
  }, [files, selectedFileId]);

  const activeBounds = useMemo(() => {
    if (!activeFile) {
      return { minMb: 0.5, maxMb: 150.0, suggestedMb: 20.0 };
    }
    const maxOrig = Number(activeFile.original_size_mb || 1.0);
    const minFloor = Number(activeFile.estimated_min_mb || Math.max(0.15, maxOrig * 0.22));
    const safeMin = Number(Math.max(0.1, minFloor).toFixed(2));
    const safeMax = Number(Math.max(safeMin + 0.05, maxOrig).toFixed(2));
    const suggested = Number(
      (activeFile.default_target_mb ?? Math.max(safeMin, Math.min(safeMax * 0.95, maxOrig * 0.65))).toFixed(1)
    );
    return { minMb: safeMin, maxMb: safeMax, suggestedMb: suggested };
  }, [activeFile]);

  const currentTargetStr = activeFile ? (fileTargets[activeFile.id] ?? String(activeBounds.suggestedMb)) : fallbackTargetInput;
  const parsedTargetMb = parseFloat(currentTargetStr);
  const isTargetBelowMin = !Number.isNaN(parsedTargetMb) && parsedTargetMb < activeBounds.minMb;
  const isTargetAboveMax = Boolean(activeFile && !Number.isNaN(parsedTargetMb) && parsedTargetMb >= activeBounds.maxMb);
  const effectiveActiveTargetMb = Number.isNaN(parsedTargetMb)
    ? activeBounds.suggestedMb
    : Math.max(activeBounds.minMb, Math.min(parsedTargetMb, Number((activeBounds.maxMb * 0.99).toFixed(2))));

  const handleChangeActiveTarget = (valStr) => {
    if (activeFile) {
      setFileTargets((prev) => ({ ...prev, [activeFile.id]: valStr }));
    } else {
      setFallbackTargetInput(valStr);
    }
  };

  const handleApplyLimitToAll = () => {
    const cap = Number.isNaN(parsedTargetMb) ? activeBounds.suggestedMb : Math.max(0.1, parsedTargetMb);
    setFileTargets((prev) => {
      const next = { ...prev };
      for (const f of files) {
        const fMin = Number(f.estimated_min_mb || 0.15);
        const fMax = Number(((f.original_size_mb || 1) * 0.99).toFixed(2));
        const clamped = Number(Math.max(fMin, Math.min(cap, fMax)).toFixed(2));
        next[f.id] = String(clamped);
      }
      return next;
    });
  };

  const registerPathsWithProgress = async (filePaths) => {
    if (!filePaths || filePaths.length === 0) return;
    setLoading(true);
    try {
      const total = filePaths.length;
      if (total === 1) {
        const fname = filePaths[0].split(/[/\\]/).pop();
        setLoadingProgress({ pct: 45, text: `${t('compressor.analyzingProgress')} ${fname}...` });
        const res = await fetch(`${API_BASE}/api/compress/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ file_paths: filePaths })
        });
        if (res.ok) {
          const data = await res.json();
          syncFileSelectionAndTargets(data.files || []);
          if (data.newly_registered?.length > 0) {
            setSelectedFileId(data.newly_registered[data.newly_registered.length - 1].id);
          }
          refreshRecentFiles();
        }
        setLoadingProgress({ pct: 100, text: '' });
      } else {
        // Register in chunks of 2 so multi-file drops show smooth real-time progress bar
        let latestFiles = null;
        let lastNewId = null;
        const chunkSize = 2;
        for (let i = 0; i < total; i += chunkSize) {
          const slice = filePaths.slice(i, i + chunkSize);
          const pct = Math.round(((i + slice.length * 0.5) / total) * 100);
          const fname = slice[0].split(/[/\\]/).pop();
          setLoadingProgress({
            pct,
            text: `${t('compressor.analyzingProgress')} (${Math.min(total, i + slice.length)}/${total}): ${fname}`
          });
          const res = await fetch(`${API_BASE}/api/compress/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file_paths: slice })
          });
          if (res.ok) {
            const data = await res.json();
            latestFiles = data.files || [];
            if (data.newly_registered?.length > 0) {
              lastNewId = data.newly_registered[data.newly_registered.length - 1].id;
            }
          }
        }
        if (latestFiles) {
          syncFileSelectionAndTargets(latestFiles);
          if (lastNewId) setSelectedFileId(lastNewId);
          refreshRecentFiles();
        }
      }
    } catch (err) {
      console.error('Error registering PDF paths:', err);
    } finally {
      setLoading(false);
      setLoadingProgress({ pct: 0, text: '' });
    }
  };

  const registerOrUploadFiles = async (fileList) => {
    const arr = Array.from(fileList || []).filter((f) => f.name?.toLowerCase().endsWith('.pdf'));
    if (arr.length === 0) return;

    const filePaths = extractDroppedPaths(arr);
    if (filePaths.length === arr.length && filePaths.length > 0) {
      await registerPathsWithProgress(filePaths);
      return;
    }

    setLoading(true);
    setLoadingProgress({ pct: 40, text: `${t('compressor.analyzingProgress')} (${arr.length})...` });
    try {
      const formData = new FormData();
      arr.forEach((f) => formData.append('files', f));
      const res = await fetch(`${API_BASE}/api/compress/upload`, {
        method: 'POST',
        body: formData
      });
      if (res.ok) {
        const data = await res.json();
        syncFileSelectionAndTargets(data.files || []);
        refreshRecentFiles();
      }
    } catch (err) {
      console.error('Error uploading PDFs:', err);
    } finally {
      setLoading(false);
      setLoadingProgress({ pct: 0, text: '' });
    }
  };

  const handleSelectFiles = async () => {
    try {
      const paths = await pickNativeFiles({
        title: t('compressor.openPdfsBtn'),
        filters: [{ name: 'Documentos PDF', extensions: ['pdf'] }]
      });
      if (paths !== null) {
        if (paths.length > 0) {
          await registerPathsWithProgress(paths);
        }
        return;
      }
    } catch (err) {
      console.error('Error in native open dialog:', err);
      return;
    }

    document.getElementById('pdf-upload-input').click();
  };

  const handleWebFileInput = async (e) => {
    const selectedFiles = e.target.files;
    if (!selectedFiles || selectedFiles.length === 0) return;
    await registerOrUploadFiles(selectedFiles);
    e.target.value = '';
  };

  const handleDragOver = (e) => {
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

  const handleDrop = async (e) => {
    const sessionPaths = extractSessionDroppedPaths(e.dataTransfer);
    if (sessionPaths.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setIsDraggingFiles(false);
      const pdfOnly = sessionPaths.filter((p) => /\.pdf$/i.test(p));
      if (pdfOnly.length > 0) {
        await registerPathsWithProgress(pdfOnly);
      }
      return;
    }
    if (e.dataTransfer?.files?.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setIsDraggingFiles(false);
      await registerOrUploadFiles(e.dataTransfer.files);
    }
  };

  const buildSanitizedTargetsMap = (targetFileIds) => {
    const map = {};
    for (const fid of targetFileIds) {
      const fObj = files.find((f) => f.id === fid);
      if (!fObj) continue;
      const fMin = Number(fObj.estimated_min_mb || 0.15);
      const fMax = Number(((fObj.original_size_mb || 1) * 0.99).toFixed(2));
      const rawVal = parseFloat(fileTargets[fid]);
      const chosen = Number.isNaN(rawVal)
        ? (fObj.default_target_mb ?? Math.max(fMin, fMax * 0.65))
        : Math.max(fMin, Math.min(rawVal, fMax));
      map[fid] = Number(chosen.toFixed(2));
    }
    return map;
  };

  const handleCompress = async (targetFileIds, extraOptions = {}) => {
    if (!targetFileIds || targetFileIds.length === 0) return;
    const chosenMode = extraOptions.mode || globalMode;
    const perFileMap = chosenMode === 'target_mb' ? buildSanitizedTargetsMap(targetFileIds) : null;

    if (chosenMode === 'target_mb' && perFileMap) {
      // Reflect any floor clamping cleanly in UI inputs
      setFileTargets((prev) => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(perFileMap)) {
          next[k] = String(v);
        }
        return next;
      });
    }

    setCompressing(true);
    try {
      await runHeavyJob({
        startEndpoint: '/api/compress/start-job',
        payload: {
          file_ids: targetFileIds,
          mode: chosenMode,
          target_mb:
            chosenMode === 'target_mb'
              ? (extraOptions.target_mb ?? (perFileMap && targetFileIds.length === 1 ? perFileMap[targetFileIds[0]] : effectiveActiveTargetMb))
              : null,
          file_targets: perFileMap,
          step_down: Boolean(extraOptions.step_down)
        },
        onComplete: (data) => {
          const updatedFiles = data?.files || [];
          syncFileSelectionAndTargets(updatedFiles);
          const targetSet = new Set(targetFileIds);
          const anyDiagnosticOnly = updatedFiles.every(
            (f) => !targetSet.has(f.id) || f.diagnostic_code === 'lossless_already_optimal'
          );
          if (onShowModal && !anyDiagnosticOnly && !extraOptions.step_down) {
            onShowModal({
              title: t('compressor.successTitle'),
              message: t('compressor.successMsg', { count: targetFileIds.length })
            });
          }
        },
        onCancelled: async () => {
          await fetchFiles();
        },
        onConflict: (msg, runningJob) => {
          if (onShowModal) {
            onShowModal({
              title: t('jobs.busyTitle'),
              message: t('jobs.busyMsg', { title: runningJob?.title || msg })
            });
          }
        },
        onError: async (errMsg) => {
          await fetchFiles();
          if (onShowModal) {
            onShowModal({
              title: t('compressor.errorTitle'),
              message: errMsg || t('compressor.errorMsg')
            });
          }
        }
      });
    } finally {
      setCompressing(false);
    }
  };

  const handleDelete = async (fileId) => {
    try {
      const res = await fetch(`${API_BASE}/api/compress/files/${fileId}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        syncFileSelectionAndTargets(data.files || []);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDownloadSingle = async (file) => {
    const url = `/api/compress/download/${file.id}`;
    const filename = file.compressed_path ? `comprimido_${file.filename}` : file.filename;

    try {
      const result = await saveRemoteFile({
        sourceUrl: url,
        suggestedName: filename,
        mimeDescription: 'Documento PDF',
        mimeType: 'application/pdf',
        extensions: ['.pdf']
      });
      if (result.saved && result.path && onShowModal) {
        onShowModal({
          title: t('compressor.savedTitle'),
          message: t('compressor.savedMsg', { path: result.path }),
          savedPath: result.path
        });
      }
    } catch (err) {
      console.error('Error downloading file:', err);
    }
  };

  const handleDownloadZip = async () => {
    const processedFiles = files.filter((f) => f.status === 'compressed' && Boolean(f.compressed_path));
    if (processedFiles.length === 0) {
      if (onShowModal) {
        onShowModal({
          title: t('compressor.noFilesZipTitle'),
          message: t('compressor.noFilesZipMsg')
        });
      }
      return;
    }

    const fileIds = processedFiles.map((f) => f.id);
    const defaultZipName = 'Documentos_Drive_Comprimidos.zip';

    if (window.electronAPI?.saveFileDialog) {
      try {
        const chosenPath = await window.electronAPI.saveFileDialog(defaultZipName);
        if (!chosenPath) return;
        const res = await fetch(`${API_BASE}/api/compress/save-zip-to-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ file_ids: fileIds, target_path: chosenPath })
        });
        if (res.ok && onShowModal) {
          onShowModal({
            title: t('compressor.zipSavedTitle'),
            message: t('compressor.zipSavedMsg', { path: chosenPath }),
            savedPath: chosenPath
          });
        }
        return;
      } catch (err) {
        console.error('Error saving ZIP via native dialog:', err);
      }
    }

    try {
      const res = await fetch(`${API_BASE}/api/compress/download-zip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_ids: fileIds })
      });

      if (res.ok) {
        const blob = await res.blob();
        if ('showSaveFilePicker' in window) {
          try {
            const handle = await window.showSaveFilePicker({
              suggestedName: defaultZipName,
              types: [{ description: 'Archivo ZIP de Documentos PDF', accept: { 'application/zip': ['.zip'] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            return;
          } catch (pickerErr) {
            if (pickerErr.name === 'AbortError') return;
          }
        }

        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = defaultZipName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(downloadUrl);
      }
    } catch (err) {
      console.error('Error downloading ZIP:', err);
    }
  };

  const renderDiagnosticMessage = (file) => {
    const code = file.diagnostic_code;
    if (!code) return null;
    const p = file.diagnostic_params || {};
    let text = '';
    let tone = 'info';
    if (code === 'lossless_already_optimal') {
      text = t('compressor.diagLosslessOptimal', { img_pct: p.img_pct ?? 95 });
      tone = 'warn';
    } else if (code === 'target_met_lossless') {
      text = t('compressor.diagTargetMetLossless');
      tone = 'ok';
    } else if (code === 'target_clamped_to_floor') {
      text = t('compressor.diagTargetClamped', { min_mb: p.min_mb ?? file.estimated_min_mb });
      tone = 'info';
    } else if (code === 'target_floor_reached') {
      text = t('compressor.diagTargetFloorReached', { min_mb: p.min_mb ?? file.estimated_min_mb });
      tone = 'warn';
    } else {
      text = t('compressor.diagAlreadyCompact');
    }

    const bg = tone === 'warn' ? '#fffbeb' : tone === 'ok' ? '#f0fdf4' : '#eff6ff';
    const border = tone === 'warn' ? '#f59e0b' : tone === 'ok' ? '#16a34a' : 'var(--accent-blue)';
    const color = tone === 'warn' ? '#92400e' : tone === 'ok' ? '#166534' : '#1e3a8a';

    return (
      <div
        style={{
          marginTop: '10px',
          padding: '8px 12px',
          background: bg,
          border: `1.5px dashed ${border}`,
          borderRadius: '8px',
          color,
          fontSize: '0.96rem',
          fontFamily: 'Patrick Hand, cursive',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          width: '100%',
          boxSizing: 'border-box'
        }}
      >
        <Info size={16} style={{ flexShrink: 0 }} />
        <span>{text}</span>
      </div>
    );
  };

  const modeDescription = useMemo(() => {
    if (globalMode === 'target_mb') return t('compressor.modeDescTarget');
    if (globalMode === 'drive_25mb') return t('compressor.modeDescDrive');
    if (globalMode === 'medium') return t('compressor.modeDescMedium');
    if (globalMode === 'extreme') return t('compressor.modeDescExtreme');
    return t('compressor.modeDescLossless');
  }, [globalMode, t]);

  const totalOriginalMb = files.reduce((acc, f) => acc + (f.original_size_mb || 0), 0).toFixed(2);
  const totalFinalMb = files.reduce((acc, f) => acc + (f.compressed_size_mb ?? f.original_size_mb ?? 0), 0).toFixed(2);
  const exceedsCount = files.filter((f) => f.exceeds_drive_25mb && (!f.compressed_size_mb || f.compressed_size_mb > 25.0)).length;

  const quickTargetPills = [10, 25, 50, 95].filter((v) => v >= activeBounds.minMb && (!activeFile || v < activeBounds.maxMb));
  const compressedReadyFiles = useMemo(
    () => files.filter((f) => f.status === 'compressed' && Boolean(f.compressed_path)),
    [files]
  );

  return (
    <div
      style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%', overflowY: 'auto', padding: '22px 34px', background: 'var(--bg-paper)', position: 'relative', boxSizing: 'border-box', gap: '14px' }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFiles && (
        <div className="dropzone-overlay">
          <div className="dropzone-box">
            <Upload size={48} color="var(--accent-red)" />
            <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.8rem', margin: 0 }}>
              {t('compressor.dropOverlay')}
            </h3>
          </div>
        </div>
      )}

      <input
        id="pdf-upload-input"
        type="file"
        multiple
        accept=".pdf"
        style={{ display: 'none' }}
        onChange={handleWebFileInput}
      />

      {/* Top Banner Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <h2 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.95rem', fontWeight: 700, margin: '0 0 2px 0', color: 'var(--text-primary)' }}>
            {t('compressor.title')}
          </h2>
          <p style={{ margin: 0, fontSize: '1.12rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive' }}>
            {t('compressor.subTitle')}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <button
            onClick={handleSelectFiles}
            disabled={loading}
            className="btn btn-amber"
            style={{ padding: '10px 22px', fontSize: '1.12rem', fontFamily: 'Kalam, cursive', fontWeight: 700, transform: 'rotate(0.5deg)' }}
          >
            <FolderOpen size={20} />
            {t('tools.selectPdfBtn')}
          </button>
        </div>
      </div>

      {/* Fast Analysis / Registration Progress Bar */}
      {loading && (
        <div
          className="paper-card"
          style={{
            padding: '12px 16px',
            background: '#fffdf5',
            border: '2px solid var(--accent-blue)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.02rem' }}>
            <Loader2 size={17} className="animate-spin" color="var(--accent-blue)" />
            <span>{loadingProgress.text || t('compressor.analyzingProgress')}</span>
          </div>
          <div style={{ width: '100%', height: '8px', background: '#e5e0d8', borderRadius: '999px', border: '1.5px solid var(--border-lead)', overflow: 'hidden' }}>
            <div style={{ width: `${Math.max(15, loadingProgress.pct)}%`, height: '100%', background: 'var(--accent-blue)', transition: 'width 0.2s ease' }} />
          </div>
        </div>
      )}

      {/* Profile Selector, Per-File Target MB Controller & Metrics Bar */}
      <div className="paper-card" style={{ padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', flex: 1, minWidth: '300px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <Sliders size={20} color="var(--accent-red)" />
              <span style={{ fontSize: '1.08rem', fontWeight: 700, fontFamily: 'Kalam, cursive' }}>{t('compressor.modeLabel')}:</span>
              <SketchSelect
                value={globalMode}
                onChange={(val) => setGlobalMode(val)}
                minWidth="340px"
                options={[
                  { value: 'target_mb', label: t('compressor.modeTarget') },
                  { value: 'drive_25mb', label: t('compressor.modeDrive') },
                  { value: 'medium', label: t('compressor.modeMedium') },
                  { value: 'extreme', label: t('compressor.modeExtreme') },
                  { value: 'lossless', label: t('compressor.modeLossless') }
                ]}
              />
            </div>
            <span style={{ fontSize: '0.95rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive', paddingLeft: '32px' }}>
              {modeDescription}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '20px', fontFamily: 'Patrick Hand, cursive', flexWrap: 'wrap' }}>
            <div>
              <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)', display: 'block' }}>{t('compressor.totalOriginal')}</span>
              <strong style={{ fontSize: '1.22rem', color: 'var(--text-primary)', fontFamily: 'Kalam, cursive' }}>{totalOriginalMb} MB</strong>
            </div>
            <div>
              <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)', display: 'block' }}>{t('compressor.totalFinal')}</span>
              <strong style={{ fontSize: '1.22rem', color: 'var(--accent-blue)', fontFamily: 'Kalam, cursive' }}>{totalFinalMb} MB</strong>
            </div>
            <div>
              <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)', display: 'block' }}>{t('compressor.driveAlert')}</span>
              <strong style={{ fontSize: '1.22rem', color: exceedsCount > 0 ? 'var(--accent-red)' : 'var(--accent-green)', fontFamily: 'Kalam, cursive' }}>
                {exceedsCount} {exceedsCount === 1 ? t('compressor.docsExceedSingular') : t('compressor.docsExceedPlural')}
              </strong>
            </div>
            {files.length > 0 && (
              <button
                onClick={() => handleCompress(files.map((f) => f.id))}
                disabled={compressing || isHeavyBusy}
                title={busyTooltip}
                className="btn btn-primary"
                style={{ padding: '10px 20px', fontSize: '1.08rem', background: 'var(--accent-red)', color: '#ffffff', fontFamily: 'Kalam, cursive', fontWeight: 700 }}
              >
                {compressing ? (
                  <>
                    <RefreshCcw size={18} className="animate-spin" /> {t('compressor.compressingBtn')}
                  </>
                ) : (
                  <>
                    <Sparkles size={18} /> {t('compressor.compressBtn')} ({files.length})
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Target MB Interactive Rate-Control Panel (Explicitly bound to Selected File + Apply-to-All option!) */}
        {globalMode === 'target_mb' && (
          <div
            style={{
              padding: '13px 16px',
              background: '#fdfbf7',
              border: '2px solid var(--accent-blue)',
              borderRadius: 'var(--wobbly-sm)',
              display: 'flex',
              flexDirection: 'column',
              gap: '9px'
            }}
          >
            {/* Clear indicator of WHICH file the slider is editing */}
            {activeFile && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className="stamp-badge" style={{ background: 'var(--accent-blue)', color: '#fff', fontSize: '0.78rem', padding: '2px 9px' }}>
                    <Target size={13} /> {t('compressor.editingFileTarget')}
                  </span>
                  <strong style={{ fontFamily: 'Kalam, cursive', fontSize: '1.1rem', color: 'var(--text-primary)' }}>
                    {activeFile.filename}
                  </strong>
                  {files.length > 1 && (
                    <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '0.92rem', color: 'var(--text-secondary)' }}>
                      — {t('compressor.clickCardToSwitchHint')}
                    </span>
                  )}
                </div>

                {files.length > 1 && (
                  <button
                    type="button"
                    onClick={handleApplyLimitToAll}
                    className="btn btn-secondary"
                    style={{ padding: '4px 12px', fontSize: '0.9rem', background: '#ffffff', fontWeight: 700 }}
                  >
                    <Check size={14} color="var(--accent-green)" />
                    <span>{t('compressor.applyLimitAllBtn', { val: effectiveActiveTargetMb, count: files.length })}</span>
                  </button>
                )}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.06rem' }}>
                  {t('compressor.targetInputLabel')}
                </label>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="number"
                    min={activeBounds.minMb}
                    max={activeBounds.maxMb}
                    step="0.5"
                    value={currentTargetStr}
                    onChange={(e) => handleChangeActiveTarget(e.target.value)}
                    style={{
                      width: '96px',
                      padding: '5px 10px',
                      fontSize: '1.12rem',
                      fontFamily: 'Kalam, cursive',
                      fontWeight: 700,
                      border: '2.5px solid var(--border-lead)',
                      borderRadius: 'var(--wobbly-sm)',
                      background: '#ffffff',
                      textAlign: 'right'
                    }}
                  />
                  <span style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.08rem' }}>MB</span>
                </div>

                {quickTargetPills.length > 0 && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: '4px', flexWrap: 'wrap' }}>
                    {quickTargetPills.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleChangeActiveTarget(String(preset))}
                        className="btn btn-secondary"
                        style={{
                          padding: '2px 10px',
                          fontSize: '0.88rem',
                          background: Number(currentTargetStr) === preset ? 'var(--bg-postit)' : '#ffffff',
                          fontWeight: 700
                        }}
                      >
                        &lt; {preset} MB
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '0.98rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                {t('compressor.targetBoundsHint', { min: activeBounds.minMb, max: activeBounds.maxMb })}
              </span>
            </div>

            {activeFile && activeBounds.maxMb > activeBounds.minMb + 0.15 && (
              <input
                type="range"
                min={activeBounds.minMb}
                max={Number((activeBounds.maxMb * 0.99).toFixed(2))}
                step={activeBounds.maxMb > 30 ? '0.5' : '0.1'}
                value={effectiveActiveTargetMb}
                onChange={(e) => handleChangeActiveTarget(e.target.value)}
                style={{ width: '100%' }}
              />
            )}

            {isTargetBelowMin && (
              <div style={{ color: '#b45309', background: '#fffbeb', border: '1.5px dashed #f59e0b', borderRadius: '6px', padding: '5px 10px', fontSize: '0.94rem', fontFamily: 'Patrick Hand, cursive', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={15} />
                <span>{t('compressor.targetBelowMinWarn', { val: currentTargetStr || 0, min: activeBounds.minMb })}</span>
              </div>
            )}

            {isTargetAboveMax && (
              <div style={{ color: 'var(--accent-red)', background: '#fef2f2', border: '1.5px dashed var(--accent-red)', borderRadius: '6px', padding: '5px 10px', fontSize: '0.94rem', fontFamily: 'Patrick Hand, cursive', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={15} />
                <span>{t('compressor.targetAboveMaxWarn', { max: activeBounds.maxMb })}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {compressorJob && (
        <ProgressBarCard job={compressorJob} onCancel={cancelActiveJob} />
      )}

      {/* Files Grid / Table */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '14px', paddingBottom: '32px' }}>
        {files.length === 0 ? (
          <div className="postit-card" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '50px', transform: 'rotate(-0.4deg)' }}>
            <div className="tape-decoration" />
            <FileText size={54} color="var(--accent-red)" style={{ marginBottom: '14px' }} />
            <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.55rem', color: 'var(--text-primary)', margin: '0 0 8px 0' }}>
              {t('compressor.emptyTitle')}
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '1.12rem', maxWidth: '460px', textAlign: 'center', margin: '0 0 14px 0', fontFamily: 'Patrick Hand, cursive' }}>
              {t('compressor.emptyDesc')}
            </p>
            <p style={{ color: 'var(--accent-blue)', fontSize: '1rem', margin: '0 0 22px 0', fontFamily: 'Patrick Hand, cursive', fontWeight: 600 }}>
              ✨ {t('compressor.dropZone')}
            </p>
            <button onClick={handleSelectFiles} className="btn btn-secondary" style={{ padding: '11px 24px' }}>
              <FolderOpen size={18} /> {t('compressor.openPdfsBtn')}
            </button>
          </div>
        ) : (
          files.map((file) => {
            const isSelected = activeFile?.id === file.id;
            const isCompressed = file.status === 'compressed' && file.compressed_size_mb != null;
            const hasCompressedOutput = isCompressed && Boolean(file.compressed_path);
            const currentMb = isCompressed ? file.compressed_size_mb : file.original_size_mb;
            const exceeds = currentMb > 25.0;
            const reductionPct =
              isCompressed && file.original_size_bytes > 0
                ? Math.max(0, Math.round((1 - file.compressed_size_bytes / file.original_size_bytes) * 100))
                : 0;
            const step = file.compression_step || 0;
            const maxSteps = file.max_compression_steps || 4;
            const canStepDown =
              isCompressed &&
              step >= 1 &&
              step < maxSteps &&
              currentMb > (file.estimated_min_mb || 0.2) * 1.06;
            const cardTargetVal = fileTargets[file.id] ?? String(file.default_target_mb || '');

            return (
              <div
                key={file.id}
                onClick={() => setSelectedFileId(file.id)}
                className="paper-card"
                style={{
                  padding: '15px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  cursor: globalMode === 'target_mb' ? 'pointer' : 'default',
                  border: isSelected && globalMode === 'target_mb' ? '3px solid var(--accent-blue)' : '2px solid var(--border-lead)',
                  background: isSelected && globalMode === 'target_mb' ? '#f8fbff' : '#ffffff',
                  transition: 'border-color 0.15s ease, background 0.15s ease'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '14px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1, minWidth: '240px' }}>
                    <div
                      style={{
                        width: '44px',
                        height: '44px',
                        borderRadius: 'var(--wobbly-sm)',
                        background: isSelected && globalMode === 'target_mb' ? '#dbeafe' : 'var(--bg-muted)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        border: '2px solid var(--border-lead)'
                      }}
                    >
                      <FileText size={23} color={isSelected && globalMode === 'target_mb' ? 'var(--accent-blue)' : 'var(--accent-red)'} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <h4 style={{ margin: 0, fontSize: '1.18rem', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'Kalam, cursive' }}>
                          {file.filename}
                        </h4>
                        {isSelected && globalMode === 'target_mb' && files.length > 1 && (
                          <span style={{ background: 'var(--accent-blue)', color: '#fff', fontSize: '0.72rem', fontFamily: 'Kalam, cursive', fontWeight: 700, padding: '1px 7px', borderRadius: '999px' }}>
                            {t('compressor.selectedForSliderBadge')}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.98rem', fontFamily: 'Patrick Hand, cursive', flexWrap: 'wrap', marginTop: '3px' }}>
                        {file.page_count > 0 && (
                          <span style={{ background: '#ffffff', padding: '1px 8px', borderRadius: '4px', border: '1px solid var(--border-lead)', fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.86rem' }}>
                            {t('tools.pagesTotal', { count: file.page_count })}
                          </span>
                        )}
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {t('compressor.originalWeight')} <strong>{file.original_size_mb} MB</strong>
                        </span>
                        {file.estimated_min_mb > 0 && (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                            ({t('compressor.minFloorBadge', { min: file.estimated_min_mb })})
                          </span>
                        )}
                        {isCompressed && (
                          reductionPct > 0 ? (
                            <span style={{ color: 'var(--accent-blue)', fontWeight: 700 }}>
                              {t('compressor.reducedWeight')} {file.compressed_size_mb} MB (-{reductionPct}% {t('compressor.reducedWord')})
                            </span>
                          ) : (
                            <span style={{ color: '#92400e', fontWeight: 700 }}>
                              {t('compressor.keptOriginalBadge')}
                            </span>
                          )
                        )}
                        {step > 0 && (
                          <span style={{ background: '#eff6ff', color: 'var(--accent-blue)', border: '1px solid var(--accent-blue)', borderRadius: '4px', padding: '1px 7px', fontSize: '0.8rem', fontWeight: 700 }}>
                            {t('compressor.stepBadge', { step, max: maxSteps })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Per-File Target Pill + Status Badges + Individual Actions */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    {globalMode === 'target_mb' && (
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedFileId(file.id);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          background: '#fffdf5',
                          border: '2px solid var(--accent-blue)',
                          borderRadius: '8px',
                          padding: '3px 9px',
                          fontFamily: 'Kalam, cursive',
                          fontSize: '0.92rem',
                          fontWeight: 700
                        }}
                        title={t('compressor.perFileTargetTooltip')}
                      >
                        <Target size={14} color="var(--accent-blue)" />
                        <span>{t('compressor.perFileTargetShort')}:</span>
                        <input
                          type="number"
                          min={file.estimated_min_mb || 0.1}
                          max={file.original_size_mb}
                          step="0.5"
                          value={cardTargetVal}
                          onFocus={() => setSelectedFileId(file.id)}
                          onChange={(e) => {
                            const v = e.target.value;
                            setSelectedFileId(file.id);
                            setFileTargets((prev) => ({ ...prev, [file.id]: v }));
                          }}
                          style={{
                            width: '66px',
                            padding: '2px 5px',
                            border: '1.5px solid var(--border-lead)',
                            borderRadius: '5px',
                            fontFamily: 'Kalam, cursive',
                            fontWeight: 700,
                            fontSize: '0.95rem',
                            textAlign: 'right',
                            background: '#ffffff'
                          }}
                        />
                        <span>MB</span>
                      </div>
                    )}

                    {exceeds ? (
                      <span className="stamp-badge" style={{ background: 'rgba(255, 77, 77, 0.15)', color: 'var(--accent-red)', fontSize: '0.8rem' }}>
                        <AlertTriangle size={14} /> {t('compressor.badgeExceeds')}
                      </span>
                    ) : (
                      <span className="stamp-badge" style={{ background: 'rgba(22, 163, 74, 0.15)', color: 'var(--accent-green)', fontSize: '0.8rem' }}>
                        <CheckCircle2 size={14} /> {t('compressor.badgeOk')}
                      </span>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => handleCompress([file.id])}
                        disabled={compressing || isHeavyBusy}
                        className="btn btn-secondary"
                        style={{ padding: '6px 13px', fontSize: '0.93rem' }}
                        title={busyTooltip || t('compressor.compressBtn')}
                      >
                        <Sparkles size={15} /> {t('compressor.compressBtn')}
                      </button>

                      {canStepDown && (
                        <button
                          onClick={() => handleCompress([file.id], { step_down: true })}
                          disabled={compressing || isHeavyBusy}
                          className="btn btn-amber"
                          style={{ padding: '6px 13px', fontSize: '0.93rem', fontWeight: 700 }}
                          title={busyTooltip || t('compressor.stepDownTooltip', { next: step + 1, max: maxSteps })}
                        >
                          <TrendingDown size={15} /> {t('compressor.stepDownBtn')}
                        </button>
                      )}

                      {hasCompressedOutput && (
                        <>
                          <button
                            onClick={() => handleDownloadSingle(file)}
                            className="btn btn-secondary"
                            style={{ padding: '6px 13px', fontSize: '0.93rem', background: '#f0fdf4', borderColor: 'var(--accent-green)' }}
                            title={t('compressor.downloadBtn')}
                          >
                            <Download size={15} color="var(--accent-green)" /> {t('compressor.downloadBtn')}
                          </button>

                          <ShareOutputMenu
                            sourceUrl={`/api/compress/download/${file.id}`}
                            suggestedName={`comprimido_${file.filename}`}
                            onNotify={onShowModal}
                            compact
                          />
                        </>
                      )}

                      <button
                        onClick={() => handleDelete(file.id)}
                        className="btn btn-secondary"
                        style={{ padding: '6px 10px', color: 'var(--accent-red)' }}
                        title={t('compressor.deleteBtn')}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                </div>

                {renderDiagnosticMessage(file)}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom ZIP Action Bar — ONLY appears once at least 1 PDF has actually been compressed */}
      {compressedReadyFiles.length > 0 && (
        <div className="postit-card" style={{ padding: '15px 22px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <Archive size={26} color="var(--accent-blue)" />
            <div>
              <strong style={{ fontSize: '1.2rem', display: 'block', color: 'var(--text-primary)', fontFamily: 'Kalam, cursive' }}>
                {t('compressor.zipTitle')}
              </strong>
              <span style={{ fontSize: '0.96rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive' }}>
                {t('compressor.zipDesc')}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <ShareOutputMenu
              compressZipIds={compressedReadyFiles.map((f) => f.id)}
              suggestedName="Documentos_Drive_Comprimidos.zip"
              onNotify={onShowModal}
            />

            <button
              onClick={handleDownloadZip}
              className="btn btn-primary"
              style={{ padding: '11px 24px', fontSize: '1.15rem', fontFamily: 'Kalam, cursive', fontWeight: 700, background: 'var(--accent-red)', color: '#ffffff', boxShadow: '4px 4px 0px 0px #2d2d2d' }}
            >
              <Archive size={19} />
              {t('compressor.downloadZipBtn', { count: compressedReadyFiles.length, label: compressedReadyFiles.length === 1 ? 'doc' : 'docs' })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

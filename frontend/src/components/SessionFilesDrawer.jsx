import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Paperclip, FileText, GripVertical, Check, Trash2, X, Cpu, ArrowDownToLine } from 'lucide-react';
import { useWorkspaceFiles } from '../context/WorkspaceFilesContext';
import { useLanguage } from '../i18n/LanguageContext';
import { SESSION_DRAG_MIME } from '../utils/fileActions';

/**
 * Hover-triggered Stationery Folder Drawer ("Archivos en mi Sesión").
 * - Renders its floating panel via React Portal (document.body, position: fixed, zIndex: 2400)
 *   so NO toolbar, sticky table header, or sub-panel in Doc Diff, PDF Tools, Drive, or Scanner
 *   can ever overlap or clip it.
 * - Supports selecting 1 or multiple cached files and dragging them directly onto ANY dropzone.
 */
export default function SessionFilesDrawer({
  activeTab,
  onSendToActiveTab = null
}) {
  const { recentFiles, cacheInfo, removeWorkspaceFile, clearWorkspaceFiles } = useWorkspaceFiles();
  const { t } = useLanguage();

  const [isOpen, setIsOpen] = useState(false);
  const [selectedTokens, setSelectedTokens] = useState([]);
  const [isDraggingOut, setIsDraggingOut] = useState(false);
  const [anchorPos, setAnchorPos] = useState({ top: 64, right: 20 });

  const triggerRef = useRef(null);
  const drawerRef = useRef(null);
  const closeTimerRef = useRef(null);

  const validFiles = useMemo(() => (recentFiles || []).filter((f) => Boolean(f?.path)), [recentFiles]);
  const selectedSet = useMemo(() => new Set(selectedTokens), [selectedTokens]);
  const activeSelectedFiles = useMemo(
    () => validFiles.filter((f) => selectedSet.has(f.token)),
    [validFiles, selectedSet]
  );

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const rightOffset = Math.max(12, window.innerWidth - rect.right);
    const topOffset = Math.min(window.innerHeight - 120, rect.bottom + 8);
    setAnchorPos({ top: topOffset, right: rightOffset });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const handleOutsideClick = (e) => {
      if (
        triggerRef.current &&
        !triggerRef.current.contains(e.target) &&
        drawerRef.current &&
        !drawerRef.current.contains(e.target)
      ) {
        setIsOpen(false);
      }
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (validFiles.length === 0) return null;

  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    cancelClose();
    updatePosition();
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    if (isDraggingOut) return;
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 250);
  };

  const toggleToken = (token) => {
    setSelectedTokens((prev) =>
      prev.includes(token) ? prev.filter((item) => item !== token) : [...prev, token]
    );
  };

  const handleSelectAll = () => {
    if (activeSelectedFiles.length === validFiles.length) {
      setSelectedTokens([]);
    } else {
      setSelectedTokens(validFiles.map((f) => f.token));
    }
  };

  const handleDragStart = (e, file) => {
    const draggingBatch = selectedSet.has(file.token) && activeSelectedFiles.length > 0
      ? activeSelectedFiles
      : [file];
    const paths = draggingBatch.map((f) => f.path).filter(Boolean);

    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(SESSION_DRAG_MIME, JSON.stringify(paths));
    e.dataTransfer.setData('text/plain', paths.join('\n'));

    // Defer hiding the drawer by 1 frame so Chromium captures the drag ghost cleanly first
    requestAnimationFrame(() => {
      setIsDraggingOut(true);
    });
  };

  const handleDragEnd = () => {
    setIsDraggingOut(false);
    setIsOpen(false);
  };

  const maxFiles = cacheInfo?.max_files || 20;
  const maxRamMb = cacheInfo?.max_ram_mb || 128;
  const usedRamMb = cacheInfo?.ram_used_mb ?? 0;
  const ramGb = cacheInfo?.system_ram_gb || 16;
  const fillPct = Math.min(100, Math.round((validFiles.length / Math.max(1, maxFiles)) * 100));

  const floatingDrawer = isOpen
    ? createPortal(
        <div
          ref={drawerRef}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          style={{
            position: 'fixed',
            top: `${anchorPos.top}px`,
            right: `${anchorPos.right}px`,
            width: '395px',
            maxWidth: 'calc(100vw - 24px)',
            background: '#fffef9',
            border: '2.5px solid var(--border-lead)',
            borderRadius: 'var(--wobbly-md)',
            boxShadow: '7px 7px 0px 0px rgba(45, 45, 45, 0.92)',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            zIndex: 2400,
            opacity: isDraggingOut ? 0.14 : 1,
            pointerEvents: isDraggingOut ? 'none' : 'auto',
            transition: 'opacity 0.15s ease'
          }}
        >
          {/* Drawer Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <div>
              <div style={{ fontFamily: 'Kalam, cursive', fontWeight: 700, fontSize: '1.12rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Paperclip size={16} color="var(--accent-red)" />
                <span>{t('workspace.trayTitle')}</span>
              </div>
              <div style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                {t('workspace.trayDragHint')}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsOpen(false)}
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: 'var(--text-secondary)' }}
              title={t('modal.close')}
            >
              <X size={17} />
            </button>
          </div>

          {/* Selection & Quick-Send Controls */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', paddingBottom: '4px', borderBottom: '1.5px dashed #d5cfc3' }}>
            <button
              type="button"
              onClick={handleSelectAll}
              className="diff-chip"
              style={{ padding: '2px 9px', fontSize: '0.84rem' }}
            >
              {activeSelectedFiles.length === validFiles.length
                ? t('grid.deselectAll')
                : `${t('grid.selectAll')} (${validFiles.length})`}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {activeSelectedFiles.length > 0 && onSendToActiveTab && (
                <button
                  type="button"
                  onClick={() => {
                    onSendToActiveTab(activeSelectedFiles.map((f) => f.path));
                    setIsOpen(false);
                  }}
                  className="btn btn-amber"
                  style={{ padding: '2px 10px', fontSize: '0.84rem', fontWeight: 700 }}
                >
                  <ArrowDownToLine size={13} />
                  <span>{t('workspace.sendSelectedBtn', { count: activeSelectedFiles.length })}</span>
                </button>
              )}

              <button
                type="button"
                onClick={clearWorkspaceFiles}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--accent-red)',
                  fontFamily: 'Patrick Hand, cursive',
                  fontSize: '0.86rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  padding: '2px 6px'
                }}
                title={t('workspace.clearTrayBtn')}
              >
                {t('workspace.clearTrayBtn')}
              </button>
            </div>
          </div>

          {/* Scrollable Draggable Session File Cards */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '7px', maxHeight: '295px', overflowY: 'auto', paddingRight: '4px' }}>
            {validFiles.map((file) => {
              const isChecked = selectedSet.has(file.token);
              return (
                <div
                  key={file.token || file.path}
                  draggable
                  onDragStart={(e) => handleDragStart(e, file)}
                  onDragEnd={handleDragEnd}
                  onClick={() => toggleToken(file.token)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '7px 10px',
                    background: isChecked ? '#fff9c4' : '#ffffff',
                    border: isChecked ? '2px solid var(--accent-blue)' : '1.8px solid var(--border-lead)',
                    borderRadius: '10px',
                    boxShadow: isChecked ? '2px 2px 0px 0px var(--accent-blue)' : '2px 2px 0px 0px #2d2d2d',
                    cursor: 'grab',
                    userSelect: 'none',
                    transition: 'background 0.12s ease, transform 0.12s ease'
                  }}
                  title={t('workspace.dragRowTooltip', { name: file.filename })}
                >
                  <GripVertical size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />

                  <div
                    className={`wobbly-checkbox ${isChecked ? 'checked' : ''}`}
                    style={{ width: '20px', height: '20px', flexShrink: 0 }}
                  >
                    {isChecked && <Check size={13} strokeWidth={3.5} color="#ffffff" />}
                  </div>

                  <FileText size={16} color="var(--accent-red)" style={{ flexShrink: 0 }} />

                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <span
                      style={{
                        fontFamily: 'Kalam, cursive',
                        fontWeight: 700,
                        fontSize: '0.96rem',
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {file.filename}
                    </span>
                    <span style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      {file.size_mb} MB{file.page_count ? ` · ${file.page_count} págs.` : ''} · .{file.ext || 'file'}
                    </span>
                  </div>

                  {activeTab === 'diff' && onSendToActiveTab ? (
                    <div style={{ display: 'inline-flex', gap: '4px', flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => {
                          onSendToActiveTab([file.path], 'left');
                          setIsOpen(false);
                        }}
                        style={{
                          background: 'var(--accent-red)',
                          color: '#fff',
                          border: '1.5px solid var(--border-lead)',
                          borderRadius: '5px',
                          padding: '1px 6px',
                          fontSize: '0.74rem',
                          fontFamily: 'Kalam, cursive',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                        title={t('workspace.useAsLeft')}
                      >
                        A
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSendToActiveTab([file.path], 'right');
                          setIsOpen(false);
                        }}
                        style={{
                          background: 'var(--accent-green)',
                          color: '#fff',
                          border: '1.5px solid var(--border-lead)',
                          borderRadius: '5px',
                          padding: '1px 6px',
                          fontSize: '0.74rem',
                          fontFamily: 'Kalam, cursive',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                        title={t('workspace.useAsRight')}
                      >
                        B
                      </button>
                    </div>
                  ) : (
                    onSendToActiveTab && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSendToActiveTab([file.path]);
                          setIsOpen(false);
                        }}
                        style={{
                          background: '#f4f1ea',
                          color: 'var(--text-primary)',
                          border: '1.5px solid var(--border-lead)',
                          borderRadius: '6px',
                          padding: '1px 7px',
                          fontSize: '0.76rem',
                          fontFamily: 'Kalam, cursive',
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0
                        }}
                        title={t('workspace.useHereShortTooltip')}
                      >
                        {t('workspace.useHereShort')}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeWorkspaceFile(file.token);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--text-muted)',
                      padding: '2px',
                      flexShrink: 0
                    }}
                    title={t('compressor.deleteBtn')}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Hardware-Normalized Cache Meter Footer */}
          <div
            style={{
              marginTop: '2px',
              padding: '7px 10px',
              background: '#f6f3ec',
              border: '1.5px solid #d5cfc3',
              borderRadius: '8px',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              fontFamily: 'Patrick Hand, cursive',
              fontSize: '0.82rem',
              color: 'var(--text-secondary)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 700, color: 'var(--text-primary)' }}>
                <Cpu size={13} color="var(--accent-blue)" />
                {t('workspace.cacheMeterLabel', { ram: ramGb })}
              </span>
              <span>
                {validFiles.length}/{maxFiles} · {usedRamMb}/{maxRamMb} MB
              </span>
            </div>
            <div style={{ width: '100%', height: '5px', background: '#e2ddd3', borderRadius: '999px', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.max(5, fillPct)}%`,
                  height: '100%',
                  background: fillPct > 85 ? '#f59e0b' : 'var(--accent-blue)',
                  transition: 'width 0.2s ease'
                }}
              />
            </div>
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <div
      ref={triggerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center'
      }}
    >
      <button
        type="button"
        onClick={() => {
          updatePosition();
          setIsOpen((v) => !v);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '7px',
          padding: '4px 12px',
          background: isOpen ? '#fff9c4' : '#fffdf5',
          color: 'var(--text-primary)',
          border: '2px solid var(--border-lead)',
          borderRadius: 'var(--wobbly-pill)',
          boxShadow: '2px 2px 0px 0px #2d2d2d',
          fontFamily: 'Kalam, cursive',
          fontWeight: 700,
          fontSize: '0.94rem',
          cursor: 'pointer',
          transition: 'all 0.14s ease'
        }}
        title={t('workspace.hoverTrayTooltip')}
      >
        <Paperclip size={15} color="var(--accent-red)" />
        <span>{t('workspace.trayBtnLabel')}</span>
        <span
          style={{
            background: 'var(--accent-blue)',
            color: '#ffffff',
            borderRadius: '999px',
            padding: '0 7px',
            fontSize: '0.76rem',
            lineHeight: 1.45
          }}
        >
          {validFiles.length}/{maxFiles}
        </span>
      </button>

      {floatingDrawer}
    </div>
  );
}

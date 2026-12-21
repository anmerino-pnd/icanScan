import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Cloud, Mail, ChevronDown, HardDrive, ExternalLink, Check, Loader2, Send } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { API_BASE } from '../utils/api';

let cachedDriveInfo = null;
let driveInfoPromise = null;

function fetchDriveInfoCached() {
  if (cachedDriveInfo) return Promise.resolve(cachedDriveInfo);
  if (!driveInfoPromise) {
    driveInfoPromise = fetch(`${API_BASE}/api/share/drive-info`)
      .then((r) => (r.ok ? r.json() : { detected: false, primary_folder: null }))
      .then((data) => {
        cachedDriveInfo = data;
        return data;
      })
      .catch(() => ({ detected: false, primary_folder: null }));
  }
  return driveInfoPromise;
}

function openExternalUrl(url) {
  if (!url) return;
  if (window.electronAPI?.openExternal) {
    window.electronAPI.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Reusable zero-credential Google Drive & Multi-Client Email sharing popover.
 * Renders its menu via React Portal (document.body, position: fixed, zIndex: 2500) so sibling
 * cards in Drive Compressor / PDF Tools or rotated post-it modals never overlap or clip it.
 */
export default function ShareOutputMenu({
  filePath = null,
  sourceUrl = null,
  compressZipIds = null,
  suggestedName = 'Documento.pdf',
  onNotify = null,
  compact = false,
  buttonStyle = {}
}) {
  const { t } = useLanguage();
  const [isOpen, setIsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({});
  const [driveInfo, setDriveInfo] = useState(cachedDriveInfo || { detected: false, primary_folder: null });
  const [busyAction, setBusyAction] = useState('');
  const [feedbackToast, setFeedbackToast] = useState('');
  const wrapRef = useRef(null);
  const menuRef = useRef(null);

  const updateMenuPosition = useCallback(() => {
    if (!wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const openUpward = window.innerHeight - rect.bottom < 300 && rect.top > 300;
    const rightOffset = Math.max(10, window.innerWidth - rect.right);
    setMenuPos({
      right: `${rightOffset}px`,
      top: openUpward ? 'auto' : `${rect.bottom + 7}px`,
      bottom: openUpward ? `${window.innerHeight - rect.top + 7}px` : 'auto'
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updateMenuPosition();
    fetchDriveInfoCached().then(setDriveInfo);
    const handleOutside = (e) => {
      if (
        wrapRef.current &&
        !wrapRef.current.contains(e.target) &&
        menuRef.current &&
        !menuRef.current.contains(e.target)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [isOpen, updateMenuPosition]);

  const toggleMenu = (e) => {
    e.stopPropagation();
    if (!isOpen) updateMenuPosition();
    setIsOpen((prev) => !prev);
  };

  const showNotice = (title, message, savedPath = null) => {
    if (onNotify) {
      onNotify({ title, message, savedPath });
    } else {
      setFeedbackToast(message);
      setTimeout(() => setFeedbackToast(''), 4500);
    }
  };

  const basePayload = {
    file_path: filePath,
    source_url: sourceUrl,
    compress_zip_ids: compressZipIds,
    suggested_name: suggestedName
  };

  const handleSaveToLocalDrive = async () => {
    setBusyAction('drive_local');
    try {
      const folder = driveInfo?.primary_folder || null;
      let targetPath = null;
      if (window.electronAPI?.saveFileDialog) {
        targetPath = await window.electronAPI.saveFileDialog(suggestedName, folder);
        if (!targetPath) return;
      } else if (folder) {
        targetPath = `${folder}\\${suggestedName}`;
      } else {
        return handleOpenDriveWeb();
      }

      const res = await fetch(`${API_BASE}/api/share/save-to-drive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...basePayload, target_path: targetPath })
      });
      if (res.ok) {
        const data = await res.json();
        setIsOpen(false);
        showNotice(
          t('share.driveSavedTitle'),
          t('share.driveSavedMsg', { path: data.saved_path }),
          data.saved_path
        );
      }
    } catch (err) {
      console.error('Error saving to Google Drive folder:', err);
    } finally {
      setBusyAction('');
    }
  };

  const handleOpenDriveWeb = async () => {
    setBusyAction('drive_web');
    try {
      const res = await fetch(`${API_BASE}/api/share/prepare-drive-web`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(basePayload)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.file_path && window.electronAPI?.showItemInFolder) {
          window.electronAPI.showItemInFolder(data.file_path);
        }
        openExternalUrl(data.open_url);
        setIsOpen(false);
        showNotice(
          t('share.driveWebReadyTitle'),
          t('share.driveWebReadyMsg', { name: data.filename })
        );
      }
    } catch (err) {
      console.error('Error preparing Drive Web upload:', err);
    } finally {
      setBusyAction('');
    }
  };

  const handleSendEmail = async (clientType) => {
    setBusyAction(`email_${clientType}`);
    try {
      const res = await fetch(`${API_BASE}/api/share/prepare-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...basePayload, email_client: clientType })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.open_url) {
          openExternalUrl(data.open_url);
        }
        setIsOpen(false);
        if (data.mode === 'native_attached') {
          setFeedbackToast(t('share.emailAttachedToast'));
          setTimeout(() => setFeedbackToast(''), 3500);
        } else {
          showNotice(
            t('share.emailPasteReadyTitle'),
            t('share.emailPasteReadyMsg', { name: data.filename })
          );
        }
      }
    } catch (err) {
      console.error('Error preparing email share:', err);
    } finally {
      setBusyAction('');
    }
  };

  return (
    <div
      ref={wrapRef}
      style={{ position: 'relative', display: 'inline-flex' }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={toggleMenu}
        className="btn btn-secondary"
        style={{
          padding: compact ? '6px 12px' : '9px 15px',
          fontSize: compact ? '0.92rem' : '1.02rem',
          background: '#ffffff',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          ...buttonStyle
        }}
        title={t('share.btnTooltip')}
      >
        <Cloud size={compact ? 15 : 17} color="var(--accent-blue)" />
        <span>{t('share.btnLabel')}</span>
        <ChevronDown size={14} style={{ transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
      </button>

      {feedbackToast &&
        !onNotify &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              bottom: '22px',
              right: '24px',
              zIndex: 3200,
              maxWidth: '380px',
              background: '#fff9c4',
              border: '2.5px solid var(--border-lead)',
              borderRadius: 'var(--wobbly-sm)',
              boxShadow: '4px 4px 0px 0px #2d2d2d',
              padding: '10px 15px',
              fontFamily: 'Patrick Hand, cursive',
              fontSize: '1rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <Check size={17} color="var(--accent-green)" />
            <span>{feedbackToast}</span>
          </div>,
          document.body
        )}

      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              ...menuPos,
              zIndex: 2500,
              minWidth: '295px',
              background: '#ffffff',
              border: '2.5px solid var(--border-lead)',
              borderRadius: 'var(--wobbly-sm)',
              boxShadow: '5px 5px 0px 0px #2d2d2d',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '5px',
              fontFamily: 'Patrick Hand, cursive'
            }}
          >
            <div style={{ fontSize: '0.8rem', fontFamily: 'Kalam, cursive', fontWeight: 700, color: 'var(--accent-blue)', textTransform: 'uppercase', padding: '2px 6px' }}>
              Google Drive
            </div>

            {driveInfo?.detected && (
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={handleSaveToLocalDrive}
                className="diff-menu-item"
              >
                {busyAction === 'drive_local' ? <Loader2 size={16} className="animate-spin" /> : <HardDrive size={16} color="var(--accent-green)" />}
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span>{t('share.driveDesktopOpt')}</span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {driveInfo.primary_folder}
                  </span>
                </div>
              </button>
            )}

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={handleOpenDriveWeb}
              className="diff-menu-item"
            >
              {busyAction === 'drive_web' ? <Loader2 size={16} className="animate-spin" /> : <Cloud size={16} color="var(--accent-blue)" />}
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                <span>{t('share.driveWebOpt')}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {t('share.driveWebSub')}
                </span>
              </div>
              <ExternalLink size={13} color="var(--text-muted)" />
            </button>

            <hr style={{ border: 'none', borderTop: '1.5px dashed #d5cfc3', margin: '4px 0' }} />

            <div style={{ fontSize: '0.8rem', fontFamily: 'Kalam, cursive', fontWeight: 700, color: 'var(--accent-red)', textTransform: 'uppercase', padding: '2px 6px' }}>
              {t('share.emailSectionTitle')}
            </div>

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleSendEmail('native')}
              className="diff-menu-item"
            >
              {busyAction === 'email_native' ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} color="var(--accent-red)" />}
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span>{t('share.emailNativeOpt')}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {t('share.emailNativeSub')}
                </span>
              </div>
            </button>

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleSendEmail('gmail')}
              className="diff-menu-item"
            >
              {busyAction === 'email_gmail' ? <Loader2 size={16} className="animate-spin" /> : <Mail size={16} color="#ea4335" />}
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                <span>{t('share.emailGmailOpt')}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {t('share.emailWebPasteSub')}
                </span>
              </div>
              <ExternalLink size={13} color="var(--text-muted)" />
            </button>

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleSendEmail('outlook_web')}
              className="diff-menu-item"
            >
              {busyAction === 'email_outlook_web' ? <Loader2 size={16} className="animate-spin" /> : <Mail size={16} color="#0078d4" />}
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                <span>{t('share.emailOutlookWebOpt')}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {t('share.emailWebPasteSub')}
                </span>
              </div>
              <ExternalLink size={13} color="var(--text-muted)" />
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}

import React, { useEffect } from 'react';
import { AlertCircle, HelpCircle, X, Heart, ExternalLink, FolderOpen, FileCheck2 } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import ShareOutputMenu from './ShareOutputMenu';

export default function CustomModal({ isOpen, title, message, type = 'alert', onConfirm, onClose, savedPath }) {
  const { t } = useLanguage();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose && onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const canOpenNative = Boolean(savedPath && window.electronAPI && window.electronAPI.openPath);

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(45, 45, 45, 0.85)',
      backdropFilter: 'blur(8px)',
      zIndex: 2000,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px'
    }}
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose && onClose();
    }}
    >
      <div className="postit-card animate-modal-in" style={{
        width: '100%',
        maxWidth: '510px',
        padding: '32px',
        border: '3px solid var(--border-lead)',
        boxShadow: '8px 8px 0px 0px #2d2d2d',
        position: 'relative',
        background: type === 'confirm' ? 'var(--bg-surface)' : 'var(--bg-postit)',
        transform: 'rotate(-1deg)'
      }}>
        {/* Tape Decoration holding the note on screen */}
        <div className="tape-decoration" />

        <button 
          onClick={onClose} 
          style={{
            position: 'absolute',
            top: '20px',
            right: '20px',
            background: 'transparent',
            border: 'none',
            color: 'var(--text-primary)',
            cursor: 'pointer',
            padding: '4px'
          }}
          title={t('modal.close')}
        >
          <X size={24} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '18px' }}>
          <div style={{
            width: '48px',
            height: '48px',
            borderRadius: 'var(--wobbly-sm)',
            background: 'var(--bg-surface)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            border: '2px solid var(--border-lead)',
            boxShadow: '2px 2px 0px 0px #2d2d2d'
          }}>
            {type === 'confirm' ? (
              <HelpCircle size={28} color="var(--accent-blue)" />
            ) : type === 'support' ? (
              <Heart size={28} color="#ef4444" fill="#ef4444" />
            ) : savedPath ? (
              <FileCheck2 size={28} color="var(--accent-green)" />
            ) : (
              <AlertCircle size={28} color="var(--accent-red)" />
            )}
          </div>
          <h3 style={{
            fontFamily: 'Kalam, cursive',
            fontSize: '1.6rem',
            fontWeight: 700,
            color: 'var(--text-primary)',
            margin: 0
          }}>
            {title || (type === 'confirm' ? t('modal.confirmRequired') : type === 'support' ? t('modal.supportProject') : t('modal.notebookNotice'))}
          </h3>
        </div>

        <p style={{
          fontSize: '1.15rem',
          color: 'var(--text-primary)',
          lineHeight: 1.6,
          marginBottom: canOpenNative ? '18px' : '28px',
          whiteSpace: 'pre-line',
          wordBreak: 'break-word',
          fontFamily: 'Patrick Hand, cursive'
        }}>
          {message}
        </p>

        {savedPath && (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '22px', alignItems: 'center' }}>
            {canOpenNative && (
              <>
                <button
                  onClick={() => window.electronAPI.openPath(savedPath)}
                  className="btn btn-secondary"
                  style={{ padding: '8px 16px', fontSize: '1rem', background: '#ffffff', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <ExternalLink size={16} color="var(--accent-blue)" />
                  {t('modal.openFile')}
                </button>
                <button
                  onClick={() => window.electronAPI.showItemInFolder(savedPath)}
                  className="btn btn-secondary"
                  style={{ padding: '8px 16px', fontSize: '1rem', background: '#ffffff', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <FolderOpen size={16} color="var(--accent-red)" />
                  {t('modal.showInFolder')}
                </button>
              </>
            )}
            <ShareOutputMenu
              filePath={savedPath}
              suggestedName={savedPath.split(/[/\\]/).pop()}
              compact
            />
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '14px', flexWrap: 'wrap' }}>
          {type === 'support' ? (
            <>
              <button 
                onClick={onClose}
                className="btn btn-secondary"
                style={{ padding: '10px 22px', fontSize: '1.05rem' }}
              >
                {t('modal.backToNotebook')}
              </button>
              <button 
                onClick={() => {
                  window.open('https://paypal.me/iPanda00?locale.x=es_XC&country.x=MX', '_blank', 'noopener,noreferrer');
                  onClose();
                }}
                className="btn"
                style={{ 
                  padding: '12px 24px', 
                  fontSize: '1.1rem', 
                  fontFamily: 'Kalam, cursive', 
                  fontWeight: 700,
                  background: '#f59e0b',
                  color: '#ffffff',
                  border: '3px solid var(--border-lead)',
                  boxShadow: '3px 3px 0px 0px #2d2d2d',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <span>{t('modal.paypalBtn')}</span>
                <ExternalLink size={18} />
              </button>
            </>
          ) : (
            <>
              {type === 'confirm' && (
                <button 
                  onClick={onClose}
                  className="btn btn-secondary"
                  style={{ padding: '10px 22px', fontSize: '1.05rem' }}
                >
                  {t('modal.cancel')}
                </button>
              )}
              <button 
                onClick={() => {
                  if (onConfirm) onConfirm();
                  onClose();
                }}
                className="btn btn-primary"
                style={{ 
                  padding: '12px 28px', 
                  fontSize: '1.15rem', 
                  fontFamily: 'Kalam, cursive', 
                  fontWeight: 700,
                  background: type === 'confirm' ? 'var(--accent-blue)' : 'var(--accent-red)',
                  color: '#ffffff',
                  boxShadow: '3px 3px 0px 0px #2d2d2d'
                }}
              >
                {type === 'confirm' ? t('modal.confirmAction') : t('modal.understood')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

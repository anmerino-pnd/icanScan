import React from 'react';
import { Loader2, X, Eye, Clock } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';

function formatDurationShort(sec) {
  if (typeof sec !== 'number' || Number.isNaN(sec) || sec < 0) return '';
  const rounded = Math.max(1, Math.round(sec));
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export default function ProgressBarCard({ job, onCancel, compact = false }) {
  const { t } = useLanguage();
  if (!job || job.status !== 'running') return null;

  const pct = Math.max(2, Math.min(100, Math.round(job.percent || 0)));
  const hasElapsed = typeof job.elapsed_sec === 'number' && job.elapsed_sec >= 0.8;
  const hasEta = typeof job.eta_sec === 'number' && job.eta_sec > 0;

  return (
    <div
      className="paper-card"
      style={{
        padding: compact ? '10px 12px' : '14px 18px',
        background: '#fffdf5',
        border: '2.5px solid var(--border-lead)',
        boxShadow: '3px 3px 0px 0px #2d2d2d',
        borderRadius: 'var(--wobbly-sm)',
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '6px' : '8px',
        width: '100%',
        boxSizing: 'border-box'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
          <Loader2 size={compact ? 16 : 19} className="animate-spin" color="var(--accent-blue)" style={{ flexShrink: 0 }} />
          <span
            style={{
              fontFamily: 'Kalam, cursive',
              fontWeight: 700,
              fontSize: compact ? '0.95rem' : '1.1rem',
              color: 'var(--text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {job.title}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span
            className="stamp-badge"
            style={{
              background: 'var(--accent-blue)',
              color: '#ffffff',
              fontSize: compact ? '0.75rem' : '0.85rem',
              padding: '2px 8px'
            }}
          >
            {Math.round(job.percent || 0)}%
          </span>

          {job.can_cancel !== false && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={job.cancel_requested}
              className="btn btn-danger"
              style={{
                padding: compact ? '3px 8px' : '4px 10px',
                fontSize: compact ? '0.8rem' : '0.88rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}
              title={t('jobs.cancelBtn')}
            >
              <X size={14} />
              <span>{job.cancel_requested ? t('jobs.cancellingBtn') : t('jobs.cancelBtn')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Track */}
      <div
        style={{
          width: '100%',
          height: compact ? '9px' : '12px',
          background: '#e5e0d8',
          border: '2px solid var(--border-lead)',
          borderRadius: '999px',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background: 'linear-gradient(90deg, var(--accent-blue) 0%, #3b82f6 100%)',
            transition: 'width 0.25s ease'
          }}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', fontSize: compact ? '0.82rem' : '0.95rem', color: 'var(--text-secondary)', fontFamily: 'Patrick Hand, cursive', flexWrap: 'wrap' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>
          {job.cancel_requested ? t('jobs.cancellingDetail') : (job.detail || t('jobs.processingDetail'))}
        </span>

        {!job.cancel_requested && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            {hasElapsed && (
              <span style={{ color: 'var(--text-muted)', fontWeight: 600 }} title={t('jobs.elapsedTooltip')}>
                {formatDurationShort(job.elapsed_sec)}
              </span>
            )}
            {hasEta ? (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: '#eef4ff',
                  color: 'var(--accent-blue)',
                  border: '1.5px solid var(--accent-blue)',
                  borderRadius: '999px',
                  padding: '1px 9px',
                  fontWeight: 700,
                  fontSize: compact ? '0.78rem' : '0.88rem'
                }}
              >
                <Clock size={compact ? 11 : 13} />
                <span>~{formatDurationShort(job.eta_sec)} {t('jobs.etaRemaining')}</span>
              </span>
            ) : (
              (job.percent || 0) < 98 && (
                <span style={{ color: 'var(--text-muted)', fontStyle: 'italic', fontSize: compact ? '0.78rem' : '0.88rem' }}>
                  {t('jobs.etaEstimating')}
                </span>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function GlobalJobPill({ job, onJumpToTab, onCancel }) {
  const { t } = useLanguage();
  if (!job || job.status !== 'running') return null;

  const pct = Math.round(job.percent || 0);
  const hasEta = typeof job.eta_sec === 'number' && job.eta_sec > 0;

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        padding: '4px 10px',
        background: '#fff9c4',
        border: '2px solid var(--border-lead)',
        borderRadius: 'var(--wobbly-sm)',
        boxShadow: '2px 2px 0px 0px #2d2d2d',
        fontFamily: 'Patrick Hand, cursive',
        fontSize: '0.92rem',
        maxWidth: '470px'
      }}
    >
      <Loader2 size={15} className="animate-spin" color="var(--accent-blue)" style={{ flexShrink: 0 }} />
      <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '175px' }}>
        {job.title}
      </span>
      <span className="stamp-badge" style={{ background: 'var(--accent-blue)', color: '#fff', fontSize: '0.75rem', padding: '1px 6px' }}>
        {pct}%
      </span>
      {hasEta && (
        <span style={{ color: 'var(--accent-blue)', fontWeight: 700, fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
          ~{formatDurationShort(job.eta_sec)}
        </span>
      )}
      {onJumpToTab && (
        <button
          type="button"
          onClick={() => onJumpToTab(job.tab, job.sub_tab)}
          className="btn btn-secondary"
          style={{ padding: '2px 8px', fontSize: '0.8rem', background: '#fff', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          title={t('jobs.viewTaskBtn')}
        >
          <Eye size={13} />
          <span>{t('jobs.viewTaskBtn')}</span>
        </button>
      )}
      {job.can_cancel !== false && onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={job.cancel_requested}
          className="btn btn-danger"
          style={{ padding: '2px 6px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center' }}
          title={t('jobs.cancelBtn')}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}

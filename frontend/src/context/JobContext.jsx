import React, { createContext, useContext, useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { API_BASE } from '../utils/api';

const JobContext = createContext(null);

export function JobProvider({ children }) {
  const [activeJob, setActiveJob] = useState(null);
  const callbacksRef = useRef({}); // jobId -> { resolve, onComplete, onCancelled, onError }
  const pollingRef = useRef(null);

  const stopPolling = useCallback(() => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
  }, []);

  const startPolling = useCallback((jobId) => {
    stopPolling();
    const tick = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/jobs/${jobId}`);
        if (!res.ok) {
          stopPolling();
          setActiveJob(null);
          const cb = callbacksRef.current[jobId];
          if (cb) {
            delete callbacksRef.current[jobId];
            cb.resolve({ status: 'error', error: 'Tarea no encontrada' });
          }
          return;
        }
        const jobData = await res.json();
        if (jobData.status === 'running') {
          setActiveJob(jobData);
          return;
        }

        // Terminal state: completed | cancelled | error
        stopPolling();
        setActiveJob(null);
        const cb = callbacksRef.current[jobId];
        delete callbacksRef.current[jobId];

        if (jobData.status === 'completed') {
          if (cb?.onComplete) {
            await cb.onComplete(jobData.result, jobData);
          }
          cb?.resolve({ status: 'completed', result: jobData.result, job: jobData });
        } else if (jobData.status === 'cancelled') {
          if (cb?.onCancelled) {
            await cb.onCancelled(jobData);
          }
          cb?.resolve({ status: 'cancelled', job: jobData });
        } else {
          if (cb?.onError) {
            await cb.onError(jobData.error || 'Error durante el procesamiento.', jobData);
          }
          cb?.resolve({ status: 'error', error: jobData.error, job: jobData });
        }
      } catch (err) {
        console.warn('Job polling transient error:', err);
      }
    };

    pollingRef.current = setInterval(tick, 320);
  }, [stopPolling]);

  // Re-attach if backend already has an active heavy job on mount
  useEffect(() => {
    let mounted = true;
    fetch(`${API_BASE}/api/jobs/active`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (mounted && data?.active_job?.status === 'running') {
          setActiveJob(data.active_job);
          startPolling(data.active_job.job_id);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
      stopPolling();
    };
  }, [startPolling, stopPolling]);

  const runHeavyJob = useCallback(
    async ({ startEndpoint, payload, onComplete, onCancelled, onError, onConflict }) => {
      try {
        const res = await fetch(`${API_BASE}${startEndpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {})
        });

        if (res.status === 409) {
          const errBody = await res.json().catch(() => ({}));
          const detail = errBody.detail || {};
          if (detail.active_job) {
            setActiveJob(detail.active_job);
            startPolling(detail.active_job.job_id);
          }
          const msg = detail.message || 'Ya hay otra operación pesada en progreso.';
          if (onConflict) onConflict(msg, detail.active_job);
          return { status: 'conflict', error: msg, activeJob: detail.active_job };
        }

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          const msg =
            (typeof errBody.detail === 'string' ? errBody.detail : errBody.detail?.message) ||
            'No se pudo iniciar la tarea.';
          if (onError) onError(msg);
          return { status: 'error', error: msg };
        }

        const initialJob = await res.json();
        setActiveJob(initialJob);

        return await new Promise((resolve) => {
          callbacksRef.current[initialJob.job_id] = {
            resolve,
            onComplete,
            onCancelled,
            onError
          };
          startPolling(initialJob.job_id);
        });
      } catch (err) {
        const msg = err?.message || 'Error de conexión con el motor local.';
        if (onError) onError(msg);
        return { status: 'error', error: msg };
      }
    },
    [startPolling]
  );

  const cancelActiveJob = useCallback(async () => {
    if (!activeJob?.job_id || !activeJob.can_cancel) return;
    try {
      setActiveJob((prev) => (prev ? { ...prev, cancel_requested: true } : prev));
      await fetch(`${API_BASE}/api/jobs/${activeJob.job_id}/cancel`, { method: 'POST' });
    } catch (err) {
      console.error('Failed cancelling job:', err);
    }
  }, [activeJob]);

  const isHeavyBusy = Boolean(activeJob && activeJob.status === 'running');

  const value = useMemo(
    () => ({
      activeJob,
      isHeavyBusy,
      runHeavyJob,
      cancelActiveJob
    }),
    [activeJob, isHeavyBusy, runHeavyJob, cancelActiveJob]
  );

  return <JobContext.Provider value={value}>{children}</JobContext.Provider>;
}

export function useJobs() {
  const ctx = useContext(JobContext);
  if (!ctx) {
    throw new Error('useJobs must be used inside a JobProvider');
  }
  return ctx;
}

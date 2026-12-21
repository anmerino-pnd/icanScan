import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import { API_BASE } from '../utils/api';

const WorkspaceFilesContext = createContext(null);

export function WorkspaceFilesProvider({ children }) {
  const [recentFiles, setRecentFiles] = useState([]);
  const [cacheInfo, setCacheInfo] = useState({
    system_ram_gb: 16,
    hardware_tier: '16gb_standard',
    current_files: 0,
    max_files: 20,
    ram_used_mb: 0,
    max_ram_mb: 128
  });

  const applyHubResponse = useCallback((data) => {
    if (!data) return;
    setRecentFiles(data.files || []);
    if (data.cache_info) {
      setCacheInfo(data.cache_info);
    }
  }, []);

  const refreshRecentFiles = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/workspace/recent-files`);
      if (res.ok) {
        const data = await res.json();
        applyHubResponse(data);
      }
    } catch {
      // ignore transient offline fetch on boot
    }
  }, [applyHubResponse]);

  useEffect(() => {
    refreshRecentFiles();
  }, [refreshRecentFiles]);

  const recordWorkspaceFiles = useCallback(async (paths, sourceTab = 'workspace') => {
    const clean = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string' && p.trim().length > 0);
    if (clean.length === 0) return;
    try {
      const res = await fetch(`${API_BASE}/api/workspace/register-recent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_paths: clean, source_tab: sourceTab })
      });
      if (res.ok) {
        const data = await res.json();
        applyHubResponse(data);
      }
    } catch {
      // non-fatal
    }
  }, [applyHubResponse]);

  const removeWorkspaceFile = useCallback(async (token) => {
    if (!token) return;
    try {
      const res = await fetch(`${API_BASE}/api/workspace/recent-files/${token}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        applyHubResponse(data);
      }
    } catch {
      // non-fatal
    }
  }, [applyHubResponse]);

  const clearWorkspaceFiles = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/workspace/clear-recent`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        applyHubResponse(data);
      }
    } catch {
      // non-fatal
    }
  }, [applyHubResponse]);

  const value = useMemo(
    () => ({
      recentFiles,
      cacheInfo,
      refreshRecentFiles,
      recordWorkspaceFiles,
      removeWorkspaceFile,
      clearWorkspaceFiles
    }),
    [recentFiles, cacheInfo, refreshRecentFiles, recordWorkspaceFiles, removeWorkspaceFile, clearWorkspaceFiles]
  );

  return <WorkspaceFilesContext.Provider value={value}>{children}</WorkspaceFilesContext.Provider>;
}

export function useWorkspaceFiles() {
  const ctx = useContext(WorkspaceFilesContext);
  if (!ctx) {
    throw new Error('useWorkspaceFiles must be used inside WorkspaceFilesProvider');
  }
  return ctx;
}

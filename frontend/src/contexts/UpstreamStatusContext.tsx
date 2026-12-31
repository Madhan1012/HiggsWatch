import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiClient, type UpstreamStatusResponse } from '../services/api';
import { clearSuwayomiFailedCovers } from '../components/Artwork';

interface UpstreamStatusContextValue {
  jellyfinConfigured: boolean;
  jellyfinReachable: boolean;
  jellyfinOffline: boolean;
  suwayomiConfigured: boolean;
  suwayomiReachable: boolean;
  suwayomiOffline: boolean;
  refresh: (force?: boolean) => Promise<void>;
}

const DEFAULT_VALUE: UpstreamStatusContextValue = {
  jellyfinConfigured: false,
  jellyfinReachable: true,
  jellyfinOffline: false,
  suwayomiConfigured: false,
  suwayomiReachable: true,
  suwayomiOffline: false,
  refresh: async () => {},
};

const UpstreamStatusContext = createContext<UpstreamStatusContextValue>(DEFAULT_VALUE);

const POLL_INTERVAL_MS = 30_000;

export function UpstreamStatusProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<UpstreamStatusResponse | null>(null);
  const prevSuwayomiOfflineRef = useRef(false);

  const refresh = useCallback(async (force = false) => {
    try {
      const next = await apiClient.upstreamStatus(force);
      const nextSwOffline = Boolean(next.suwayomi.configured && !next.suwayomi.reachable);
      if (prevSuwayomiOfflineRef.current && !nextSwOffline) {
        clearSuwayomiFailedCovers();
      }
      prevSuwayomiOfflineRef.current = nextSwOffline;
      setStatus(next);
    } catch {
      // Ignore transient local API errors (e.g. during page reload or offline PWA mode).
    }
  }, []);

  useEffect(() => {
    void refresh(false);
    const timer = window.setInterval(() => {
      void refresh(false);
    }, POLL_INTERVAL_MS);
    const onFocus = () => {
      void refresh(false);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [refresh]);

  const jellyfinConfigured = Boolean(status?.jellyfin.configured);
  const jellyfinReachable = status ? Boolean(status.jellyfin.reachable) : true;
  const jellyfinOffline = jellyfinConfigured && !jellyfinReachable;

  const suwayomiConfigured = Boolean(status?.suwayomi.configured);
  const suwayomiReachable = status ? Boolean(status.suwayomi.reachable) : true;
  const suwayomiOffline = suwayomiConfigured && !suwayomiReachable;

  return (
    <UpstreamStatusContext.Provider
      value={{
        jellyfinConfigured,
        jellyfinReachable,
        jellyfinOffline,
        suwayomiConfigured,
        suwayomiReachable,
        suwayomiOffline,
        refresh,
      }}
    >
      {children}
    </UpstreamStatusContext.Provider>
  );
}

export function useUpstreamStatus(): UpstreamStatusContextValue {
  return useContext(UpstreamStatusContext);
}

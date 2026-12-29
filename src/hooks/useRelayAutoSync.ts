import { useEffect, useRef } from 'react';
import {
  relaySyncManager,
  useRelaySyncUiStore,
} from '../services/relay-sync-manager';
import {
  hasPairingLinkParams,
  isRelaySyncConfigured,
  loadRelaySyncConfig,
  parsePairingLinkParams,
  stripPairingParamsFromCurrentUrl,
} from '../services/relay-sync-storage';
import { useWorkoutStore } from '../store/workout-store';

export const RELAY_STORE_DEBOUNCE_MS = 1_200;

export interface UseRelayAutoSyncOptions {
  onPairingLinkDetected?: () => void;
}

export function useRelayAutoSync(options?: UseRelayAutoSyncOptions): void {
  const configVersion = useRelaySyncUiStore((s) => s.configVersion);
  const onPairingLinkDetectedRef = useRef(options?.onPairingLinkDetected);
  onPairingLinkDetectedRef.current = options?.onPairingLinkDetected;

  // Detect pairing link (#pair?relay=...&code=XXXXXX or ?pair=1&relay=...&code=XXXXXX) once on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const loc = {
      hash: window.location.hash,
      search: window.location.search,
    };
    if (!hasPairingLinkParams(loc)) return;

    const prefill = parsePairingLinkParams(loc);
    // Always clear pairing params from the URL regardless of parse validity
    stripPairingParamsFromCurrentUrl();

    if (!prefill) return;

    useRelaySyncUiStore
      .getState()
      .setPendingPairingPrefill({ ...prefill, fromExternalLink: true });
    onPairingLinkDetectedRef.current?.();
  }, []);

  useEffect(() => {
    useRelaySyncUiStore.getState().syncFromStorage();
    const config = loadRelaySyncConfig();
    if (!isRelaySyncConfigured(config)) {
      relaySyncManager.disconnectWebSocket();
      return;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleDebouncedSync = () => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void relaySyncManager.syncNow();
      }, RELAY_STORE_DEBOUNCE_MS);
    };

    // Initial mount sync + foreground WebSocket (skip duplicate sync right after pairWithCode)
    if (!relaySyncManager.consumeSkipNextEffectSync()) {
      void relaySyncManager.syncNow();
    }
    if (
      typeof document === 'undefined' ||
      document.visibilityState === 'visible'
    ) {
      relaySyncManager.connectWebSocket();
    }

    // Subscribe to local workout store mutations and debounce Relay sync
    const unsubscribeStore = useWorkoutStore.subscribe(() => {
      if (relaySyncManager.isApplyingRemote()) return;
      if (!relaySyncManager.getMeta().initialPullCompleted) return;
      const queued = relaySyncManager.captureLocalChanges();
      if (queued.length > 0) {
        const hasUrgentChat = queued.some(
          (event) => event.entityType === 'chat_message',
        );
        if (hasUrgentChat) {
          if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
          }
          void relaySyncManager.syncNow();
        } else {
          scheduleDebouncedSync();
        }
      }
    });

    const handleOnline = () => {
      relaySyncManager.connectWebSocket();
      void relaySyncManager.syncNow();
    };

    const handleOffline = () => {
      relaySyncManager.disconnectWebSocket();
      useRelaySyncUiStore.getState().patchStatus({
        connectionState: 'offline',
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        relaySyncManager.connectWebSocket();
        void relaySyncManager.syncNow();
      } else {
        relaySyncManager.disconnectWebSocket();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      unsubscribeStore();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      relaySyncManager.disconnectWebSocket();
    };
  }, [configVersion]);
}

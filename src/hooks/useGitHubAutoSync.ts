import { useEffect, useRef } from 'react';
import {
  isRelaySyncConfigured,
  loadRelaySyncConfig,
} from '../services/relay-sync-storage';
import { syncManager } from '../services/sync-manager';
import { useWorkoutStore } from '../store/workout-store';

function isRelayPrimaryChannel(): boolean {
  return isRelaySyncConfigured(loadRelaySyncConfig());
}

export function useGitHubAutoSync(): void {
  const completedSessionId = useWorkoutStore(
    (s) => s.lastCompletedSummary?.sessionId ?? null,
  );
  const lastPushedSessionIdRef = useRef<string | null>(completedSessionId);

  useEffect(() => {
    if (!isRelayPrimaryChannel()) {
      void syncManager.pullAiPlan({ force: false });
    }

    const handleFocus = () => {
      if (isRelayPrimaryChannel()) return;
      void syncManager.pullAiPlan({ force: false });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !isRelayPrimaryChannel()) {
        void syncManager.pullAiPlan({ force: false });
      }
    };

    const handleOnline = () => {
      if (isRelayPrimaryChannel()) return;
      const meta = useWorkoutStore.getState().syncMeta;
      if (
        meta.pendingLogDates.length > 0 ||
        meta.pendingRequestDates.length > 0 ||
        meta.profileDirty
      ) {
        void syncManager.pushPendingChanges();
      }
      void syncManager.pullAiPlan({ force: false });
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  useEffect(() => {
    if (!completedSessionId) return;
    if (lastPushedSessionIdRef.current === completedSessionId) return;
    lastPushedSessionIdRef.current = completedSessionId;
    if (isRelayPrimaryChannel()) return;

    void syncManager.pushPendingChanges();
  }, [completedSessionId]);
}

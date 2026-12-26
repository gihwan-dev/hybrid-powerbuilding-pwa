import { create } from 'zustand';
import type { StoreApi } from 'zustand';
import {
  getLocalTodayIso,
  useWorkoutStore,
  type WorkoutStore,
} from '../store/workout-store';
import {
  createGitHubSyncClient,
  GitHubSyncError,
  type GitHubSyncClient,
  type TestConnectionResult,
} from './github-sync-client';
import {
  getOrCreateDeviceId,
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
  type GitHubSyncConfig,
} from './github-sync-storage';
import {
  buildDailyCoachRequestsPayload,
  buildDailyLogPath,
  buildDailyRequestsPath,
  buildDailySyncLogPayload,
  buildProfileSnapshotPath,
  buildProfileSnapshotPayload,
} from './sync-payloads';

export const DEFAULT_PULL_COOLDOWN_MS = 5 * 60 * 1000;

export interface SyncUiState {
  isSyncing: boolean;
  isTesting: boolean;
  configVersion: number;
  setIsSyncing: (value: boolean) => void;
  setIsTesting: (value: boolean) => void;
  bumpConfigVersion: () => void;
}

export const useSyncUiStore = create<SyncUiState>()((set) => ({
  isSyncing: false,
  isTesting: false,
  configVersion: 0,
  setIsSyncing: (isSyncing) => set({ isSyncing }),
  setIsTesting: (isTesting) => set({ isTesting }),
  bumpConfigVersion: () =>
    set((state) => ({ configVersion: state.configVersion + 1 })),
}));

export interface PullAiPlanResult {
  ok: boolean;
  skipped?: boolean;
  status?: 'loaded' | 'not_found';
  coachStatus?: 'loaded' | 'not_found';
  error?: string;
}

export interface PushPendingResult {
  ok: boolean;
  skipped?: boolean;
  pushedDates: string[];
  pushedRequestDates: string[];
  pushedProfile: boolean;
  error?: string;
}

export interface SyncNowResult {
  ok: boolean;
  push: PushPendingResult;
  pull: PullAiPlanResult;
  error?: string;
}

export interface SyncManagerOptions {
  store?: StoreApi<WorkoutStore>;
  client?: GitHubSyncClient;
  storage?: Storage | null;
  pullCooldownMs?: number;
  nowMs?: () => number;
  isOnline?: () => boolean;
  onSyncingChange?: (syncing: boolean) => void;
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

function toSafeErrorMessage(error: unknown): string {
  if (error instanceof GitHubSyncError) {
    return error.message;
  }
  return 'GitHub 동기화 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.';
}

function hasAnyLogForDate(state: WorkoutStore, dateISO: string): boolean {
  return (
    state.weightLogs.some((log) => log.dateISO === dateISO) ||
    state.f45Logs.some((log) => log.dateISO === dateISO) ||
    state.ptLogs.some((log) => log.dateISO === dateISO) ||
    state.recoveryLogs.some((log) => log.dateISO === dateISO) ||
    state.dietLogs.some((log) => log.dateISO === dateISO) ||
    Boolean(state.bodyCheckInLogs[dateISO])
  );
}

function hasAnyCoachRequestForDate(
  state: WorkoutStore,
  dateISO: string,
): boolean {
  return state.coachRequests.some((req) => req.dateISO === dateISO);
}

export function createSyncManager(options: SyncManagerOptions = {}) {
  const store = options.store ?? useWorkoutStore;
  const client = options.client ?? createGitHubSyncClient();
  const storage = options.storage;
  const pullCooldownMs = options.pullCooldownMs ?? DEFAULT_PULL_COOLDOWN_MS;
  const getNowMs = options.nowMs ?? (() => Date.now());
  const checkOnline = options.isOnline ?? defaultIsOnline;
  const onSyncingChange =
    options.onSyncingChange ??
    ((syncing: boolean) => useSyncUiStore.getState().setIsSyncing(syncing));

  let lastAutoPullMs: number | null = null;
  let activePullPromise: Promise<PullAiPlanResult> | null = null;
  let activePushPromise: Promise<PushPendingResult> | null = null;

  async function pullAiPlan(params?: {
    force?: boolean;
  }): Promise<PullAiPlanResult> {
    const force = Boolean(params?.force);
    const config = loadGitHubSyncConfig(storage);
    if (!isGitHubSyncConfigured(config) || !checkOnline()) {
      return { ok: true, skipped: true };
    }

    const nowMs = getNowMs();
    if (
      !force &&
      lastAutoPullMs !== null &&
      nowMs - lastAutoPullMs < pullCooldownMs
    ) {
      return { ok: true, skipped: true };
    }

    if (activePullPromise) {
      return activePullPromise;
    }

    const run = async (): Promise<PullAiPlanResult> => {
      try {
        const [planOutcome, coachOutcome] = await Promise.allSettled([
          client.readAiPlan(config),
          client.readAiCoachReport(config),
        ]);
        const nowIso = new Date(getNowMs()).toISOString();

        let planStatus: 'loaded' | 'not_found' | undefined;
        let coachStatus: 'loaded' | 'not_found' | undefined;
        let planError: string | undefined;
        let coachError: string | undefined;

        if (planOutcome.status === 'fulfilled') {
          if (planOutcome.value.status === 'not_found') {
            planStatus = 'not_found';
            store.getState().applyPulledAiPlan(null, 'not_found', nowIso);
          } else {
            planStatus = 'loaded';
            store
              .getState()
              .applyPulledAiPlan(planOutcome.value.plan, 'loaded', nowIso);
          }
        } else {
          planError = toSafeErrorMessage(planOutcome.reason);
        }

        if (coachOutcome.status === 'fulfilled') {
          if (coachOutcome.value.status === 'not_found') {
            coachStatus = 'not_found';
            store
              .getState()
              .applyPulledAiCoachReport(null, 'not_found', nowIso);
          } else {
            coachStatus = 'loaded';
            store
              .getState()
              .applyPulledAiCoachReport(
                coachOutcome.value.report,
                'loaded',
                nowIso,
              );
          }
        } else {
          coachError = toSafeErrorMessage(coachOutcome.reason);
        }

        if (planError || coachError) {
          const message = planError ?? coachError ?? toSafeErrorMessage(null);
          store
            .getState()
            .recordSyncError(message, Boolean(planError), Boolean(coachError));
          return {
            ok: false,
            ...(planStatus ? { status: planStatus } : {}),
            ...(coachStatus ? { coachStatus } : {}),
            error: message,
          };
        }

        lastAutoPullMs = getNowMs();
        return {
          ok: true,
          ...(planStatus ? { status: planStatus } : {}),
          ...(coachStatus ? { coachStatus } : {}),
        };
      } catch (error) {
        const message = toSafeErrorMessage(error);
        store.getState().recordSyncError(message, true, true);
        return { ok: false, error: message };
      } finally {
        activePullPromise = null;
      }
    };

    activePullPromise = run();
    return activePullPromise;
  }

  async function pushPendingChanges(params?: {
    includeCurrentState?: boolean;
  }): Promise<PushPendingResult> {
    const includeCurrentState = Boolean(params?.includeCurrentState);
    const config = loadGitHubSyncConfig(storage);
    if (!isGitHubSyncConfigured(config) || !checkOnline()) {
      return {
        ok: false,
        skipped: true,
        pushedDates: [],
        pushedRequestDates: [],
        pushedProfile: false,
      };
    }

    if (activePushPromise) {
      const inFlightResult = await activePushPromise;
      if (!inFlightResult.ok) {
        return inFlightResult;
      }
      const metaAfter = store.getState().syncMeta;
      const stillPending =
        metaAfter.pendingLogDates.length > 0 ||
        metaAfter.pendingRequestDates.length > 0 ||
        metaAfter.profileDirty;
      if (!stillPending && !includeCurrentState) {
        return inFlightResult;
      }
      if (activePushPromise) {
        return activePushPromise;
      }
    }

    const run = async (): Promise<PushPendingResult> => {
      const pushedDates: string[] = [];
      const pushedRequestDates: string[] = [];
      let pushedProfile = false;

      try {
        const deviceId = getOrCreateDeviceId(storage);
        const stateSnapshot = store.getState();
        const todayISO = getLocalTodayIso(new Date(getNowMs()));

        const datesToPush = new Set<string>(
          stateSnapshot.syncMeta.pendingLogDates,
        );
        if (includeCurrentState && hasAnyLogForDate(stateSnapshot, todayISO)) {
          datesToPush.add(todayISO);
        }

        const requestDatesToPush = new Set<string>(
          stateSnapshot.syncMeta.pendingRequestDates,
        );
        if (
          includeCurrentState &&
          hasAnyCoachRequestForDate(stateSnapshot, todayISO)
        ) {
          requestDatesToPush.add(todayISO);
        }

        const shouldPushProfile =
          stateSnapshot.syncMeta.profileDirty || includeCurrentState;

        if (
          datesToPush.size === 0 &&
          requestDatesToPush.size === 0 &&
          !shouldPushProfile
        ) {
          return {
            ok: true,
            skipped: true,
            pushedDates: [],
            pushedRequestDates: [],
            pushedProfile: false,
          };
        }

        const sortedDates = Array.from(datesToPush).sort();
        for (const dateISO of sortedDates) {
          const latestState = store.getState();
          const nowIso = new Date(getNowMs()).toISOString();
          const payload = buildDailySyncLogPayload(
            latestState,
            dateISO,
            deviceId,
            nowIso,
          );
          const path = buildDailyLogPath(dateISO, deviceId);
          await client.writeJsonFile(
            config,
            path,
            payload,
            `sync(logs): ${dateISO} (${deviceId})`,
          );
          store.getState().markLogDateSynced(dateISO);
          pushedDates.push(dateISO);
        }

        const sortedRequestDates = Array.from(requestDatesToPush).sort();
        for (const dateISO of sortedRequestDates) {
          const latestState = store.getState();
          const nowIso = new Date(getNowMs()).toISOString();
          const payload = buildDailyCoachRequestsPayload(
            latestState,
            dateISO,
            deviceId,
            nowIso,
          );
          const path = buildDailyRequestsPath(dateISO, deviceId);
          await client.writeJsonFile(
            config,
            path,
            payload,
            `sync(requests): ${dateISO} (${deviceId})`,
          );
          store.getState().markRequestDateSynced(dateISO);
          pushedRequestDates.push(dateISO);
        }

        if (shouldPushProfile) {
          const latestState = store.getState();
          const nowIso = new Date(getNowMs()).toISOString();
          const profilePayload = buildProfileSnapshotPayload(
            latestState,
            deviceId,
            nowIso,
            todayISO,
          );
          const profilePath = buildProfileSnapshotPath(deviceId);
          await client.writeJsonFile(
            config,
            profilePath,
            profilePayload,
            `sync(profile): ${deviceId}`,
          );
          store.getState().markProfileSynced();
          pushedProfile = true;
        }

        store
          .getState()
          .recordSyncPushSuccess(new Date(getNowMs()).toISOString());

        return {
          ok: true,
          pushedDates,
          pushedRequestDates,
          pushedProfile,
        };
      } catch (error) {
        const message = toSafeErrorMessage(error);
        store.getState().recordSyncError(message, false, false);
        return {
          ok: false,
          pushedDates,
          pushedRequestDates,
          pushedProfile,
          error: message,
        };
      } finally {
        activePushPromise = null;
      }
    };

    activePushPromise = run();
    return activePushPromise;
  }

  async function syncNow(): Promise<SyncNowResult> {
    const config = loadGitHubSyncConfig(storage);
    if (!isGitHubSyncConfigured(config)) {
      return {
        ok: false,
        push: {
          ok: false,
          skipped: true,
          pushedDates: [],
          pushedRequestDates: [],
          pushedProfile: false,
        },
        pull: { ok: false, skipped: true },
        error: 'GitHub 사용자명, 저장소, 브랜치, PAT를 모두 입력해 주세요.',
      };
    }

    onSyncingChange(true);
    try {
      const push = await pushPendingChanges({ includeCurrentState: true });
      const pull = await pullAiPlan({ force: true });
      const ok = push.ok && pull.ok;
      const error = push.error ?? pull.error;
      return {
        ok,
        push,
        pull,
        ...(error ? { error } : {}),
      };
    } finally {
      onSyncingChange(false);
    }
  }

  async function testConnection(
    config: GitHubSyncConfig,
  ): Promise<TestConnectionResult> {
    if (!isGitHubSyncConfigured(config)) {
      return {
        ok: false,
        error: 'GitHub 사용자명, 저장소, 브랜치, PAT를 모두 입력해 주세요.',
      };
    }
    return client.testConnection(config);
  }

  function resetPullCooldown(): void {
    lastAutoPullMs = null;
  }

  return {
    pullAiPlan,
    pushPendingChanges,
    syncNow,
    testConnection,
    resetPullCooldown,
  };
}

export const syncManager = createSyncManager();

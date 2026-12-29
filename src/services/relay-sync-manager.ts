import {
  A2UISurfaceSchema,
  AiCoachReportSchema,
  AiPlanSchema,
  ChatMessageSchema,
  ChatSessionSummarySchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  DietProfileSchema,
  DynamicFormSchemaDefSchema,
  DynamicRecordSchema,
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PUSH_MAX_EVENTS,
  assertNoSecretKeysInPayload,
  canRoleWriteEntity,
  findPrototypePollutionPaths,
  type A2UISurfaceId,
  type ChatMessage,
  type CoachMemoryItem,
  type ClientWritableEntityType,
  type DynamicRecord,
  type StoredSyncEvent,
  type SyncEntityType,
  type SyncEventInput,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import { create, type StoreApi } from 'zustand';
import {
  ActiveMesocycleSchema,
  CoachRequestSchema,
  CycleWeekSchema,
  DailyBodyCheckInLogSchema,
  DietCycleConfigSchema,
  DietDayLogSchema,
  F45SessionLogSchema,
  IsoDateSchema,
  MesocycleHistoryEntrySchema,
  PtSessionLogSchema,
  RecoveryCheckLogSchema,
  TrainingGoalProfileSchema,
  UserProfileSchema,
  WeekLayoutSchema,
  WeightSessionLogSchema,
  type PersistedAppState,
} from '../store/schemas';
import { useWorkoutStore, type WorkoutStore } from '../store/workout-store';
import {
  RELAY_RECONNECT_DELAYS_MS,
  RelaySyncError,
  createRelaySyncClient,
  isAuthCloseCode,
  isAuthFailureStatus,
  toWebSocketUrl,
  type RelaySyncClient,
} from './relay-sync-client';
import {
  clearPendingRelayEvents,
  clearRelaySyncConfig,
  clearRelaySyncMeta,
  disableRelaySyncForReauth,
  getOrCreateDeviceId,
  inferDefaultDeviceName,
  isRelaySyncConfigured,
  loadPendingRelayEvents,
  loadRelaySyncConfig,
  loadRelaySyncMeta,
  savePendingRelayEvents,
  saveRelaySyncConfig,
  saveRelaySyncMeta,
  validateRelayUrl,
  type PairingLinkPrefill,
  type RelaySyncConfig,
  type RelaySyncMeta,
} from './relay-sync-storage';

export type RelayConnectionUiState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'syncing'
  | 'offline'
  | 'reauth_required'
  | 'error';

export interface RelaySyncUiState {
  connectionState: RelayConnectionUiState;
  isPaired: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastSyncAt: string | null;
  lastServerSeq: number;
  lastError: string | null;
  relayUrl: string;
  deviceId: string;
  deviceName: string;
  configVersion: number;
  pendingPairingPrefill: PairingLinkPrefill | null;
  syncFromStorage: (storage?: Storage | null) => void;
  patchStatus: (patch: Partial<RelaySyncUiState>) => void;
  setPendingPairingPrefill: (prefill: PairingLinkPrefill | null) => void;
  bumpConfigVersion: () => void;
}

function readInitialUiSnapshot(storage?: Storage | null) {
  const config = loadRelaySyncConfig(storage);
  const meta = loadRelaySyncMeta(storage);
  const pending = loadPendingRelayEvents(storage);
  const isPaired = isRelaySyncConfigured(config);
  const connectionState: RelayConnectionUiState = meta.needsRepairing
    ? 'reauth_required'
    : isPaired
      ? 'disconnected'
      : 'disconnected';

  return {
    connectionState,
    isPaired,
    isSyncing: false,
    pendingCount: pending.length,
    lastSyncAt: meta.lastSyncAt,
    lastServerSeq: meta.lastServerSeq,
    lastError: meta.lastError,
    relayUrl: config.relayUrl,
    deviceId: config.deviceId,
    deviceName: config.deviceName,
  };
}

export const useRelaySyncUiStore = create<RelaySyncUiState>()((set) => ({
  ...readInitialUiSnapshot(),
  configVersion: 0,
  pendingPairingPrefill: null,
  syncFromStorage: (storage) =>
    set((prev) => ({
      ...readInitialUiSnapshot(storage),
      configVersion: prev.configVersion,
      pendingPairingPrefill: prev.pendingPairingPrefill,
    })),
  patchStatus: (patch) => set(patch),
  setPendingPairingPrefill: (pendingPairingPrefill) =>
    set({ pendingPairingPrefill }),
  bumpConfigVersion: () =>
    set((prev) => ({ configVersion: prev.configVersion + 1 })),
}));

/**
 * Strictly whitelisted profile snapshot payload for Relay sync.
 * Never includes credentials, deviceToken, bootstrapSecret, or GitHub PAT.
 */
const RelayProfileSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  isDemoMode: z.boolean().optional(),
  programId: z.string().min(1),
  currentCycleWeek: CycleWeekSchema,
  userProfile: UserProfileSchema,
  trainingGoal: TrainingGoalProfileSchema,
  customDefaultWeeks: z.record(z.string(), WeekLayoutSchema).optional(),
  weekLayoutOverrides: z.record(IsoDateSchema, WeekLayoutSchema).optional(),
  dietCycle: DietCycleConfigSchema.optional(),
  preferAlternatives: z.record(z.string(), z.boolean()).optional(),
  dismissedAiPlanRevisions: z.array(z.string()).optional(),
  cycleHistory: z.array(MesocycleHistoryEntrySchema).optional(),
  dismissedCycleProposalIds: z.array(z.string()).optional(),
});

export interface RelayWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  addEventListener(
    type: 'close',
    listener: (event?: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  removeEventListener(
    type: 'close',
    listener: (event?: { code?: number; reason?: string }) => void,
  ): void;
  removeEventListener(type: 'error', listener: (event: unknown) => void): void;
}

export type RelayWebSocketConstructorLike = new (
  url: string,
) => RelayWebSocketLike;

export interface RelaySyncManagerOptions {
  store?: StoreApi<WorkoutStore>;
  client?: RelaySyncClient;
  storage?: Storage | null;
  WebSocketImpl?: RelayWebSocketConstructorLike | null;
  reconnectDelaysMs?: readonly number[];
  pingIntervalMs?: number;
  nowMs?: () => number;
  isOnline?: () => boolean;
  onUiPatch?: (patch: Partial<RelaySyncUiState>) => void;
}

export interface RelaySyncPassResult {
  ok: boolean;
  skipped?: boolean;
  pulledCount: number;
  pushedCount: number;
  latestSeq: number;
  aiPlanUpdated: boolean;
  aiCoachUpdated: boolean;
  authError?: boolean;
  error?: string;
}

export interface PairDeviceResult {
  ok: boolean;
  paired?: boolean;
  deviceId?: string;
  pulledCount?: number;
  pushedCount?: number;
  error?: string;
}

interface EntityRecordSnapshot {
  entityType: ClientWritableEntityType;
  entityKey: string;
  payload: Record<string, unknown>;
  hash: string;
}

const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;
const DEFAULT_WS_PING_INTERVAL_MS = 30_000;

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

function makeEntityCompositeKey(
  entityType: SyncEntityType,
  entityKey: string,
): string {
  return `${entityType}:${entityKey}`;
}

export function getDynamicRecordEntityKey(
  record: Pick<DynamicRecord, 'recordId' | 'schemaId' | 'dateISO'>,
): string {
  const trimmedId = record.recordId?.trim();
  return trimmedId ? trimmedId : `${record.schemaId}:${record.dateISO}`;
}

function createEventId(entityType: ClientWritableEntityType): string {
  const randomPart =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `evt_${entityType}_${randomPart}`;
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`)
    .join(',')}}`;
}

/**
 * Compares incoming event timestamp against local timestamp using Date.parse.
 * Returns true when incoming is newer than or equal to local (or when local has no timestamp).
 * Strictly protects newer local records from being overwritten by older remote events.
 */
export function shouldIncomingEventWin(
  incomingUpdatedAt: string,
  localUpdatedAt: string | undefined,
): boolean {
  if (!localUpdatedAt) return true;
  const incomingMs = Date.parse(incomingUpdatedAt);
  const localMs = Date.parse(localUpdatedAt);
  if (Number.isFinite(incomingMs) && Number.isFinite(localMs)) {
    return incomingMs >= localMs;
  }
  return incomingUpdatedAt >= localUpdatedAt;
}

function extractIntrinsicPayloadTimestamp(
  payload: Record<string, unknown>,
): string | undefined {
  let latest: string | undefined;
  let latestMs = -Infinity;
  for (const field of ['updatedAt', 'generatedAt', 'recordedAt'] as const) {
    const raw = payload[field];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latest = raw;
    }
  }
  return latest;
}

function maxIsoTimestamp(
  fallbackIso: string,
  ...candidates: Array<string | undefined>
): string {
  let bestIso = fallbackIso;
  let bestMs = Date.parse(fallbackIso);
  if (!Number.isFinite(bestMs)) {
    bestMs = -Infinity;
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const ms = Date.parse(candidate);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = candidate;
    }
  }
  return bestIso;
}

function nextMonotonicRelayIsoTimestamp(
  baseNowIso: string,
  ...previousTimestamps: Array<string | undefined>
): string {
  const parsedBase = Date.parse(baseNowIso);
  let targetMs = Number.isFinite(parsedBase) ? parsedBase : Date.now();
  for (const ts of previousTimestamps) {
    if (!ts) continue;
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed) && parsed >= targetMs) {
      targetMs = parsed + 1;
    }
  }
  return new Date(targetMs).toISOString();
}

function buildProfilePayload(state: PersistedAppState): Record<string, unknown> {
  return {
    schemaVersion: 1,
    isDemoMode: state.isDemoMode,
    programId: state.programId,
    currentCycleWeek: state.currentCycleWeek,
    userProfile: {
      heightCm: state.userProfile.heightCm,
      weightKg: state.userProfile.weightKg,
      bodyFatPct: state.userProfile.bodyFatPct,
      baseOneRm: { ...state.userProfile.baseOneRm },
    },
    trainingGoal: {
      primary: state.trainingGoal.primary,
      focusMuscles: [...state.trainingGoal.focusMuscles],
      sexForBenchmarks: state.trainingGoal.sexForBenchmarks,
      preferredBlockWeeks: state.trainingGoal.preferredBlockWeeks,
    },
    customDefaultWeeks: { ...state.customDefaultWeeks },
    weekLayoutOverrides: { ...state.weekLayoutOverrides },
    dietCycle: {
      startDateISO: state.dietCycle.startDateISO,
      weekOverride: state.dietCycle.weekOverride,
    },
    preferAlternatives: { ...state.settings.preferAlternatives },
    dismissedAiPlanRevisions: [...state.dismissedAiPlanRevisions],
    cycleHistory: state.cycleHistory.slice(0, 10).map((entry) => ({ ...entry })),
    dismissedCycleProposalIds: [...state.dismissedCycleProposalIds],
  };
}

/**
 * Extracts all client-writable domain entities from PersistedAppState.
 * Explicitly excludes aiPlan and aiCoachReport (single-owner: hub only).
 */
export function extractClientEntitiesFromState(
  state: PersistedAppState,
): Map<string, EntityRecordSnapshot> {
  const entities = new Map<string, EntityRecordSnapshot>();

  const register = (
    entityType: ClientWritableEntityType,
    entityKey: string,
    payload: Record<string, unknown>,
  ) => {
    const composite = makeEntityCompositeKey(entityType, entityKey);
    entities.set(composite, {
      entityType,
      entityKey,
      payload,
      hash: stableSerialize(payload),
    });
  };

  for (const log of state.weightLogs) {
    register('workout_session', log.id, log as unknown as Record<string, unknown>);
  }
  for (const log of state.f45Logs) {
    register('f45_session', log.id, log as unknown as Record<string, unknown>);
  }
  for (const log of state.ptLogs) {
    register('pt_session', log.id, log as unknown as Record<string, unknown>);
  }
  for (const log of state.recoveryLogs) {
    register('recovery_check', log.id, log as unknown as Record<string, unknown>);
  }
  for (const log of state.dietLogs) {
    register('diet_log', log.dateISO, log as unknown as Record<string, unknown>);
  }
  for (const [dateISO, log] of Object.entries(state.bodyCheckInLogs)) {
    register('body_checkin', dateISO, log as unknown as Record<string, unknown>);
  }
  for (const req of state.coachRequests) {
    register('coach_request', req.id, req as unknown as Record<string, unknown>);
  }

  register('profile_snapshot', 'current', buildProfilePayload(state));

  if (state.activeCycle) {
    register(
      'active_cycle',
      'current',
      state.activeCycle as unknown as Record<string, unknown>,
    );
  }

  for (const msg of state.chatMessages) {
    register(
      'chat_message',
      msg.messageId,
      msg as unknown as Record<string, unknown>,
    );
  }

  for (const memory of state.coachMemories) {
    register(
      'coach_memory',
      memory.memoryId,
      memory as unknown as Record<string, unknown>,
    );
  }

  if (state.chatSessionSummary) {
    register(
      'chat_session_summary',
      'current',
      state.chatSessionSummary as unknown as Record<string, unknown>,
    );
  }

  for (const [dateISO, plan] of Object.entries(state.dailyWorkoutPlans)) {
    register(
      'daily_workout_plan',
      dateISO,
      plan as unknown as Record<string, unknown>,
    );
  }

  for (const [dateISO, timeline] of Object.entries(state.dailyMealTimelines)) {
    register(
      'daily_meal_timeline',
      dateISO,
      timeline as unknown as Record<string, unknown>,
    );
  }

  if (state.dietProfile) {
    register(
      'diet_profile',
      'current',
      state.dietProfile as unknown as Record<string, unknown>,
    );
  }

  for (const [surfaceId, surface] of Object.entries(state.a2uiSurfaces)) {
    if (!surface) continue;
    register(
      'a2ui_surface',
      surfaceId,
      surface as unknown as Record<string, unknown>,
    );
  }

  for (const [schemaId, schema] of Object.entries(state.dynamicFormSchemas)) {
    register(
      'dynamic_form_schema',
      schemaId,
      schema as unknown as Record<string, unknown>,
    );
  }

  const latestDynamicRecordsByKey = new Map<string, DynamicRecord>();
  for (const rec of state.dynamicRecords) {
    const key = getDynamicRecordEntityKey(rec);
    const existing = latestDynamicRecordsByKey.get(key);
    if (
      !existing ||
      shouldIncomingEventWin(rec.recordedAt, existing.recordedAt)
    ) {
      latestDynamicRecordsByKey.set(key, rec);
    }
  }
  for (const [entityKey, rec] of latestDynamicRecordsByKey.entries()) {
    register(
      'dynamic_record',
      entityKey,
      rec as unknown as Record<string, unknown>,
    );
  }

  return entities;
}

/**
 * Coalesces outbound events by `${entityType}:${entityKey}`, keeping the latest edit.
 */
export function coalescePendingEvents(
  existing: readonly SyncEventInput[],
  incoming: readonly SyncEventInput[],
): SyncEventInput[] {
  const byKey = new Map<string, SyncEventInput>();
  for (const ev of existing) {
    if (!canRoleWriteEntity('client', ev.entityType)) continue;
    byKey.set(makeEntityCompositeKey(ev.entityType, ev.entityKey), ev);
  }
  for (const ev of incoming) {
    if (!canRoleWriteEntity('client', ev.entityType)) continue;
    byKey.set(makeEntityCompositeKey(ev.entityType, ev.entityKey), ev);
  }
  return Array.from(byKey.values());
}

function getLocalUpdatedAtForEntity(
  state: PersistedAppState,
  meta: RelaySyncMeta,
  entityType: SyncEntityType,
  entityKey: string,
): string | undefined {
  const composite = makeEntityCompositeKey(entityType, entityKey);
  const tracked = meta.entityUpdatedAt[composite];
  let intrinsic: string | undefined;

  if (entityType === 'workout_session') {
    intrinsic = state.weightLogs.find((w) => w.id === entityKey)?.updatedAt;
  } else if (entityType === 'body_checkin') {
    intrinsic = state.bodyCheckInLogs[entityKey]?.updatedAt;
  } else if (entityType === 'coach_request') {
    intrinsic = state.coachRequests.find((r) => r.id === entityKey)?.createdAt;
  } else if (entityType === 'chat_message') {
    intrinsic = state.chatMessages.find(
      (m) => m.messageId === entityKey,
    )?.createdAt;
  } else if (entityType === 'coach_memory') {
    intrinsic = state.coachMemories.find(
      (m) => m.memoryId === entityKey,
    )?.updatedAt;
  } else if (entityType === 'chat_session_summary') {
    intrinsic = state.chatSessionSummary?.updatedAt;
  } else if (entityType === 'daily_workout_plan') {
    intrinsic = state.dailyWorkoutPlans[entityKey]?.generatedAt;
  } else if (entityType === 'daily_meal_timeline') {
    intrinsic = state.dailyMealTimelines[entityKey]?.updatedAt;
  } else if (entityType === 'diet_profile') {
    intrinsic = state.dietProfile?.updatedAt;
  } else if (entityType === 'a2ui_surface') {
    intrinsic =
      state.a2uiSurfaces[entityKey as A2UISurfaceId]?.updatedAt;
  } else if (entityType === 'dynamic_form_schema') {
    intrinsic = state.dynamicFormSchemas[entityKey]?.updatedAt;
  } else if (entityType === 'dynamic_record') {
    for (const rec of state.dynamicRecords) {
      if (getDynamicRecordEntityKey(rec) !== entityKey) continue;
      if (!intrinsic || shouldIncomingEventWin(rec.recordedAt, intrinsic)) {
        intrinsic = rec.recordedAt;
      }
    }
  }

  if (tracked && intrinsic) {
    return shouldIncomingEventWin(tracked, intrinsic) ? tracked : intrinsic;
  }
  return tracked ?? intrinsic;
}

function upsertById<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const exists = list.some((entry) => entry.id === item.id);
  return exists
    ? list.map((entry) => (entry.id === item.id ? item : entry))
    : [...list, item];
}

function removeById<T extends { id: string }>(
  list: readonly T[],
  id: string,
): T[] {
  return list.filter((entry) => entry.id !== id);
}

function upsertChatMessageSorted(
  list: readonly ChatMessage[],
  incoming: ChatMessage,
): ChatMessage[] {
  const exists = list.some((entry) => entry.messageId === incoming.messageId);
  const next = exists
    ? list.map((entry) =>
        entry.messageId === incoming.messageId ? incoming : entry,
      )
    : [...list, incoming];
  return next.sort((a, b) => {
    const cmp = a.createdAt.localeCompare(b.createdAt);
    if (cmp !== 0) return cmp;
    return a.messageId.localeCompare(b.messageId);
  });
}

function clonePlainObject<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createRelaySyncManager(options: RelaySyncManagerOptions = {}) {
  const store = options.store ?? useWorkoutStore;
  const client = options.client ?? createRelaySyncClient();
  const storage = options.storage;
  const reconnectDelaysMs =
    options.reconnectDelaysMs && options.reconnectDelaysMs.length > 0
      ? options.reconnectDelaysMs
      : RELAY_RECONNECT_DELAYS_MS;
  const pingIntervalMs = Math.max(
    50,
    options.pingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS,
  );
  const getNowMs = options.nowMs ?? (() => Date.now());
  const checkOnline = options.isOnline ?? defaultIsOnline;
  const resolveWsCtor = (): RelayWebSocketConstructorLike | null => {
    if (options.WebSocketImpl !== undefined) {
      return options.WebSocketImpl;
    }
    if (typeof globalThis.WebSocket === 'function') {
      return globalThis.WebSocket as unknown as RelayWebSocketConstructorLike;
    }
    return null;
  };
  const patchUi =
    options.onUiPatch ??
    ((patch: Partial<RelaySyncUiState>) =>
      useRelaySyncUiStore.getState().patchStatus(patch));

  let isApplyingRemoteEvents = false;
  let syncInFlight: Promise<RelaySyncPassResult> | null = null;
  let syncQueuedAgain = false;
  let skipNextEffectSync = false;

  let wsDesired = false;
  let wsConnecting = false;
  let wsGeneration = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let activeSocket: RelayWebSocketLike | null = null;
  let activeSocketCleanup: (() => void) | null = null;

  function emitUiFromStorage(
    extra?: Partial<RelaySyncUiState>,
  ): void {
    const config = loadRelaySyncConfig(storage);
    const meta = loadRelaySyncMeta(storage);
    const pending = loadPendingRelayEvents(storage);
    const isPaired = isRelaySyncConfigured(config);
    patchUi({
      isPaired,
      pendingCount: pending.length,
      lastSyncAt: meta.lastSyncAt,
      lastServerSeq: meta.lastServerSeq,
      lastError: meta.lastError,
      relayUrl: config.relayUrl,
      deviceId: config.deviceId,
      deviceName: config.deviceName,
      ...extra,
    });
  }

  function clearWsTimers(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function detachSocket(closeSocket: boolean): void {
    const cleanup = activeSocketCleanup;
    const socket = activeSocket;
    activeSocketCleanup = null;
    activeSocket = null;
    if (cleanup) {
      cleanup();
    }
    if (closeSocket && socket) {
      try {
        socket.close(1000, 'client_disconnect');
      } catch {
        // Ignore already-closed socket
      }
    }
  }

  function handleAuthRevoked(message: string): void {
    wsDesired = false;
    wsConnecting = false;
    skipNextEffectSync = false;
    wsGeneration += 1;
    reconnectAttempt = 0;
    clearWsTimers();
    detachSocket(true);

    disableRelaySyncForReauth(storage);
    const meta = loadRelaySyncMeta(storage);
    saveRelaySyncMeta(
      {
        ...meta,
        needsRepairing: true,
        lastError: message,
      },
      storage,
    );

    emitUiFromStorage({
      connectionState: 'reauth_required',
      isPaired: false,
      isSyncing: false,
      lastError: message,
    });
    useRelaySyncUiStore.getState().bumpConfigVersion();
  }

  function scheduleWsReconnect(generation: number): void {
    if (!wsDesired || generation !== wsGeneration) return;
    if (reconnectTimer !== null) return;
    if (!checkOnline()) {
      emitUiFromStorage({ connectionState: 'offline' });
      return;
    }
    const config = loadRelaySyncConfig(storage);
    if (!isRelaySyncConfigured(config)) {
      return;
    }

    const idx = Math.min(reconnectAttempt, reconnectDelaysMs.length - 1);
    const delayMs = reconnectDelaysMs[idx] ?? 30_000;
    reconnectAttempt += 1;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!wsDesired || generation !== wsGeneration) return;
      void openWsCycle(generation);
    }, delayMs);
  }

  async function openWsCycle(generation: number): Promise<void> {
    if (!wsDesired || generation !== wsGeneration) return;

    const config = loadRelaySyncConfig(storage);
    if (!isRelaySyncConfigured(config)) {
      emitUiFromStorage({ connectionState: 'disconnected' });
      return;
    }

    if (!checkOnline()) {
      emitUiFromStorage({ connectionState: 'offline' });
      return;
    }

    const WsCtor = resolveWsCtor();
    if (!WsCtor) return;

    clearWsTimers();
    detachSocket(true);
    wsConnecting = true;
    emitUiFromStorage({ connectionState: 'connecting' });

    try {
      const ticketData = await client.issueWsTicket(config);
      if (!wsDesired || generation !== wsGeneration) {
        if (generation === wsGeneration) wsConnecting = false;
        return;
      }

      const wsUrl = toWebSocketUrl(config.relayUrl, ticketData.ticket);
      const ws = new WsCtor(wsUrl);
      activeSocket = ws;

      let handledClose = false;

      const handleDisconnect = (params?: {
        code?: number;
        forceClose?: boolean;
      }) => {
        if (handledClose || generation !== wsGeneration) return;
        handledClose = true;
        wsConnecting = false;

        if (pingTimer !== null) {
          clearInterval(pingTimer);
          pingTimer = null;
        }

        if (isAuthCloseCode(params?.code)) {
          handleAuthRevoked(
            '기기 연결이 해제됐어요. 허브에서 새 6자리 코드를 발급해 다시 연결해 주세요.',
          );
          return;
        }

        detachSocket(Boolean(params?.forceClose));

        if (!wsDesired) {
          emitUiFromStorage({ connectionState: 'disconnected' });
          return;
        }

        if (!checkOnline()) {
          emitUiFromStorage({ connectionState: 'offline' });
          return;
        }

        emitUiFromStorage({ connectionState: 'disconnected' });
        scheduleWsReconnect(generation);
      };

      const onOpen = () => {
        if (!wsDesired || generation !== wsGeneration || activeSocket !== ws) {
          return;
        }
        wsConnecting = false;
        reconnectAttempt = 0;
        emitUiFromStorage({ connectionState: 'connected', lastError: null });

        if (pingTimer !== null) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (!wsDesired || generation !== wsGeneration || activeSocket !== ws) {
            return;
          }
          if (ws.readyState !== WS_READY_STATE_OPEN) {
            handleDisconnect({ forceClose: true });
            return;
          }
          try {
            ws.send(JSON.stringify({ type: 'ping', ts: getNowMs() }));
          } catch {
            handleDisconnect({ forceClose: true });
          }
        }, pingIntervalMs);
      };

      const onMessage = (event: { data: unknown }) => {
        if (!wsDesired || generation !== wsGeneration || activeSocket !== ws) {
          return;
        }
        if (typeof event.data !== 'string') return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }

        const msgType = typeof parsed.type === 'string' ? parsed.type : '';
        if (msgType === 'hello') {
          reconnectAttempt = 0;
          emitUiFromStorage({ connectionState: 'connected' });
          return;
        }
        if (msgType === 'revoked') {
          handleAuthRevoked(
            '기기 연결이 해제됐어요. 허브에서 새 6자리 코드를 발급해 다시 연결해 주세요.',
          );
          return;
        }
        if (msgType === 'sync_available' || msgType === 'events_available') {
          void syncNow();
        }
      };

      const onClose = (event?: { code?: number; reason?: string }) => {
        handleDisconnect({ code: event?.code, forceClose: false });
      };

      const onError = () => {
        handleDisconnect({ forceClose: true });
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose);
      ws.addEventListener('error', onError);

      activeSocketCleanup = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('message', onMessage);
        ws.removeEventListener('close', onClose);
        ws.removeEventListener('error', onError);
      };
    } catch (error) {
      if (generation === wsGeneration) {
        wsConnecting = false;
      }
      if (!wsDesired || generation !== wsGeneration) return;
      if (error instanceof RelaySyncError && error.isAuthError) {
        handleAuthRevoked(error.message);
        return;
      }
      emitUiFromStorage({
        connectionState: checkOnline() ? 'disconnected' : 'offline',
      });
      scheduleWsReconnect(generation);
    }
  }

  function connectWebSocket(): void {
    const config = loadRelaySyncConfig(storage);
    if (!isRelaySyncConfigured(config)) return;
    if (
      wsDesired &&
      (wsConnecting ||
        (activeSocket &&
          (activeSocket.readyState === WS_READY_STATE_CONNECTING ||
            activeSocket.readyState === WS_READY_STATE_OPEN)))
    ) {
      return;
    }
    wsDesired = true;
    wsGeneration += 1;
    reconnectAttempt = 0;
    void openWsCycle(wsGeneration);
  }

  function disconnectWebSocket(): void {
    wsDesired = false;
    wsConnecting = false;
    wsGeneration += 1;
    reconnectAttempt = 0;
    clearWsTimers();
    detachSocket(true);
    const meta = loadRelaySyncMeta(storage);
    if (!meta.needsRepairing) {
      emitUiFromStorage({
        connectionState: checkOnline() ? 'disconnected' : 'offline',
      });
    }
  }

  /**
   * Computes local entity diffs against persisted synced hashes and queues them
   * into the coalesced offline pendingEvents store.
   */
  function captureLocalChanges(optionsArg?: {
    excludeCompositeKeys?: ReadonlySet<string>;
    includeAllWhenUnsynced?: boolean;
  }): SyncEventInput[] {
    if (isApplyingRemoteEvents) return [];

    const config = loadRelaySyncConfig(storage);
    if (!isRelaySyncConfigured(config)) return [];

    const state = store.getState();
    // Never capture or push demo sample records to Relay
    if (state.isDemoMode) return [];

    const nowIso = new Date(getNowMs()).toISOString();
    const meta = loadRelaySyncMeta(storage);
    // Do not capture local diffs before the initial pull from server completes
    if (!meta.initialPullCompleted) return [];
    const currentEntities = extractClientEntitiesFromState(state);
    const nextEvents: SyncEventInput[] = [];
    const nextHashes: Record<string, string> = { ...meta.syncedHashes };
    const nextUpdatedAt: Record<string, string> = { ...meta.entityUpdatedAt };

    for (const [composite, snapshot] of currentEntities.entries()) {
      if (optionsArg?.excludeCompositeKeys?.has(composite)) {
        nextHashes[composite] = snapshot.hash;
        continue;
      }

      const prevHash = meta.syncedHashes[composite];
      const changed = optionsArg?.includeAllWhenUnsynced
        ? prevHash === undefined || prevHash !== snapshot.hash
        : prevHash !== snapshot.hash;

      if (!changed) continue;

      assertNoSecretKeysInPayload(snapshot.payload, `local_diff.${composite}`);

      const eventUpdatedAt = maxIsoTimestamp(
        nowIso,
        extractIntrinsicPayloadTimestamp(snapshot.payload),
        meta.entityUpdatedAt[composite],
      );

      nextEvents.push({
        eventId: createEventId(snapshot.entityType),
        entityType: snapshot.entityType,
        entityKey: snapshot.entityKey,
        payload: snapshot.payload,
        clientUpdatedAt: eventUpdatedAt,
      });
      nextHashes[composite] = snapshot.hash;
      nextUpdatedAt[composite] = eventUpdatedAt;
    }

    // Detect deletions for previously synced entities that are no longer present locally
    for (const prevComposite of Object.keys(meta.syncedHashes)) {
      if (currentEntities.has(prevComposite)) continue;
      if (optionsArg?.excludeCompositeKeys?.has(prevComposite)) {
        delete nextHashes[prevComposite];
        continue;
      }
      const sepIndex = prevComposite.indexOf(':');
      if (sepIndex <= 0) continue;
      const entityType = prevComposite.slice(0, sepIndex) as ClientWritableEntityType;
      const entityKey = prevComposite.slice(sepIndex + 1);
      if (!canRoleWriteEntity('client', entityType) || !entityKey) continue;

      const deleteUpdatedAt = nextMonotonicRelayIsoTimestamp(
        nowIso,
        meta.entityUpdatedAt[prevComposite],
      );

      nextEvents.push({
        eventId: createEventId(entityType),
        entityType,
        entityKey,
        payload: null,
        deleted: true,
        clientUpdatedAt: deleteUpdatedAt,
      });
      delete nextHashes[prevComposite];
      nextUpdatedAt[prevComposite] = deleteUpdatedAt;
    }

    if (nextEvents.length > 0) {
      const existingPending = loadPendingRelayEvents(storage);
      const coalesced = coalescePendingEvents(existingPending, nextEvents);
      savePendingRelayEvents(coalesced, storage);
      saveRelaySyncMeta(
        {
          ...meta,
          syncedHashes: nextHashes,
          entityUpdatedAt: nextUpdatedAt,
        },
        storage,
      );
      emitUiFromStorage({ pendingCount: coalesced.length });
    } else if (optionsArg?.excludeCompositeKeys) {
      saveRelaySyncMeta(
        {
          ...meta,
          syncedHashes: nextHashes,
          entityUpdatedAt: nextUpdatedAt,
        },
        storage,
      );
    }

    return nextEvents;
  }

  function applyPulledEventsToStore(
    events: readonly StoredSyncEvent[],
    meta: RelaySyncMeta,
    nowIso: string,
  ): {
    nextMeta: RelaySyncMeta;
    appliedCompositeKeys: Set<string>;
    winningRemoteUpdatedAtByKey: Map<string, string>;
    aiPlanUpdated: boolean;
    aiCoachUpdated: boolean;
  } {
    const appliedCompositeKeys = new Set<string>();
    const winningRemoteUpdatedAtByKey = new Map<string, string>();
    const nextEntityUpdatedAt: Record<string, string> = {
      ...meta.entityUpdatedAt,
    };
    let aiPlanUpdated = false;
    let aiCoachUpdated = false;
    let maxSeq = meta.lastServerSeq;

    // Keep latest event per entityType:entityKey in serverSeq order
    const sorted = [...events].sort((a, b) => a.serverSeq - b.serverSeq);

    isApplyingRemoteEvents = true;
    try {
      store.getState().applyRelayStatePatch((prev) => {
        let weightLogs = prev.weightLogs;
        let f45Logs = prev.f45Logs;
        let ptLogs = prev.ptLogs;
        let recoveryLogs = prev.recoveryLogs;
        let dietLogs = prev.dietLogs;
        let bodyCheckInLogs = prev.bodyCheckInLogs;
        let coachRequests = prev.coachRequests;
        let activeCycle = prev.activeCycle;
        let aiPlan = prev.aiPlan;
        let aiCoachReport = prev.aiCoachReport;
        let syncMeta = prev.syncMeta;

        let userProfile = prev.userProfile;
        let trainingGoal = prev.trainingGoal;
        let programId = prev.programId;
        let currentCycleWeek = prev.currentCycleWeek;
        let customDefaultWeeks = prev.customDefaultWeeks;
        let weekLayoutOverrides = prev.weekLayoutOverrides;
        let dietCycle = prev.dietCycle;
        let settings = prev.settings;
        let dismissedAiPlanRevisions = prev.dismissedAiPlanRevisions;
        let cycleHistory = prev.cycleHistory;
        let dismissedCycleProposalIds = prev.dismissedCycleProposalIds;
        let isDemoMode = prev.isDemoMode;
        let chatMessages = prev.chatMessages;
        let coachMemories = prev.coachMemories;
        let chatSessionSummary = prev.chatSessionSummary;
        let dailyWorkoutPlans = prev.dailyWorkoutPlans;
        let dailyMealTimelines = prev.dailyMealTimelines;
        let dietProfile = prev.dietProfile;
        let a2uiSurfaces = prev.a2uiSurfaces;
        let a2uiSurfaceHistory = prev.a2uiSurfaceHistory;
        let dynamicFormSchemas = prev.dynamicFormSchemas;
        let dynamicRecords = prev.dynamicRecords;

        let mutated = false;

        for (const event of sorted) {
          if (event.serverSeq > maxSeq) {
            maxSeq = event.serverSeq;
          }

          const composite = makeEntityCompositeKey(
            event.entityType,
            event.entityKey,
          );

          // Hub-only AI artifacts: single ownership by Hub, validated via shared Zod schemas
          if (event.entityType === 'ai_plan') {
            if (event.deleted || event.payload === null) continue;
            const parsed = AiPlanSchema.safeParse(event.payload);
            if (!parsed.success) continue;
            const isNewRevision = aiPlan?.revision !== parsed.data.revision;
            aiPlan = parsed.data;
            syncMeta = {
              ...syncMeta,
              lastPullAt: nowIso,
              lastAiPlanStatus: 'loaded',
              lastAiPlanAppliedAt:
                isNewRevision || !syncMeta.lastAiPlanAppliedAt
                  ? nowIso
                  : syncMeta.lastAiPlanAppliedAt,
              lastError: null,
            };
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            appliedCompositeKeys.add(composite);
            aiPlanUpdated = true;
            mutated = true;
            continue;
          }

          if (event.entityType === 'ai_coach') {
            if (event.deleted || event.payload === null) continue;
            const parsed = AiCoachReportSchema.safeParse(event.payload);
            if (!parsed.success) continue;
            const isNewRevision =
              aiCoachReport?.revision !== parsed.data.revision;
            aiCoachReport = parsed.data;
            syncMeta = {
              ...syncMeta,
              lastPullAt: nowIso,
              lastAiCoachStatus: 'loaded',
              lastAiCoachAppliedAt:
                isNewRevision || !syncMeta.lastAiCoachAppliedAt
                  ? nowIso
                  : syncMeta.lastAiCoachAppliedAt,
              lastError: null,
            };
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            appliedCompositeKeys.add(composite);
            aiCoachUpdated = true;
            mutated = true;
            continue;
          }

          // User-authored entities: protect newer local edits via Date.parse timestamp check
          const localTs = getLocalUpdatedAtForEntity(
            {
              ...prev,
              weightLogs,
              bodyCheckInLogs,
              coachRequests,
              chatMessages,
              coachMemories,
              chatSessionSummary,
              dailyWorkoutPlans,
              dailyMealTimelines,
              dietProfile,
              a2uiSurfaces,
              dynamicFormSchemas,
              dynamicRecords,
            },
            {
              ...meta,
              entityUpdatedAt: nextEntityUpdatedAt,
            },
            event.entityType,
            event.entityKey,
          );

          if (!shouldIncomingEventWin(event.clientUpdatedAt, localTs)) {
            continue;
          }

          if (event.entityType === 'workout_session') {
            if (event.deleted || event.payload === null) {
              weightLogs = removeById(weightLogs, event.entityKey);
            } else {
              const parsed = WeightSessionLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              weightLogs = upsertById(weightLogs, parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'f45_session') {
            if (event.deleted || event.payload === null) {
              f45Logs = removeById(f45Logs, event.entityKey);
            } else {
              const parsed = F45SessionLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              f45Logs = upsertById(f45Logs, parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'pt_session') {
            if (event.deleted || event.payload === null) {
              ptLogs = removeById(ptLogs, event.entityKey);
            } else {
              const parsed = PtSessionLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              ptLogs = upsertById(ptLogs, parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'recovery_check') {
            if (event.deleted || event.payload === null) {
              recoveryLogs = removeById(recoveryLogs, event.entityKey);
            } else {
              const parsed = RecoveryCheckLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              recoveryLogs = upsertById(recoveryLogs, parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'diet_log') {
            if (event.deleted || event.payload === null) {
              dietLogs = dietLogs.filter(
                (entry) => entry.dateISO !== event.entityKey,
              );
            } else {
              const parsed = DietDayLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              const exists = dietLogs.some(
                (entry) => entry.dateISO === parsed.data.dateISO,
              );
              dietLogs = exists
                ? dietLogs.map((entry) =>
                    entry.dateISO === parsed.data.dateISO ? parsed.data : entry,
                  )
                : [...dietLogs, parsed.data];
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'body_checkin') {
            if (event.deleted || event.payload === null) {
              const copy = { ...bodyCheckInLogs };
              delete copy[event.entityKey];
              bodyCheckInLogs = copy;
            } else {
              const parsed = DailyBodyCheckInLogSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              bodyCheckInLogs = {
                ...bodyCheckInLogs,
                [parsed.data.dateISO]: parsed.data,
              };
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'coach_request') {
            if (event.deleted || event.payload === null) {
              coachRequests = removeById(coachRequests, event.entityKey);
            } else {
              const parsed = CoachRequestSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              coachRequests = upsertById(coachRequests, parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'active_cycle') {
            if (event.deleted || event.payload === null) {
              activeCycle = null;
            } else {
              const parsed = ActiveMesocycleSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              activeCycle = parsed.data;
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'profile_snapshot') {
            if (event.deleted || event.payload === null) continue;
            const parsed = RelayProfileSnapshotSchema.safeParse(event.payload);
            if (!parsed.success) continue;
            const data = parsed.data;
            userProfile = data.userProfile;
            trainingGoal = data.trainingGoal;
            programId = data.programId;
            currentCycleWeek = data.currentCycleWeek;
            if (data.isDemoMode !== undefined) isDemoMode = data.isDemoMode;
            if (data.customDefaultWeeks) customDefaultWeeks = data.customDefaultWeeks;
            if (data.weekLayoutOverrides) weekLayoutOverrides = data.weekLayoutOverrides;
            if (data.dietCycle) dietCycle = data.dietCycle;
            if (data.preferAlternatives) {
              settings = {
                ...settings,
                preferAlternatives: { ...data.preferAlternatives },
              };
            }
            if (data.dismissedAiPlanRevisions) {
              dismissedAiPlanRevisions = data.dismissedAiPlanRevisions;
            }
            if (data.cycleHistory) cycleHistory = data.cycleHistory;
            if (data.dismissedCycleProposalIds) {
              dismissedCycleProposalIds = data.dismissedCycleProposalIds;
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'chat_message') {
            if (event.deleted || event.payload === null) {
              chatMessages = chatMessages.filter(
                (item) => item.messageId !== event.entityKey,
              );
            } else {
              if (
                findPrototypePollutionPaths(event.payload, 'chat_message')
                  .length > 0
              ) {
                continue;
              }
              const parsed = ChatMessageSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              chatMessages = upsertChatMessageSorted(
                chatMessages,
                clonePlainObject(parsed.data),
              );
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'coach_memory') {
            if (event.deleted || event.payload === null) {
              coachMemories = coachMemories.filter(
                (item) => item.memoryId !== event.entityKey,
              );
            } else {
              if (
                findPrototypePollutionPaths(event.payload, 'coach_memory')
                  .length > 0
              ) {
                continue;
              }
              const parsed = CoachMemoryItemSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              const incomingMem: CoachMemoryItem = clonePlainObject(parsed.data);
              if (incomingMem.archived) {
                coachMemories = coachMemories.filter(
                  (item) => item.memoryId !== incomingMem.memoryId,
                );
              } else {
                const exists = coachMemories.some(
                  (item) => item.memoryId === incomingMem.memoryId,
                );
                coachMemories = exists
                  ? coachMemories.map((item) =>
                      item.memoryId === incomingMem.memoryId
                        ? incomingMem
                        : item,
                    )
                  : [incomingMem, ...coachMemories];
              }
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'chat_session_summary') {
            if (event.deleted || event.payload === null) {
              chatSessionSummary = null;
            } else {
              if (
                findPrototypePollutionPaths(
                  event.payload,
                  'chat_session_summary',
                ).length > 0
              ) {
                continue;
              }
              const parsed = ChatSessionSummarySchema.safeParse(event.payload);
              if (!parsed.success) continue;
              chatSessionSummary = clonePlainObject(parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'daily_workout_plan') {
            if (event.deleted || event.payload === null) {
              const copy = { ...dailyWorkoutPlans };
              delete copy[event.entityKey];
              dailyWorkoutPlans = copy;
            } else {
              if (
                findPrototypePollutionPaths(
                  event.payload,
                  'daily_workout_plan',
                ).length > 0
              ) {
                continue;
              }
              const parsed = DailyWorkoutPlanSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              dailyWorkoutPlans = {
                ...dailyWorkoutPlans,
                [parsed.data.dateISO]: clonePlainObject(parsed.data),
              };
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'daily_meal_timeline') {
            if (event.deleted || event.payload === null) {
              const copy = { ...dailyMealTimelines };
              delete copy[event.entityKey];
              dailyMealTimelines = copy;
            } else {
              if (
                findPrototypePollutionPaths(
                  event.payload,
                  'daily_meal_timeline',
                ).length > 0
              ) {
                continue;
              }
              const parsed = DailyMealTimelineSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              dailyMealTimelines = {
                ...dailyMealTimelines,
                [parsed.data.dateISO]: clonePlainObject(parsed.data),
              };
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'diet_profile') {
            if (event.deleted || event.payload === null) {
              dietProfile = null;
            } else {
              if (
                findPrototypePollutionPaths(event.payload, 'diet_profile')
                  .length > 0
              ) {
                continue;
              }
              const parsed = DietProfileSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              dietProfile = clonePlainObject(parsed.data);
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'a2ui_surface') {
            if (event.deleted || event.payload === null) {
              const copy = { ...a2uiSurfaces };
              delete copy[event.entityKey as A2UISurfaceId];
              a2uiSurfaces = copy;
            } else {
              if (
                findPrototypePollutionPaths(event.payload, 'a2ui_surface')
                  .length > 0
              ) {
                continue;
              }
              const parsed = A2UISurfaceSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              const incomingSurface = clonePlainObject(parsed.data);
              const surfaceId = incomingSurface.surfaceId;
              const prevSurface = a2uiSurfaces[surfaceId];
              if (
                prevSurface &&
                stableSerialize(prevSurface) !== stableSerialize(incomingSurface)
              ) {
                const prevHistory = a2uiSurfaceHistory[surfaceId] ?? [];
                a2uiSurfaceHistory = {
                  ...a2uiSurfaceHistory,
                  [surfaceId]: [clonePlainObject(prevSurface), ...prevHistory].slice(
                    0,
                    5,
                  ),
                };
              }
              a2uiSurfaces = {
                ...a2uiSurfaces,
                [surfaceId]: incomingSurface,
              };
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'dynamic_form_schema') {
            if (event.deleted || event.payload === null) {
              const copy = { ...dynamicFormSchemas };
              delete copy[event.entityKey];
              dynamicFormSchemas = copy;
            } else {
              if (
                findPrototypePollutionPaths(
                  event.payload,
                  'dynamic_form_schema',
                ).length > 0
              ) {
                continue;
              }
              const parsed = DynamicFormSchemaDefSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              dynamicFormSchemas = {
                ...dynamicFormSchemas,
                [parsed.data.schemaId]: clonePlainObject(parsed.data),
              };
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }

          if (event.entityType === 'dynamic_record') {
            if (event.deleted || event.payload === null) {
              dynamicRecords = dynamicRecords.filter(
                (rec) => getDynamicRecordEntityKey(rec) !== event.entityKey,
              );
            } else {
              if (
                findPrototypePollutionPaths(event.payload, 'dynamic_record')
                  .length > 0
              ) {
                continue;
              }
              const parsed = DynamicRecordSchema.safeParse(event.payload);
              if (!parsed.success) continue;
              const incomingRecord = clonePlainObject(parsed.data);
              const incomingKey = getDynamicRecordEntityKey(incomingRecord);
              const filtered = dynamicRecords.filter((rec) => {
                const recKey = getDynamicRecordEntityKey(rec);
                return recKey !== incomingKey && recKey !== event.entityKey;
              });
              dynamicRecords = [incomingRecord, ...filtered];
            }
            nextEntityUpdatedAt[composite] = event.clientUpdatedAt;
            winningRemoteUpdatedAtByKey.set(composite, event.clientUpdatedAt);
            appliedCompositeKeys.add(composite);
            mutated = true;
            continue;
          }
        }

        if (!mutated) return null;

        return {
          weightLogs,
          f45Logs,
          ptLogs,
          recoveryLogs,
          dietLogs,
          bodyCheckInLogs,
          coachRequests,
          activeCycle,
          aiPlan,
          aiCoachReport,
          syncMeta,
          userProfile,
          trainingGoal,
          programId,
          currentCycleWeek,
          customDefaultWeeks,
          weekLayoutOverrides,
          dietCycle,
          settings,
          dismissedAiPlanRevisions,
          cycleHistory,
          dismissedCycleProposalIds,
          isDemoMode,
          chatMessages,
          coachMemories,
          chatSessionSummary,
          dailyWorkoutPlans,
          dailyMealTimelines,
          dietProfile,
          a2uiSurfaces,
          a2uiSurfaceHistory,
          dynamicFormSchemas,
          dynamicRecords,
        };
      });
    } finally {
      isApplyingRemoteEvents = false;
    }

    // Refresh syncedHashes for applied remote entities so we don't echo them back as local diffs
    const latestEntities = extractClientEntitiesFromState(store.getState());
    const nextSyncedHashes: Record<string, string> = { ...meta.syncedHashes };
    for (const composite of appliedCompositeKeys) {
      const snap = latestEntities.get(composite);
      if (snap) {
        nextSyncedHashes[composite] = snap.hash;
      } else {
        delete nextSyncedHashes[composite];
      }
    }

    const nextMeta: RelaySyncMeta = {
      ...meta,
      lastServerSeq: maxSeq,
      entityUpdatedAt: nextEntityUpdatedAt,
      syncedHashes: nextSyncedHashes,
    };

    return {
      nextMeta,
      appliedCompositeKeys,
      winningRemoteUpdatedAtByKey,
      aiPlanUpdated,
      aiCoachUpdated,
    };
  }

  function pruneSupersededPendingEvents(
    winningRemoteUpdatedAtByKey: ReadonlyMap<string, string>,
  ): void {
    if (winningRemoteUpdatedAtByKey.size === 0) return;
    const currentPending = loadPendingRelayEvents(storage);
    if (currentPending.length === 0) return;

    const filtered = currentPending.filter((ev) => {
      const composite = makeEntityCompositeKey(ev.entityType, ev.entityKey);
      const remoteUpdatedAt = winningRemoteUpdatedAtByKey.get(composite);
      if (!remoteUpdatedAt) return true;
      // Drop queued local event if the winning remote event is newer than or equal to it
      return !shouldIncomingEventWin(remoteUpdatedAt, ev.clientUpdatedAt);
    });

    if (filtered.length !== currentPending.length) {
      savePendingRelayEvents(filtered, storage);
      emitUiFromStorage({ pendingCount: filtered.length });
    }
  }

  function clearDemoSeedBeforeRemoteApply(): void {
    isApplyingRemoteEvents = true;
    try {
      store.getState().applyRelayStatePatch(() => ({
        isDemoMode: false,
        currentCycleWeek: 1,
        selectedDayOverride: null,
        pendingCnsTrimForDay: null,
        weightLogs: [],
        f45Logs: [],
        ptLogs: [],
        recoveryLogs: [],
        dietLogs: [],
        bodyCheckInLogs: {},
        coachRequests: [],
        activeCycle: null,
        cycleHistory: [],
        aiPlan: null,
        aiCoachReport: null,
        activeSession: null,
        lastCompletedSummary: null,
        hiitPlans: {},
        liftChoices: {},
        chatMessages: [],
        coachMemories: [],
        chatSessionSummary: null,
        dailyWorkoutPlans: {},
        dailyMealTimelines: {},
        dietProfile: null,
        a2uiSurfaces: {},
        a2uiSurfaceHistory: {},
        hiddenA2uiSurfaceIds: [],
        dynamicFormSchemas: {},
        dynamicRecords: [],
        appliedProposals: {},
      }));
    } finally {
      isApplyingRemoteEvents = false;
    }
  }

  async function pullAllSince(
    config: RelaySyncConfig,
    startAfterSeq: number,
  ): Promise<{
    pulledEvents: StoredSyncEvent[];
    latestSeq: number;
  }> {
    let cursor = Math.max(0, startAfterSeq);
    let latestSeq = cursor;
    const pulledEvents: StoredSyncEvent[] = [];

    for (let page = 0; page < 200; page += 1) {
      const res = await client.pullEvents(
        config,
        cursor,
        SYNC_PULL_DEFAULT_LIMIT,
      );
      if (res.events.length > 0) {
        pulledEvents.push(...res.events);
        const maxPageSeq = res.events.reduce(
          (max, ev) => Math.max(max, ev.serverSeq),
          cursor,
        );
        latestSeq = Math.max(latestSeq, res.latestSeq, maxPageSeq);
        if (!res.hasMore || maxPageSeq <= cursor) {
          break;
        }
        cursor = maxPageSeq;
      } else {
        latestSeq = Math.max(latestSeq, res.latestSeq);
        break;
      }
    }

    return { pulledEvents, latestSeq };
  }

  async function pushPendingQueue(
    config: RelaySyncConfig,
  ): Promise<{ pushedCount: number; latestSeq: number }> {
    let pending = loadPendingRelayEvents(storage).filter((ev) =>
      canRoleWriteEntity('client', ev.entityType),
    );
    let pushedCount = 0;
    let latestSeq = loadRelaySyncMeta(storage).lastServerSeq;

    while (pending.length > 0) {
      const batch = pending.slice(0, SYNC_PUSH_MAX_EVENTS);
      const ack = await client.pushEvents(config, batch);
      pushedCount += ack.acceptedCount + ack.duplicateCount;
      latestSeq = Math.max(latestSeq, ack.latestSeq);

      const ackedIds = new Set(ack.events.map((item) => item.eventId));
      // Reload in case new local edits arrived during flight
      const latestPending = loadPendingRelayEvents(storage);
      pending = latestPending.filter((ev) => !ackedIds.has(ev.eventId));
      savePendingRelayEvents(pending, storage);
      emitUiFromStorage({ pendingCount: pending.length });

      if (ackedIds.size === 0) break;
    }

    return { pushedCount, latestSeq };
  }

  async function runSingleSyncPass(): Promise<RelaySyncPassResult> {
    const config = loadRelaySyncConfig(storage);
    if (!isRelaySyncConfigured(config)) {
      return {
        ok: true,
        skipped: true,
        pulledCount: 0,
        pushedCount: 0,
        latestSeq: loadRelaySyncMeta(storage).lastServerSeq,
        aiPlanUpdated: false,
        aiCoachUpdated: false,
      };
    }

    const startMeta = loadRelaySyncMeta(storage);
    const isInitialPull = !startMeta.initialPullCompleted;

    // Capture local diffs before pull ONLY after initial pull has already completed
    // so a fresh device never queues default state ahead of pulling real server state.
    if (!isInitialPull) {
      captureLocalChanges();
    }

    if (!checkOnline()) {
      emitUiFromStorage({ connectionState: 'offline', isSyncing: false });
      return {
        ok: false,
        skipped: true,
        pulledCount: 0,
        pushedCount: 0,
        latestSeq: startMeta.lastServerSeq,
        aiPlanUpdated: false,
        aiCoachUpdated: false,
      };
    }

    emitUiFromStorage({ isSyncing: true, connectionState: 'syncing' });

    try {
      // 1. Pull events (full pull from 0 until initialPullCompleted is true, else incremental)
      const pullAfterSeq = isInitialPull ? 0 : startMeta.lastServerSeq;
      const { pulledEvents, latestSeq: pulledLatestSeq } = await pullAllSince(
        config,
        pullAfterSeq,
      );

      // Re-read meta after async pull so concurrent local edits made during pull are preserved
      const latestMeta = loadRelaySyncMeta(storage);
      const wasDemoMode = store.getState().isDemoMode;
      const nowIso = new Date(getNowMs()).toISOString();
      let updatedMeta = latestMeta;
      let aiPlanUpdated = false;
      let aiCoachUpdated = false;
      const serverKeys = new Set<string>();

      if (pulledEvents.length > 0) {
        // Clear demo sample logs whenever a demo-mode device receives real server events
        if (wasDemoMode) {
          clearDemoSeedBeforeRemoteApply();
        }
        const applied = applyPulledEventsToStore(pulledEvents, latestMeta, nowIso);
        updatedMeta = applied.nextMeta;
        aiPlanUpdated = applied.aiPlanUpdated;
        aiCoachUpdated = applied.aiCoachUpdated;
        for (const key of applied.appliedCompositeKeys) {
          serverKeys.add(key);
        }
        pruneSupersededPendingEvents(applied.winningRemoteUpdatedAtByKey);
      }

      if (wasDemoMode && pulledEvents.length > 0) {
        // Demo seed was replaced with real server records; align hashes without uploading defaults
        const currentEntities = extractClientEntitiesFromState(store.getState());
        const alignedHashes: Record<string, string> = {};
        for (const [composite, snap] of currentEntities.entries()) {
          alignedHashes[composite] = snap.hash;
        }
        updatedMeta = {
          ...updatedMeta,
          syncedHashes: alignedHashes,
        };
      } else if (wasDemoMode && pulledEvents.length === 0) {
        // Keep syncedHashes empty while still in demo mode so later live reset never emits demo tombstones
        updatedMeta = {
          ...updatedMeta,
          syncedHashes: {},
        };
      }

      updatedMeta = {
        ...updatedMeta,
        lastServerSeq: Math.max(updatedMeta.lastServerSeq, pulledLatestSeq),
        initialPullCompleted: true,
      };
      saveRelaySyncMeta(updatedMeta, storage);

      // On first completed pull for a real (non-demo) device, enqueue local-only records missing on server
      if (isInitialPull && !wasDemoMode) {
        captureLocalChanges({
          excludeCompositeKeys: serverKeys,
          includeAllWhenUnsynced: true,
        });
      }

      // 2. Push queued local events
      const { pushedCount, latestSeq: pushedLatestSeq } =
        await pushPendingQueue(config);

      const finalLatestSeq = Math.max(
        updatedMeta.lastServerSeq,
        pushedLatestSeq,
      );
      const finalSyncAt = new Date(getNowMs()).toISOString();
      saveRelaySyncMeta(
        {
          ...loadRelaySyncMeta(storage),
          lastServerSeq: finalLatestSeq,
          lastSyncAt: finalSyncAt,
          lastError: null,
          needsRepairing: false,
          initialPullCompleted: true,
        },
        storage,
      );

      const nextWsState: RelayConnectionUiState =
        activeSocket && activeSocket.readyState === WS_READY_STATE_OPEN
          ? 'connected'
          : 'disconnected';

      emitUiFromStorage({
        isSyncing: false,
        connectionState: nextWsState,
        lastError: null,
      });

      return {
        ok: true,
        pulledCount: pulledEvents.length,
        pushedCount,
        latestSeq: finalLatestSeq,
        aiPlanUpdated,
        aiCoachUpdated,
      };
    } catch (error) {
      if (
        error instanceof RelaySyncError &&
        isAuthFailureStatus(error.status)
      ) {
        handleAuthRevoked(error.message);
        return {
          ok: false,
          pulledCount: 0,
          pushedCount: 0,
          latestSeq: loadRelaySyncMeta(storage).lastServerSeq,
          aiPlanUpdated: false,
          aiCoachUpdated: false,
          authError: true,
          error: error.message,
        };
      }

      const message =
        error instanceof RelaySyncError
          ? error.message
          : 'Relay 동기화 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.';
      const meta = loadRelaySyncMeta(storage);
      saveRelaySyncMeta({ ...meta, lastError: message }, storage);
      emitUiFromStorage({
        isSyncing: false,
        connectionState: checkOnline() ? 'error' : 'offline',
        lastError: message,
      });
      return {
        ok: false,
        pulledCount: 0,
        pushedCount: 0,
        latestSeq: meta.lastServerSeq,
        aiPlanUpdated: false,
        aiCoachUpdated: false,
        error: message,
      };
    }
  }

  async function syncNow(): Promise<RelaySyncPassResult> {
    if (syncInFlight) {
      syncQueuedAgain = true;
      return syncInFlight;
    }

    const run = (async (): Promise<RelaySyncPassResult> => {
      let lastResult: RelaySyncPassResult;
      do {
        syncQueuedAgain = false;
        lastResult = await runSingleSyncPass();
        if (!lastResult.ok) break;
      } while (syncQueuedAgain);
      return lastResult;
    })();

    syncInFlight = run;
    try {
      return await run;
    } finally {
      syncInFlight = null;
    }
  }

  /**
   * Pairs this device using a 6-character code, performs initial full pull (afterSeq=0),
   * pushes local-only records that are missing from server, and connects WebSocket.
   */
  async function pairWithCode(params: {
    relayUrl: string;
    code: string;
    deviceName?: string;
  }): Promise<PairDeviceResult> {
    const validatedUrl = validateRelayUrl(params.relayUrl);
    if (!validatedUrl.ok) {
      return { ok: false, error: validatedUrl.error };
    }

    const prevConfig = loadRelaySyncConfig(storage);
    const prevMeta = loadRelaySyncMeta(storage);
    const isSameRelay = Boolean(
      prevConfig.relayUrl && prevConfig.relayUrl === validatedUrl.url,
    );

    const deviceId = getOrCreateDeviceId(storage);
    const deviceName =
      params.deviceName?.trim().slice(0, 80) || inferDefaultDeviceName();

    emitUiFromStorage({
      isSyncing: true,
      connectionState: 'connecting',
      lastError: null,
    });

    let claimed: Awaited<ReturnType<RelaySyncClient['claimPairingCode']>>;
    try {
      claimed = await client.claimPairingCode(validatedUrl.url, {
        code: params.code,
        deviceId,
        deviceName,
        deviceRole: 'mobile',
      });
    } catch (error) {
      const message =
        error instanceof RelaySyncError
          ? error.message
          : '허브 페어링에 실패했어요. Relay 주소와 코드를 확인해 주세요.';
      emitUiFromStorage({
        isSyncing: false,
        connectionState: 'error',
        lastError: message,
      });
      return { ok: false, error: message };
    }

    const pairedAt = new Date(getNowMs()).toISOString();
    const nextConfig: RelaySyncConfig = {
      relayUrl: validatedUrl.url,
      deviceId: claimed.deviceId,
      deviceToken: claimed.deviceToken,
      deviceName,
      pairedAt,
      enabled: true,
    };
    saveRelaySyncConfig(nextConfig, storage);

    if (!isSameRelay) {
      clearPendingRelayEvents(storage);
    }

    // Preserve entityUpdatedAt when re-pairing to the same Relay so newer offline local edits survive
    const freshMeta: RelaySyncMeta = {
      lastServerSeq: 0,
      lastSyncAt: isSameRelay ? prevMeta.lastSyncAt : null,
      lastError: null,
      needsRepairing: false,
      initialPullCompleted: false,
      entityUpdatedAt: isSameRelay ? { ...prevMeta.entityUpdatedAt } : {},
      syncedHashes: {},
    };
    saveRelaySyncMeta(freshMeta, storage);
    emitUiFromStorage({
      isPaired: true,
      isSyncing: true,
      connectionState: 'syncing',
      lastError: null,
    });

    // Share the syncInFlight lock via syncNow() before bumping configVersion so
    // useRelayAutoSync cannot race initial pull with a parallel sync or WS ticket.
    const initialSync = await syncNow();

    if (initialSync.authError) {
      return {
        ok: false,
        paired: false,
        error: initialSync.error,
      };
    }

    if (!initialSync.ok) {
      const partialMessage =
        '기기는 연결됐지만 초기 동기화에 실패했어요. 지금 동기화를 눌러 다시 시도해 주세요.';
      const latestMeta = loadRelaySyncMeta(storage);
      saveRelaySyncMeta({ ...latestMeta, lastError: partialMessage }, storage);
      emitUiFromStorage({
        isPaired: true,
        isSyncing: false,
        connectionState: checkOnline() ? 'error' : 'offline',
        lastError: partialMessage,
      });
      connectWebSocket();
      skipNextEffectSync = true;
      useRelaySyncUiStore.getState().bumpConfigVersion();
      return {
        ok: false,
        paired: true,
        deviceId: claimed.deviceId,
        error: partialMessage,
      };
    }

    emitUiFromStorage({
      isPaired: true,
      isSyncing: false,
      connectionState:
        activeSocket && activeSocket.readyState === WS_READY_STATE_OPEN
          ? 'connected'
          : 'disconnected',
      lastError: null,
    });

    connectWebSocket();
    skipNextEffectSync = true;
    useRelaySyncUiStore.getState().bumpConfigVersion();

    return {
      ok: true,
      paired: true,
      deviceId: claimed.deviceId,
      pulledCount: initialSync.pulledCount,
      pushedCount: initialSync.pushedCount,
    };
  }

  function consumeSkipNextEffectSync(): boolean {
    if (!skipNextEffectSync) return false;
    skipNextEffectSync = false;
    return true;
  }

  function disconnect(): void {
    skipNextEffectSync = false;
    disconnectWebSocket();
    clearRelaySyncConfig(storage);
    clearRelaySyncMeta(storage);
    clearPendingRelayEvents(storage);
    useRelaySyncUiStore.getState().bumpConfigVersion();
    emitUiFromStorage({
      isPaired: false,
      isSyncing: false,
      connectionState: 'disconnected',
      pendingCount: 0,
      lastSyncAt: null,
      lastServerSeq: 0,
      lastError: null,
      relayUrl: '',
    });
  }

  return {
    pairWithCode,
    syncNow,
    captureLocalChanges,
    connectWebSocket,
    disconnectWebSocket,
    disconnect,
    consumeSkipNextEffectSync,
    isApplyingRemote: () => isApplyingRemoteEvents,
    getConfig: () => loadRelaySyncConfig(storage),
    getMeta: () => loadRelaySyncMeta(storage),
    getPendingEvents: () => loadPendingRelayEvents(storage),
  };
}

export const relaySyncManager = createRelaySyncManager();

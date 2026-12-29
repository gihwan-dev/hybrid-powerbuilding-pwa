import type {
  A2UINode,
  A2UISurface,
  ChatMessage,
  ChatSessionSummary,
  DynamicFormSchemaDef,
} from '@liftlog/sync-protocol';
import { toast } from 'sonner';
import {
  HubLocalApiError,
  hubLocalClient,
  useHubDetectionStore,
  type HubAiRunRecord,
  type HubTodayPlanScope,
  type LocalHubWritableV3EntityType,
} from '../../services/hub-local-client';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import {
  DEFAULT_AI_TASK_MESSAGES,
  useAiGenerationStore,
  type AiGenerationScope,
} from './ai-generation-store';

export {
  DEFAULT_AI_TASK_MESSAGES,
  useAiGenerationStore,
  useElapsedSeconds,
  type AiGenerationScope,
  type AiGenerationStoreState,
  type AiGenerationTask,
} from './ai-generation-store';

export const AI_POLL_INTERVAL_MS = 2_000;
export const AI_POLL_MAX_ATTEMPTS = 95; // 190s (aligns with 180s Hub AI timeout + buffer)
export const AI_FALLBACK_TIMEOUT_MS = AI_POLL_INTERVAL_MS * AI_POLL_MAX_ATTEMPTS;

function createClientMessageId(): string {
  const rand =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `msg_${Date.now()}_${rand}`;
}

type GeneratePollScope = 'workout' | 'meal';

let activeChatPollTimer: ReturnType<typeof setInterval> | null = null;
let activeChatPollGeneration = 0;

let activeHubRunPollTimer: ReturnType<typeof setInterval> | null = null;
let activeHubRunPollGeneration = 0;

const activeGeneratePollTimers: Partial<
  Record<GeneratePollScope, ReturnType<typeof setInterval>>
> = {};
const activeGeneratePollGenerations: Record<GeneratePollScope, number> = {
  workout: 0,
  meal: 0,
};

const fallbackScopeTimers: Partial<
  Record<AiGenerationScope, ReturnType<typeof setTimeout>>
> = {};
const fallbackMessageTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Tracks local memory deletion timestamps so an in-flight `GET /api/v3/state`
 * snapshot cannot resurrect a memory that the user just deleted locally.
 */
const locallyDeletedMemoryTimestamps = new Map<string, string>();

/**
 * Tracks local v3 entity deletion timestamps (e.g. proposal Undo removing a newly
 * created timeline/plan/schema/surface) so an in-flight `GET /api/v3/state`
 * snapshot cannot resurrect the deleted entity.
 */
const locallyDeletedV3EntityTimestamps = new Map<string, string>();

const PENDING_LOCAL_HUB_V3_OPS_STORAGE_KEY =
  'liftlog-hub-local-pending-v3-ops-v1';

interface PendingLocalHubV3Op {
  opId: string;
  kind: 'upsert' | 'delete';
  entityType: LocalHubWritableV3EntityType;
  entityKey: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}

let pendingLocalHubV3OpsLoaded = false;
const pendingLocalHubV3Ops = new Map<string, PendingLocalHubV3Op>();
const inFlightLocalHubV3Flushes = new Map<string, Promise<void>>();
let localHubV3OpCounter = 0;

function createLocalHubV3OpId(): string {
  localHubV3OpCounter += 1;
  return `hub_v3_op_${Date.now()}_${localHubV3OpCounter}`;
}

function makeLocalV3EntityKey(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
): string {
  return `${entityType}:${entityKey}`;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function ensurePendingLocalHubV3OpsLoaded(): void {
  if (pendingLocalHubV3OpsLoaded) return;
  pendingLocalHubV3OpsLoaded = true;
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(PENDING_LOCAL_HUB_V3_OPS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [compositeKey, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const rec = value as Record<string, unknown>;
      if (
        typeof rec.opId === 'string' &&
        (rec.kind === 'upsert' || rec.kind === 'delete') &&
        typeof rec.entityType === 'string' &&
        typeof rec.entityKey === 'string' &&
        typeof rec.timestamp === 'string'
      ) {
        pendingLocalHubV3Ops.set(compositeKey, {
          opId: rec.opId,
          kind: rec.kind,
          entityType: rec.entityType as LocalHubWritableV3EntityType,
          entityKey: rec.entityKey,
          ...(rec.kind === 'upsert' &&
          rec.payload &&
          typeof rec.payload === 'object' &&
          !Array.isArray(rec.payload)
            ? { payload: rec.payload as Record<string, unknown> }
            : {}),
          timestamp: rec.timestamp,
        });
      }
    }
  } catch {
    // Ignore corrupted storage entries
  }
}

function savePendingLocalHubV3OpsToStorage(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    if (pendingLocalHubV3Ops.size === 0) {
      storage.removeItem(PENDING_LOCAL_HUB_V3_OPS_STORAGE_KEY);
      return;
    }
    const serialized: Record<string, PendingLocalHubV3Op> = {};
    for (const [key, op] of pendingLocalHubV3Ops.entries()) {
      serialized[key] = op;
    }
    storage.setItem(
      PENDING_LOCAL_HUB_V3_OPS_STORAGE_KEY,
      JSON.stringify(serialized),
    );
  } catch {
    // Ignore quota/private browsing errors
  }
}

function setPendingLocalHubV3Op(
  compositeKey: string,
  op: PendingLocalHubV3Op,
): void {
  ensurePendingLocalHubV3OpsLoaded();
  pendingLocalHubV3Ops.set(compositeKey, op);
  savePendingLocalHubV3OpsToStorage();
}

function clearPendingLocalHubV3OpIfMatching(
  compositeKey: string,
  opId: string,
): void {
  const current = pendingLocalHubV3Ops.get(compositeKey);
  if (current && current.opId === opId) {
    pendingLocalHubV3Ops.delete(compositeKey);
    savePendingLocalHubV3OpsToStorage();
  }
}

function scheduleSerializedLocalHubV3Flush(
  baseUrl: string,
  compositeKey: string,
): Promise<void> {
  const existing = inFlightLocalHubV3Flushes.get(compositeKey);
  if (existing) {
    return existing;
  }

  const run = (async () => {
    while (true) {
      ensurePendingLocalHubV3OpsLoaded();
      const op = pendingLocalHubV3Ops.get(compositeKey);
      if (!op) break;

      try {
        if (op.kind === 'upsert' && op.payload) {
          await hubLocalClient.upsertV3Entity(baseUrl, {
            entityType: op.entityType,
            entityKey: op.entityKey,
            payload: op.payload,
            clientUpdatedAt: op.timestamp,
          });
        } else if (op.kind === 'delete') {
          await hubLocalClient.deleteV3Entity(baseUrl, {
            entityType: op.entityType,
            entityKey: op.entityKey,
            deletedAt: op.timestamp,
          });
        }
        const latest = pendingLocalHubV3Ops.get(compositeKey);
        if (!latest || latest.opId === op.opId) {
          clearPendingLocalHubV3OpIfMatching(compositeKey, op.opId);
          break;
        }
        // A newer coalesced op arrived while in flight; continue flushing sequentially
      } catch (error) {
        if (error instanceof HubLocalApiError && error.status === 400) {
          // Non-retryable HTTP 400 validation error: drop this op so the queue
          // never loops indefinitely, while still flushing any newer coalesced op.
          clearPendingLocalHubV3OpIfMatching(compositeKey, op.opId);
          const latest = pendingLocalHubV3Ops.get(compositeKey);
          if (latest && latest.opId !== op.opId) {
            continue;
          }
          break;
        }
        // Retain transient/network errors in memory + localStorage for retry on next syncLocalHubChatAndV3State
        break;
      }
    }
  })();

  const tracked = run.finally(() => {
    if (inFlightLocalHubV3Flushes.get(compositeKey) === tracked) {
      inFlightLocalHubV3Flushes.delete(compositeKey);
    }
  });
  inFlightLocalHubV3Flushes.set(compositeKey, tracked);
  return tracked;
}

export async function flushPendingLocalHubV3Ops(
  baseUrl: string,
): Promise<void> {
  ensurePendingLocalHubV3OpsLoaded();
  const keys = new Set<string>([
    ...pendingLocalHubV3Ops.keys(),
    ...inFlightLocalHubV3Flushes.keys(),
  ]);
  if (keys.size === 0) return;
  await Promise.all(
    Array.from(keys).map(async (compositeKey) => {
      const existing = inFlightLocalHubV3Flushes.get(compositeKey);
      if (existing) {
        await existing;
      }
      if (pendingLocalHubV3Ops.has(compositeKey)) {
        await scheduleSerializedLocalHubV3Flush(baseUrl, compositeKey);
      }
    }),
  );
}

export function persistV3EntityToLocalHub(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
  payload: unknown,
  clientUpdatedAt?: string,
): void {
  const trimmedKey = entityKey.trim();
  if (!trimmedKey || !payload || typeof payload !== 'object') return;
  const compositeKey = makeLocalV3EntityKey(entityType, trimmedKey);
  locallyDeletedV3EntityTimestamps.delete(compositeKey);

  const { detected, baseUrl } = useHubDetectionStore.getState();
  if (!detected || !baseUrl) return;

  const recordPayload = payload as Record<string, unknown>;
  const resolvedTimestamp =
    clientUpdatedAt ??
    (typeof recordPayload.updatedAt === 'string'
      ? recordPayload.updatedAt
      : typeof recordPayload.generatedAt === 'string'
        ? recordPayload.generatedAt
        : typeof recordPayload.recordedAt === 'string'
          ? recordPayload.recordedAt
          : new Date().toISOString());

  setPendingLocalHubV3Op(compositeKey, {
    opId: createLocalHubV3OpId(),
    kind: 'upsert',
    entityType,
    entityKey: trimmedKey,
    payload: recordPayload,
    timestamp: resolvedTimestamp,
  });

  void scheduleSerializedLocalHubV3Flush(baseUrl, compositeKey);
}

export function deleteV3EntityFromLocalHub(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
  deletedAt: string = new Date().toISOString(),
): void {
  const trimmedKey = entityKey.trim();
  if (!trimmedKey) return;
  const compositeKey = makeLocalV3EntityKey(entityType, trimmedKey);
  locallyDeletedV3EntityTimestamps.set(compositeKey, deletedAt);

  const { detected, baseUrl } = useHubDetectionStore.getState();
  if (!detected || !baseUrl) return;

  setPendingLocalHubV3Op(compositeKey, {
    opId: createLocalHubV3OpId(),
    kind: 'delete',
    entityType,
    entityKey: trimmedKey,
    timestamp: deletedAt,
  });

  void scheduleSerializedLocalHubV3Flush(baseUrl, compositeKey);
}

export function resetV3EntityDeletionCache(): void {
  locallyDeletedV3EntityTimestamps.clear();
  pendingLocalHubV3Ops.clear();
  inFlightLocalHubV3Flushes.clear();
  pendingLocalHubV3OpsLoaded = false;
  const storage = getSafeLocalStorage();
  try {
    storage?.removeItem(PENDING_LOCAL_HUB_V3_OPS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function isBlockedByLocalV3EntityState(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
  remoteUpdatedAt: string,
): boolean {
  ensurePendingLocalHubV3OpsLoaded();
  const compositeKey = makeLocalV3EntityKey(entityType, entityKey);

  // Protect unflushed pending local writes or deletions (including after page reload)
  const pendingOp = pendingLocalHubV3Ops.get(compositeKey);
  if (pendingOp) {
    if (!isIsoTimestampStrictlyNewer(remoteUpdatedAt, pendingOp.timestamp)) {
      return true;
    }
  }

  const localDelTs = locallyDeletedV3EntityTimestamps.get(compositeKey);
  if (!localDelTs) return false;
  if (isIsoTimestampStrictlyNewer(remoteUpdatedAt, localDelTs)) {
    locallyDeletedV3EntityTimestamps.delete(compositeKey);
    return false;
  }
  return true;
}

function isIsoTimestampAtLeast(a: string, b: string): boolean {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return aMs >= bMs;
  }
  return a >= b;
}

function isIsoTimestampStrictlyNewer(a: string, b: string): boolean {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return aMs > bMs;
  }
  return a > b;
}

export function markCoachMemoryLocallyDeleted(
  memoryId: string,
  deletedAtIso: string = new Date().toISOString(),
): void {
  if (!memoryId.trim()) return;
  locallyDeletedMemoryTimestamps.set(memoryId, deletedAtIso);
}

export function clearCoachMemoryLocalDeletion(memoryId: string): void {
  locallyDeletedMemoryTimestamps.delete(memoryId);
}

export function resetCoachMemoryDeletionCache(): void {
  locallyDeletedMemoryTimestamps.clear();
}

let activeHubRunPollId: string | null = null;

const scopeCancellationGeneration: Record<AiGenerationScope, number> = {
  workout: 0,
  meal: 0,
  chat: 0,
};

function bumpCancellationGeneration(scope?: AiGenerationScope): void {
  const scopes: AiGenerationScope[] = scope
    ? [scope]
    : ['workout', 'meal', 'chat'];
  for (const key of scopes) {
    scopeCancellationGeneration[key] += 1;
  }
}

function clearFallbackMessageTimeout(messageId?: string): void {
  if (messageId) {
    const timer = fallbackMessageTimers.get(messageId);
    if (timer !== undefined) {
      clearTimeout(timer);
      fallbackMessageTimers.delete(messageId);
    }
    return;
  }
  for (const timer of fallbackMessageTimers.values()) {
    clearTimeout(timer);
  }
  fallbackMessageTimers.clear();
}

function clearFallbackTimeout(scope?: AiGenerationScope): void {
  const scopes: AiGenerationScope[] = scope
    ? [scope]
    : ['workout', 'meal', 'chat'];
  for (const key of scopes) {
    const timer = fallbackScopeTimers[key];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete fallbackScopeTimers[key];
    }
  }
  if (!scope) {
    clearFallbackMessageTimeout();
  }
}

function markChatMessageFailed(messageId: string): boolean {
  const store = useWorkoutStore.getState();
  const target = store.chatMessages.find((m) => m.messageId === messageId);
  if (target && target.status === 'pending') {
    store.appendChatMessage({
      ...target,
      status: 'failed',
    });
    return true;
  }
  return false;
}

function findUnrepliedPendingUserMessages(
  messages: readonly ChatMessage[],
  excludeMessageId?: string,
): ChatMessage[] {
  const repliedIds = new Set<string>();
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.inReplyToMessageId) {
      repliedIds.add(msg.inReplyToMessageId);
    }
  }
  return messages.filter(
    (msg) =>
      msg.role === 'user' &&
      msg.status === 'pending' &&
      msg.messageId !== excludeMessageId &&
      !repliedIds.has(msg.messageId),
  );
}

function scheduleFallbackTimeout(
  scope: AiGenerationScope,
  pendingMessageId?: string,
): void {
  if (pendingMessageId) {
    if (fallbackMessageTimers.has(pendingMessageId)) {
      return;
    }
    const timer = setTimeout(() => {
      fallbackMessageTimers.delete(pendingMessageId);
      const stillPending = markChatMessageFailed(pendingMessageId);
      const aiGen = useAiGenerationStore.getState();
      const hadActiveTask =
        aiGen.workout?.pendingMessageId === pendingMessageId ||
        aiGen.meal?.pendingMessageId === pendingMessageId ||
        aiGen.chat?.pendingMessageId === pendingMessageId;
      aiGen.finishTasksByMessageId(pendingMessageId);
      if (stillPending || hadActiveTask) {
        toast.error(
          'AI 응답 시간이 초과됐어요. 허브 연결을 확인하고 다시 시도해 주세요',
        );
      }
    }, AI_FALLBACK_TIMEOUT_MS);
    fallbackMessageTimers.set(pendingMessageId, timer);
    return;
  }

  clearFallbackTimeout(scope);
  fallbackScopeTimers[scope] = setTimeout(() => {
    delete fallbackScopeTimers[scope];
    const current = useAiGenerationStore.getState()[scope];
    if (!current?.active) return;

    useAiGenerationStore.getState().finishTask(scope);
    if (current.pendingMessageId) {
      markChatMessageFailed(current.pendingMessageId);
    }
    toast.error(
      'AI 응답 시간이 초과됐어요. 허브 연결을 확인하고 다시 시도해 주세요',
    );
  }, AI_FALLBACK_TIMEOUT_MS);
}

export function stopHubChatPolling(): void {
  activeChatPollGeneration += 1;
  if (activeChatPollTimer !== null) {
    clearInterval(activeChatPollTimer);
    activeChatPollTimer = null;
  }
}

export function stopHubRunPolling(): void {
  activeHubRunPollGeneration += 1;
  activeHubRunPollId = null;
  if (activeHubRunPollTimer !== null) {
    clearInterval(activeHubRunPollTimer);
    activeHubRunPollTimer = null;
  }
}

export function stopHubGeneratePolling(scope?: GeneratePollScope): void {
  const scopes: GeneratePollScope[] = scope ? [scope] : ['workout', 'meal'];
  for (const key of scopes) {
    activeGeneratePollGenerations[key] += 1;
    const timer = activeGeneratePollTimers[key];
    if (timer !== undefined) {
      clearInterval(timer);
      delete activeGeneratePollTimers[key];
    }
  }
}

export function stopAllHubPolling(): void {
  bumpCancellationGeneration();
  stopHubChatPolling();
  stopHubRunPolling();
  stopHubGeneratePolling();
  clearFallbackTimeout();
  useAiGenerationStore.getState().reset();
}

export function cancelAiGenerationTask(
  scope: AiGenerationScope,
  fallbackMessageId?: string,
): void {
  bumpCancellationGeneration(scope);
  const current = useAiGenerationStore.getState()[scope];
  clearFallbackTimeout(scope);
  if (scope === 'workout' || scope === 'meal') {
    stopHubGeneratePolling(scope);
  } else {
    stopHubChatPolling();
    stopHubRunPolling();
  }
  const msgId = current?.pendingMessageId ?? fallbackMessageId;
  if (msgId) {
    const aiState = useAiGenerationStore.getState();
    for (const key of ['workout', 'meal', 'chat'] as const) {
      if (aiState[key]?.pendingMessageId === msgId && key !== scope) {
        bumpCancellationGeneration(key);
      }
    }
    clearFallbackMessageTimeout(msgId);
    markChatMessageFailed(msgId);
    useAiGenerationStore.getState().finishTasksByMessageId(msgId);
  }
  if (scope === 'chat') {
    const remainingPending = findUnrepliedPendingUserMessages(
      useWorkoutStore.getState().chatMessages,
    );
    for (const msg of remainingPending) {
      clearFallbackMessageTimeout(msg.messageId);
      markChatMessageFailed(msg.messageId);
      useAiGenerationStore.getState().finishTasksByMessageId(msg.messageId);
    }
  }
  useAiGenerationStore.getState().finishTask(scope);
  toast('AI 생성 대기를 취소했어요');
}

function isNewerRevision(
  remoteRev: number,
  remoteTs: string,
  localRev: number | undefined,
  localTs: string | undefined,
): boolean {
  if (localRev === undefined) return true;
  if (remoteRev > localRev) return true;
  if (remoteRev < localRev) return false;
  return Boolean(localTs && isIsoTimestampStrictlyNewer(remoteTs, localTs));
}

function resolveChatProgressMessage(contextHint?: string): string {
  if (!contextHint) return DEFAULT_AI_TASK_MESSAGES.chat;
  if (contextHint.startsWith('meal_adjust:')) {
    return 'AI가 남은 식단을 재분배하고 있어요';
  }
  if (contextHint === 'workout_swap') {
    return 'AI 코치가 대체 종목을 찾고 있어요';
  }
  if (contextHint.startsWith('cycle_consult')) {
    return 'AI 코치가 사이클 방향을 분석하고 있어요';
  }
  if (contextHint === 'generate_today:workout') {
    return DEFAULT_AI_TASK_MESSAGES.workout;
  }
  if (contextHint === 'generate_today:meal') {
    return DEFAULT_AI_TASK_MESSAGES.meal;
  }
  return DEFAULT_AI_TASK_MESSAGES.chat;
}

function hasChatMessageCompleted(
  messages: readonly ChatMessage[],
  messageId: string,
): boolean {
  let userStatus: ChatMessage['status'] | undefined;
  for (const msg of messages) {
    if (msg.messageId === messageId) {
      userStatus = msg.status;
    }
    if (msg.role === 'assistant' && msg.inReplyToMessageId === messageId) {
      return true;
    }
  }
  return userStatus === 'completed' || userStatus === 'failed';
}

function matchesTodayPlanTrigger(
  trigger: string,
  scope: GeneratePollScope,
  dateISO: string,
): boolean {
  return (
    trigger === `today_plans:${scope}:${dateISO}` ||
    trigger === `today_plans:both:${dateISO}`
  );
}

function isRunFromOrAfter(run: HubAiRunRecord, sinceMs: number): boolean {
  const finishedMs = run.finishedAt ? Date.parse(run.finishedAt) : Number.NaN;
  if (Number.isFinite(finishedMs)) {
    return finishedMs >= sinceMs - 5_000;
  }
  const startedMs = Date.parse(run.startedAt);
  if (Number.isFinite(startedMs)) {
    return startedMs >= sinceMs - 5_000;
  }
  return true;
}

// Clear fallback timeout automatically whenever any task clears
useAiGenerationStore.subscribe((state, prevState) => {
  for (const scope of ['workout', 'meal', 'chat'] as const) {
    const prevTask = prevState[scope];
    if (prevTask?.active && !state[scope]?.active) {
      clearFallbackTimeout(scope);
      if (prevTask.pendingMessageId) {
        const stillReferenced =
          state.workout?.pendingMessageId === prevTask.pendingMessageId ||
          state.meal?.pendingMessageId === prevTask.pendingMessageId ||
          state.chat?.pendingMessageId === prevTask.pendingMessageId;
        if (!stillReferenced) {
          clearFallbackMessageTimeout(prevTask.pendingMessageId);
        }
      }
    }
  }
});

// Automatically clear active AI generation states and stop hub pollers when
// remote Relay sync or local store updates deliver the requested plan/timeline/reply.
useWorkoutStore.subscribe((state, prevState) => {
  const aiGen = useAiGenerationStore.getState();

  const storeReset =
    state.chatMessages.length === 0 &&
    prevState.chatMessages.length > 0 &&
    Object.keys(state.dailyWorkoutPlans).length === 0 &&
    Object.keys(state.dailyMealTimelines).length === 0;
  if (storeReset) {
    stopAllHubPolling();
    return;
  }

  // Clear per-message fallback timers for any completed/failed messages
  for (const msgId of Array.from(fallbackMessageTimers.keys())) {
    if (hasChatMessageCompleted(state.chatMessages, msgId)) {
      clearFallbackMessageTimeout(msgId);
    }
  }

  if (aiGen.workout?.active) {
    const targetDate = aiGen.workout.dateISO ?? getLocalTodayIso();
    const nextPlan = state.dailyWorkoutPlans[targetDate];
    const prevPlan = prevState.dailyWorkoutPlans[targetDate];
    const planUpdated =
      nextPlan !== undefined &&
      (!prevPlan ||
        isNewerRevision(
          nextPlan.revision,
          nextPlan.generatedAt,
          prevPlan.revision,
          prevPlan.generatedAt,
        ));
    const msgDone = aiGen.workout.pendingMessageId
      ? hasChatMessageCompleted(
          state.chatMessages,
          aiGen.workout.pendingMessageId,
        )
      : false;
    if (planUpdated || msgDone) {
      stopHubGeneratePolling('workout');
      clearFallbackTimeout('workout');
      aiGen.finishTask('workout');
    }
  }

  if (aiGen.meal?.active) {
    const targetDate = aiGen.meal.dateISO ?? getLocalTodayIso();
    const nextTimeline = state.dailyMealTimelines[targetDate];
    const prevTimeline = prevState.dailyMealTimelines[targetDate];
    const timelineUpdated =
      nextTimeline !== undefined &&
      (!prevTimeline ||
        isNewerRevision(
          nextTimeline.revision,
          nextTimeline.updatedAt,
          prevTimeline.revision,
          prevTimeline.updatedAt,
        ));
    const msgDone = aiGen.meal.pendingMessageId
      ? hasChatMessageCompleted(state.chatMessages, aiGen.meal.pendingMessageId)
      : false;
    if (timelineUpdated || msgDone) {
      stopHubGeneratePolling('meal');
      clearFallbackTimeout('meal');
      aiGen.finishTask('meal');
    }
  }

  if (aiGen.chat?.active && aiGen.chat.pendingMessageId) {
    if (
      hasChatMessageCompleted(state.chatMessages, aiGen.chat.pendingMessageId)
    ) {
      clearFallbackTimeout('chat');
      const remaining = findUnrepliedPendingUserMessages(state.chatMessages);
      if (remaining.length === 0) {
        stopHubChatPolling();
      }
      aiGen.finishTask('chat');
    }
  }
});

function startHubActiveRunPolling(baseUrl: string, runId: string): void {
  if (activeHubRunPollTimer !== null && activeHubRunPollId === runId) {
    return;
  }
  stopHubRunPolling();
  activeHubRunPollId = runId;
  const generation = activeHubRunPollGeneration;
  let attempts = 0;

  activeHubRunPollTimer = setInterval(() => {
    if (generation !== activeHubRunPollGeneration) return;
    attempts += 1;
    if (attempts > AI_POLL_MAX_ATTEMPTS) {
      stopHubRunPolling();
      useAiGenerationStore.getState().syncFromHubActiveRun(null);
      return;
    }

    void hubLocalClient
      .getStatus(baseUrl)
      .then((status) => {
        if (generation !== activeHubRunPollGeneration) return;
        useHubDetectionStore.getState().setCachedStatus(status);
        useAiGenerationStore
          .getState()
          .syncFromHubActiveRun(status.activeAiRun);

        const stillSameRun =
          status.activeAiRun !== null &&
          status.activeAiRun.status === 'running' &&
          status.activeAiRun.id === runId;

        if (!stillSameRun) {
          stopHubRunPolling();
          if (
            status.lastAiRun?.id === runId &&
            status.lastAiRun.status === 'failed'
          ) {
            toast.error(
              status.lastAiRun.errorMessage || 'AI 코칭 실행에 실패했어요',
            );
          }
          void syncLocalHubChatAndV3State(baseUrl).catch(() => {});
        }
      })
      .catch(() => {
        // Ignore transient poll errors
      });
  }, AI_POLL_INTERVAL_MS);
}

export function ensureHubActiveRunPolling(
  baseUrl: string,
  run: HubAiRunRecord | null,
  prevLastAiRunId: string | null = null,
): void {
  useAiGenerationStore.getState().syncFromHubActiveRun(run);

  if (!run || run.status !== 'running') {
    return;
  }

  const store = useWorkoutStore.getState();
  const runStartedAtMs = Date.parse(run.startedAt);
  const effectiveStartedAtMs = Number.isFinite(runStartedAtMs)
    ? runStartedAtMs
    : Date.now();

  if (run.trigger.startsWith('today_plans:')) {
    const [, rawScope, rawDate] = run.trigger.split(':');
    const dateISO = rawDate || getLocalTodayIso();
    if (
      (rawScope === 'workout' || rawScope === 'both') &&
      activeGeneratePollTimers.workout === undefined
    ) {
      const prevWorkout = store.dailyWorkoutPlans[dateISO];
      startHubGeneratePollingForScope({
        baseUrl,
        dateISO,
        scope: 'workout',
        prevRev: prevWorkout?.revision ?? 0,
        prevTimestamp: prevWorkout?.generatedAt,
        startedAtMs: effectiveStartedAtMs,
        prevLastAiRunId,
      });
    }
    if (
      (rawScope === 'meal' || rawScope === 'both') &&
      activeGeneratePollTimers.meal === undefined
    ) {
      const prevMeal = store.dailyMealTimelines[dateISO];
      startHubGeneratePollingForScope({
        baseUrl,
        dateISO,
        scope: 'meal',
        prevRev: prevMeal?.revision ?? 0,
        prevTimestamp: prevMeal?.updatedAt,
        startedAtMs: effectiveStartedAtMs,
        prevLastAiRunId,
      });
    }
  } else if (run.trigger.startsWith('chat:') && activeChatPollTimer === null) {
    const msgId = run.trigger.slice('chat:'.length).trim();
    if (msgId) {
      startHubReplyPolling(baseUrl, msgId);
    }
  } else {
    startHubActiveRunPolling(baseUrl, run.id);
  }
}

export async function syncActiveAiRunFromHub(baseUrl: string): Promise<void> {
  const status = await hubLocalClient.getStatus(baseUrl);
  useHubDetectionStore.getState().setCachedStatus(status);
  ensureHubActiveRunPolling(
    baseUrl,
    status.activeAiRun,
    status.lastAiRun?.id ?? null,
  );
}

export async function syncLocalHubChatAndV3State(
  baseUrl: string,
): Promise<void> {
  // Flush any pending/failed local Hub v3 mutations before pulling server state
  await flushPendingLocalHubV3Ops(baseUrl);

  const [chatRes, v3State] = await Promise.all([
    hubLocalClient.getChatMessages(baseUrl, 80),
    hubLocalClient.getV3State(baseUrl, 50),
  ]);

  const store = useWorkoutStore.getState();

  for (const msg of chatRes.messages) {
    store.appendChatMessage(msg);
  }
  for (const plan of Object.values(v3State.dailyWorkoutPlans)) {
    if (
      isBlockedByLocalV3EntityState(
        'daily_workout_plan',
        plan.dateISO,
        plan.generatedAt,
      )
    ) {
      continue;
    }
    const localPlan = useWorkoutStore.getState().dailyWorkoutPlans[plan.dateISO];
    if (
      isNewerRevision(
        plan.revision,
        plan.generatedAt,
        localPlan?.revision,
        localPlan?.generatedAt,
      )
    ) {
      store.upsertDailyWorkoutPlan(plan);
    }
  }
  for (const timeline of Object.values(v3State.dailyMealTimelines)) {
    if (
      isBlockedByLocalV3EntityState(
        'daily_meal_timeline',
        timeline.dateISO,
        timeline.updatedAt,
      )
    ) {
      continue;
    }
    const localTimeline =
      useWorkoutStore.getState().dailyMealTimelines[timeline.dateISO];
    if (
      isNewerRevision(
        timeline.revision,
        timeline.updatedAt,
        localTimeline?.revision,
        localTimeline?.updatedAt,
      )
    ) {
      store.upsertDailyMealTimeline(timeline);
    }
  }
  if (v3State.dietProfile) {
    if (
      !isBlockedByLocalV3EntityState(
        'diet_profile',
        'current',
        v3State.dietProfile.updatedAt,
      )
    ) {
      const localProfile = useWorkoutStore.getState().dietProfile;
      if (
        !localProfile ||
        isIsoTimestampStrictlyNewer(
          v3State.dietProfile.updatedAt,
          localProfile.updatedAt,
        )
      ) {
        store.setDietProfile(v3State.dietProfile);
      }
    }
  }
  for (const schema of Object.values(v3State.dynamicFormSchemas)) {
    if (
      isBlockedByLocalV3EntityState(
        'dynamic_form_schema',
        schema.schemaId,
        schema.updatedAt,
      )
    ) {
      continue;
    }
    const localSchema =
      useWorkoutStore.getState().dynamicFormSchemas[schema.schemaId];
    if (
      isNewerRevision(
        schema.version,
        schema.updatedAt,
        localSchema?.version,
        localSchema?.updatedAt,
      )
    ) {
      store.upsertDynamicFormSchema(schema);
    }
  }
  for (const surface of Object.values(v3State.a2uiSurfaces)) {
    if (
      isBlockedByLocalV3EntityState(
        'a2ui_surface',
        surface.surfaceId,
        surface.updatedAt,
      )
    ) {
      continue;
    }
    const localSurface =
      useWorkoutStore.getState().a2uiSurfaces[surface.surfaceId];
    if (
      isNewerRevision(
        surface.revision,
        surface.updatedAt,
        localSurface?.revision,
        localSurface?.updatedAt,
      )
    ) {
      store.upsertA2uiSurface(surface);
    }
  }
  for (const record of v3State.recentDynamicRecords ?? []) {
    const localRecords = useWorkoutStore.getState().dynamicRecords;
    const matched = record.recordId
      ? localRecords.find((item) => item.recordId === record.recordId)
      : localRecords.find(
          (item) =>
            item.schemaId === record.schemaId &&
            item.dateISO === record.dateISO &&
            item.recordedAt === record.recordedAt,
        );
    if (
      !matched ||
      isIsoTimestampStrictlyNewer(record.recordedAt, matched.recordedAt)
    ) {
      store.saveDynamicRecord(record);
    }
  }
  // Reconcile workout_session deletions (tombstones) from Hub
  for (const deletedSession of v3State.deletedWorkoutSessions ?? []) {
    if (
      isBlockedByLocalV3EntityState(
        'workout_session',
        deletedSession.sessionId,
        deletedSession.deletedAt,
      )
    ) {
      continue;
    }
    const localSession = useWorkoutStore
      .getState()
      .weightLogs.find((item) => item.id === deletedSession.sessionId);
    if (
      localSession &&
      (!localSession.updatedAt ||
        isIsoTimestampAtLeast(deletedSession.deletedAt, localSession.updatedAt))
    ) {
      store.removeWeightSessionLog(deletedSession.sessionId);
    }
  }
  // Reconcile active workout_session logs from Hub without rolling back newer local edits or Undos
  for (const session of v3State.workoutSessions ?? []) {
    const remoteTs = session.updatedAt ?? `${session.dateISO}T00:00:00.000Z`;
    if (isBlockedByLocalV3EntityState('workout_session', session.id, remoteTs)) {
      continue;
    }
    const localSession = useWorkoutStore
      .getState()
      .weightLogs.find((item) => item.id === session.id);
    if (
      !localSession ||
      (session.updatedAt &&
        (!localSession.updatedAt ||
          isIsoTimestampStrictlyNewer(session.updatedAt, localSession.updatedAt)))
    ) {
      store.upsertWeightSessionLog(session);
    }
  }
  // Remove memories deleted via Relay tombstones (deleted=1) on Hub
  for (const deletedEntry of v3State.deletedCoachMemories ?? []) {
    const localMem = useWorkoutStore
      .getState()
      .coachMemories.find((item) => item.memoryId === deletedEntry.memoryId);
    if (
      localMem &&
      isIsoTimestampAtLeast(deletedEntry.deletedAt, localMem.updatedAt)
    ) {
      store.removeCoachMemory(deletedEntry.memoryId);
    }
    const localDelTs = locallyDeletedMemoryTimestamps.get(
      deletedEntry.memoryId,
    );
    if (localDelTs && isIsoTimestampAtLeast(deletedEntry.deletedAt, localDelTs)) {
      locallyDeletedMemoryTimestamps.delete(deletedEntry.memoryId);
    }
  }

  // Remove memories that were archived on the Hub (unless client has a strictly newer edit)
  for (const archived of v3State.archivedCoachMemories ?? []) {
    const localMem = useWorkoutStore
      .getState()
      .coachMemories.find((item) => item.memoryId === archived.memoryId);
    if (
      localMem &&
      isIsoTimestampAtLeast(archived.updatedAt, localMem.updatedAt)
    ) {
      store.removeCoachMemory(archived.memoryId);
    }
    const localDelTs = locallyDeletedMemoryTimestamps.get(archived.memoryId);
    if (localDelTs && isIsoTimestampAtLeast(archived.updatedAt, localDelTs)) {
      locallyDeletedMemoryTimestamps.delete(archived.memoryId);
    }
  }

  for (const memory of v3State.coachMemories ?? []) {
    const localDelTs = locallyDeletedMemoryTimestamps.get(memory.memoryId);
    if (localDelTs && !isIsoTimestampStrictlyNewer(memory.updatedAt, localDelTs)) {
      continue;
    }
    if (memory.archived) {
      const localMem = useWorkoutStore
        .getState()
        .coachMemories.find((item) => item.memoryId === memory.memoryId);
      if (
        localMem &&
        isIsoTimestampAtLeast(memory.updatedAt, localMem.updatedAt)
      ) {
        store.removeCoachMemory(memory.memoryId);
      }
      continue;
    }
    const localMem = useWorkoutStore
      .getState()
      .coachMemories.find((item) => item.memoryId === memory.memoryId);
    if (
      !localMem ||
      isIsoTimestampStrictlyNewer(memory.updatedAt, localMem.updatedAt)
    ) {
      store.upsertCoachMemory(memory);
    }
  }
  if (v3State.chatSessionSummary) {
    const localSummary = useWorkoutStore.getState().chatSessionSummary;
    if (
      !localSummary ||
      isIsoTimestampStrictlyNewer(
        v3State.chatSessionSummary.updatedAt,
        localSummary.updatedAt,
      )
    ) {
      store.setChatSessionSummary(v3State.chatSessionSummary);
    }
  }

  // Resume hub reply polling if a pending user message still awaits an assistant reply
  if (activeChatPollTimer === null) {
    const pendingList = findUnrepliedPendingUserMessages(chatRes.messages);
    const pendingUserMsg = pendingList[pendingList.length - 1];
    if (pendingUserMsg) {
      const parsedCreated = Date.parse(pendingUserMsg.createdAt);
      const aiGen = useAiGenerationStore.getState();
      if (!aiGen.chat?.active) {
        aiGen.startTask('chat', DEFAULT_AI_TASK_MESSAGES.chat, {
          startedAtMs: Number.isFinite(parsedCreated)
            ? parsedCreated
            : Date.now(),
          pendingMessageId: pendingUserMsg.messageId,
        });
      }
      startHubReplyPolling(baseUrl, pendingUserMsg.messageId);
    }
  }
}

function resumeOrClearRemainingPendingMessages(
  baseUrl: string,
  settledMessageId: string,
  failRemaining: boolean,
): void {
  const remaining = findUnrepliedPendingUserMessages(
    useWorkoutStore.getState().chatMessages,
    settledMessageId,
  );
  if (remaining.length === 0) {
    return;
  }

  if (failRemaining) {
    for (const msg of remaining) {
      clearFallbackMessageTimeout(msg.messageId);
      markChatMessageFailed(msg.messageId);
      useAiGenerationStore.getState().finishTasksByMessageId(msg.messageId);
    }
    return;
  }

  const nextPending = remaining[remaining.length - 1];
  if (nextPending) {
    const parsedCreated = Date.parse(nextPending.createdAt);
    useAiGenerationStore.getState().startTask('chat', DEFAULT_AI_TASK_MESSAGES.chat, {
      startedAtMs: Number.isFinite(parsedCreated) ? parsedCreated : Date.now(),
      pendingMessageId: nextPending.messageId,
    });
    startHubReplyPolling(baseUrl, nextPending.messageId);
  }
}

function startHubReplyPolling(baseUrl: string, userMessageId: string): void {
  stopHubChatPolling();
  const generation = activeChatPollGeneration;
  let attempts = 0;

  activeChatPollTimer = setInterval(() => {
    if (generation !== activeChatPollGeneration) return;
    attempts += 1;
    if (attempts > AI_POLL_MAX_ATTEMPTS) {
      stopHubChatPolling();
      markChatMessageFailed(userMessageId);
      const aiGen = useAiGenerationStore.getState();
      aiGen.finishTasksByMessageId(userMessageId);
      aiGen.finishTask('chat');
      resumeOrClearRemainingPendingMessages(baseUrl, userMessageId, true);
      toast.error('AI 코치 응답 시간이 초과됐어요. 다시 시도해 주세요');
      return;
    }

    void hubLocalClient
      .getChatMessages(baseUrl, 50)
      .then((res) => {
        if (generation !== activeChatPollGeneration) return;
        const store = useWorkoutStore.getState();
        let replyFound = false;
        let targetStatus: ChatMessage['status'] | undefined;

        for (const msg of res.messages) {
          store.appendChatMessage(msg);
          if (msg.messageId === userMessageId) {
            targetStatus = msg.status;
          }
          if (
            msg.role === 'assistant' &&
            msg.inReplyToMessageId === userMessageId
          ) {
            replyFound = true;
          }
        }

        if (replyFound || targetStatus === 'completed') {
          stopHubChatPolling();
          const aiGen = useAiGenerationStore.getState();
          aiGen.finishTasksByMessageId(userMessageId);
          aiGen.finishTask('chat');
          resumeOrClearRemainingPendingMessages(baseUrl, userMessageId, false);
          void syncLocalHubChatAndV3State(baseUrl).catch(() => {});
          return;
        }

        if (targetStatus === 'failed') {
          stopHubChatPolling();
          const aiGen = useAiGenerationStore.getState();
          aiGen.finishTasksByMessageId(userMessageId);
          aiGen.finishTask('chat');
          resumeOrClearRemainingPendingMessages(baseUrl, userMessageId, false);
          toast.error('AI 코치 응답 생성에 실패했어요. 다시 보내기를 눌러 주세요');
        }
      })
      .catch(() => {
        // Ignore transient poll errors
      });
  }, AI_POLL_INTERVAL_MS);
}

function startHubGeneratePollingForScope(params: {
  baseUrl: string;
  dateISO: string;
  scope: GeneratePollScope;
  prevRev: number;
  prevTimestamp: string | undefined;
  startedAtMs: number;
  prevLastAiRunId: string | null;
}): void {
  stopHubGeneratePolling(params.scope);
  const generation = activeGeneratePollGenerations[params.scope];
  let attempts = 0;

  activeGeneratePollTimers[params.scope] = setInterval(() => {
    if (generation !== activeGeneratePollGenerations[params.scope]) return;
    attempts += 1;
    if (attempts > AI_POLL_MAX_ATTEMPTS) {
      stopHubGeneratePolling(params.scope);
      useAiGenerationStore.getState().finishTask(params.scope);
      toast.error(
        params.scope === 'workout'
          ? '오늘 운동 생성 시간이 초과됐어요. 다시 시도해 주세요'
          : '식단 시간표 생성 시간이 초과됐어요. 다시 시도해 주세요',
      );
      return;
    }

    void Promise.all([
      hubLocalClient.getV3State(params.baseUrl, 50),
      hubLocalClient.getStatus(params.baseUrl).catch(() => null),
    ])
      .then(([v3State, status]) => {
        if (generation !== activeGeneratePollGenerations[params.scope]) return;
        const store = useWorkoutStore.getState();

        if (status) {
          useHubDetectionStore.getState().setCachedStatus(status);
        }

        const activeMatches =
          status !== null &&
          status.activeAiRun !== null &&
          status.activeAiRun.status === 'running' &&
          matchesTodayPlanTrigger(
            status.activeAiRun.trigger,
            params.scope,
            params.dateISO,
          );

        // Do not misinterpret a manual local edit (e.g. tapping '먹었어요') synced to Hub
        // as AI completion while the Hub's today_plans AI run is still actively running.
        if (!activeMatches) {
          if (params.scope === 'workout') {
            const nextWorkout = v3State.dailyWorkoutPlans[params.dateISO];
            const ready =
              nextWorkout !== undefined &&
              (nextWorkout.revision > params.prevRev ||
                (params.prevTimestamp !== undefined &&
                  isIsoTimestampStrictlyNewer(
                    nextWorkout.generatedAt,
                    params.prevTimestamp,
                  )));
            if (nextWorkout && ready) {
              const localWorkout = store.dailyWorkoutPlans[params.dateISO];
              if (
                !isBlockedByLocalV3EntityState(
                  'daily_workout_plan',
                  nextWorkout.dateISO,
                  nextWorkout.generatedAt,
                ) &&
                isNewerRevision(
                  nextWorkout.revision,
                  nextWorkout.generatedAt,
                  localWorkout?.revision,
                  localWorkout?.generatedAt,
                )
              ) {
                store.upsertDailyWorkoutPlan(nextWorkout);
              }
              stopHubGeneratePolling('workout');
              useAiGenerationStore.getState().finishTask('workout');
              toast.success('오늘의 맞춤 운동이 준비됐어요');
              return;
            }
          } else {
            const nextMeal = v3State.dailyMealTimelines[params.dateISO];
            const ready =
              nextMeal !== undefined &&
              (nextMeal.revision > params.prevRev ||
                (params.prevTimestamp !== undefined &&
                  isIsoTimestampStrictlyNewer(
                    nextMeal.updatedAt,
                    params.prevTimestamp,
                  )));
            if (nextMeal && ready) {
              const localMeal = store.dailyMealTimelines[params.dateISO];
              if (
                !isBlockedByLocalV3EntityState(
                  'daily_meal_timeline',
                  nextMeal.dateISO,
                  nextMeal.updatedAt,
                ) &&
                isNewerRevision(
                  nextMeal.revision,
                  nextMeal.updatedAt,
                  localMeal?.revision,
                  localMeal?.updatedAt,
                )
              ) {
                store.upsertDailyMealTimeline(nextMeal);
              }
              stopHubGeneratePolling('meal');
              useAiGenerationStore.getState().finishTask('meal');
              toast.success('오늘의 식단 시간표가 준비됐어요');
              return;
            }
          }
        }

        // Detect early Hub failure only for a NEW run (never a stale previous failed run)
        if (status) {
          const failedRun =
            !activeMatches &&
            status.lastAiRun !== null &&
            status.lastAiRun.status === 'failed' &&
            status.lastAiRun.id !== params.prevLastAiRunId &&
            matchesTodayPlanTrigger(
              status.lastAiRun.trigger,
              params.scope,
              params.dateISO,
            ) &&
            isRunFromOrAfter(status.lastAiRun, params.startedAtMs)
              ? status.lastAiRun
              : null;

          if (failedRun) {
            stopHubGeneratePolling(params.scope);
            useAiGenerationStore.getState().finishTask(params.scope);
            toast.error(
              failedRun.errorMessage ||
                (params.scope === 'workout'
                  ? '오늘 운동 생성에 실패했어요. 다시 시도해 주세요'
                  : '식단 시간표 생성에 실패했어요. 다시 시도해 주세요'),
            );
          }
        }
      })
      .catch(() => {
        // Ignore transient poll errors
      });
  }, AI_POLL_INTERVAL_MS);
}

export interface SendCoachChatParams {
  text: string;
  dateISO?: string;
  contextHint?: string;
}

export async function sendCoachChatMessage(
  params: SendCoachChatParams,
): Promise<ChatMessage | null> {
  const trimmed = params.text.trim();
  if (!trimmed) return null;

  const dateISO = params.dateISO ?? getLocalTodayIso();
  const { detected, baseUrl } = useHubDetectionStore.getState();
  const store = useWorkoutStore.getState();
  const aiGen = useAiGenerationStore.getState();

  const startedAtMs = Date.now();
  const isMealAdjust = Boolean(params.contextHint?.startsWith('meal_adjust:'));
  const chatProgressMessage = resolveChatProgressMessage(params.contextHint);

  // Immediately activate loading state at 0ms before any fetch/network call
  aiGen.startTask('chat', chatProgressMessage, {
    startedAtMs,
    dateISO,
    contextHint: params.contextHint,
  });
  if (isMealAdjust) {
    aiGen.startTask('meal', 'AI가 남은 식단을 재분배하고 있어요', {
      startedAtMs,
      dateISO,
      contextHint: params.contextHint,
    });
  }

  const linkedScopes: AiGenerationScope[] = isMealAdjust
    ? ['chat', 'meal']
    : ['chat'];
  const capturedGenerations: Record<AiGenerationScope, number> = {
    workout: scopeCancellationGeneration.workout,
    meal: scopeCancellationGeneration.meal,
    chat: scopeCancellationGeneration.chat,
  };
  const isScopeCancelled = (scope: AiGenerationScope): boolean =>
    scopeCancellationGeneration[scope] !== capturedGenerations[scope];

  if (detected && baseUrl) {
    // Do NOT insert a temporary client ID into Relay-synced store before Hub confirms authoritative messageId
    try {
      const response = await hubLocalClient.sendChatMessage(baseUrl, {
        text: trimmed,
        dateISO,
        ...(params.contextHint ? { contextHint: params.contextHint } : {}),
        async: true,
      });

      if (isScopeCancelled('chat')) {
        return null;
      }

      const activeLinkedScopes = linkedScopes.filter(
        (s) => !isScopeCancelled(s),
      );
      const serverMsg = response.message;
      const savedServerMsg = serverMsg
        ? store.appendChatMessage(serverMsg)
        : null;

      if (response.assistantMessage) {
        store.appendChatMessage(response.assistantMessage);
        for (const s of activeLinkedScopes) {
          useAiGenerationStore.getState().finishTask(s);
        }
      } else if (savedServerMsg && savedServerMsg.status !== 'failed') {
        useAiGenerationStore
          .getState()
          .attachPendingMessageId(activeLinkedScopes, savedServerMsg.messageId);
        startHubReplyPolling(baseUrl, savedServerMsg.messageId);
      } else {
        for (const s of activeLinkedScopes) {
          useAiGenerationStore.getState().finishTask(s);
        }
      }

      return savedServerMsg;
    } catch {
      if (isScopeCancelled('chat')) {
        return null;
      }
      for (const s of linkedScopes) {
        if (!isScopeCancelled(s)) {
          useAiGenerationStore.getState().finishTask(s);
        }
      }
      toast.error('로컬 허브에 메시지를 보내지 못했어요');
      return null;
    }
  }

  const pendingMessage: ChatMessage = {
    messageId: createClientMessageId(),
    role: 'user',
    text: trimmed,
    createdAt: new Date().toISOString(),
    status: 'pending',
  };
  const saved = store.appendChatMessage(pendingMessage);
  if (!saved) {
    for (const s of linkedScopes) {
      useAiGenerationStore.getState().finishTask(s);
    }
    toast.error('민감한 토큰이나 허용되지 않는 형식이 포함되어 전송할 수 없어요');
    return null;
  }

  useAiGenerationStore
    .getState()
    .attachPendingMessageId(linkedScopes, saved.messageId);

  if (
    hasChatMessageCompleted(
      useWorkoutStore.getState().chatMessages,
      saved.messageId,
    )
  ) {
    for (const s of linkedScopes) {
      useAiGenerationStore.getState().finishTask(s);
    }
  } else {
    for (const s of linkedScopes) {
      scheduleFallbackTimeout(s, saved.messageId);
    }
  }

  return saved;
}

export interface CompactCoachChatResult {
  ok: boolean;
  compacted: boolean;
  compactedMessageCount: number;
  summary: ChatSessionSummary | null;
}

/**
 * Triggers manual conversation compaction via Mac Hub (`POST /api/chat/compact`),
 * or falls back to deterministic local compaction when running offline/Relay-only.
 */
export async function requestCompactCoachChat(): Promise<CompactCoachChatResult> {
  const { detected, baseUrl } = useHubDetectionStore.getState();
  const store = useWorkoutStore.getState();

  if (detected && baseUrl) {
    try {
      const res = await hubLocalClient.compactChat(baseUrl, {
        force: true,
        async: false,
      });
      await syncLocalHubChatAndV3State(baseUrl).catch(() => {});
      if (res.summary) {
        store.setChatSessionSummary(res.summary);
      }
      if (res.compacted) {
        toast.success(
          `이전 대화 ${res.compactedMessageCount ?? 0}건을 정리해 요약과 메모리에 반영했어요`,
        );
      } else {
        toast('정리할 이전 대화가 아직 충분하지 않아요');
      }
      return {
        ok: true,
        compacted: Boolean(res.compacted),
        compactedMessageCount: res.compactedMessageCount ?? 0,
        summary: res.summary ?? store.chatSessionSummary,
      };
    } catch {
      toast.error('로컬 허브 대화 정리에 실패했어요. 잠시 후 다시 시도해 주세요');
      return {
        ok: false,
        compacted: false,
        compactedMessageCount: 0,
        summary: store.chatSessionSummary,
      };
    }
  }

  // Deterministic client-side compaction fallback when Mac Hub is not directly reachable
  const messages = store.chatMessages;
  const existing = store.chatSessionSummary;
  const startIdx = existing
    ? Math.max(
        0,
        messages.findIndex(
          (m) => m.messageId === existing.coveredUntilMessageId,
        ) + 1,
      )
    : 0;
  const uncompressed = messages.slice(startIdx);
  const preserveCount = Math.min(6, uncompressed.length);
  let toCompact = uncompressed.slice(
    0,
    Math.max(0, uncompressed.length - preserveCount),
  );
  if (toCompact.length === 0 && uncompressed.length >= 2) {
    toCompact = uncompressed.slice(0, uncompressed.length - 1);
  }
  if (toCompact.length === 0) {
    toast('정리할 이전 대화가 아직 충분하지 않아요');
    return {
      ok: true,
      compacted: false,
      compactedMessageCount: 0,
      summary: existing,
    };
  }

  const lines = toCompact.slice(-8).map((m) => {
    const label = m.role === 'user' ? '사용자' : '코치';
    return `[${label}] ${m.text.replace(/\s+/g, ' ').trim().slice(0, 110)}`;
  });
  const combined = [
    existing?.summaryText?.trim() ? existing.summaryText.trim().slice(0, 500) : '',
    `정리된 대화 핵심:\n${lines.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 1600);

  const lastCompacted = toCompact[toCompact.length - 1]!;
  const coveredIdx = messages.findIndex(
    (m) => m.messageId === lastCompacted.messageId,
  );
  const nowIso = new Date().toISOString();
  const nextSummary: ChatSessionSummary = {
    summaryId: 'current',
    summaryText: combined,
    coveredUntilMessageId: lastCompacted.messageId,
    coveredMessageCount:
      coveredIdx >= 0
        ? coveredIdx + 1
        : (existing?.coveredMessageCount ?? 0) + toCompact.length,
    compactedAt: nowIso,
    updatedAt: nowIso,
    compactionCount: (existing?.compactionCount ?? 0) + 1,
  };
  const saved = store.setChatSessionSummary(nextSummary);
  toast.success(`이전 대화 ${toCompact.length}건을 요약해 정리했어요`);
  return {
    ok: Boolean(saved),
    compacted: Boolean(saved),
    compactedMessageCount: toCompact.length,
    summary: saved,
  };
}

export interface GenerateTodayPlansResult {
  ok: boolean;
  mode: 'local_hub' | 'chat_fallback' | 'failed';
}

export async function requestGenerateTodayPlans(
  scope: HubTodayPlanScope,
  dateISO: string = getLocalTodayIso(),
): Promise<GenerateTodayPlansResult> {
  const detectionState = useHubDetectionStore.getState();
  const { detected, baseUrl } = detectionState;
  const prevLastAiRunId = detectionState.cachedStatus?.lastAiRun?.id ?? null;
  const store = useWorkoutStore.getState();
  const aiGen = useAiGenerationStore.getState();

  const targetScopes: GeneratePollScope[] =
    scope === 'both' ? ['workout', 'meal'] : [scope];
  const startedAtMs = Date.now();
  const capturedGenerations: Record<GeneratePollScope, number> = {
    workout: scopeCancellationGeneration.workout,
    meal: scopeCancellationGeneration.meal,
  };
  const getActiveTargets = (): GeneratePollScope[] =>
    targetScopes.filter(
      (target) =>
        scopeCancellationGeneration[target] === capturedGenerations[target],
    );

  // Immediately activate loading state at 0ms before any fetch/network call
  for (const target of targetScopes) {
    aiGen.startTask(target, DEFAULT_AI_TASK_MESSAGES[target], {
      startedAtMs,
      dateISO,
    });
  }

  if (detected && baseUrl) {
    const prevWorkout = store.dailyWorkoutPlans[dateISO];
    const prevMeal = store.dailyMealTimelines[dateISO];
    const prevWorkoutRev = prevWorkout?.revision ?? 0;
    const prevMealRev = prevMeal?.revision ?? 0;
    try {
      const res = await hubLocalClient.generateTodayPlans(baseUrl, {
        dateISO,
        scope,
        async: true,
      });
      if (res.workoutPlan) {
        store.upsertDailyWorkoutPlan(res.workoutPlan);
        useAiGenerationStore.getState().finishTask('workout');
      }
      if (res.mealTimeline) {
        store.upsertDailyMealTimeline(res.mealTimeline);
        useAiGenerationStore.getState().finishTask('meal');
      }

      const activeTargets = getActiveTargets();
      if (activeTargets.length === 0) {
        return { ok: false, mode: 'failed' };
      }

      const isAsyncAccepted = res.accepted === true || res.status === 'queued';
      if (activeTargets.includes('workout') && !res.workoutPlan) {
        if (isAsyncAccepted) {
          startHubGeneratePollingForScope({
            baseUrl,
            dateISO,
            scope: 'workout',
            prevRev: prevWorkoutRev,
            prevTimestamp: prevWorkout?.generatedAt,
            startedAtMs,
            prevLastAiRunId,
          });
        } else {
          useAiGenerationStore.getState().finishTask('workout');
        }
      }

      if (activeTargets.includes('meal') && !res.mealTimeline) {
        if (isAsyncAccepted) {
          startHubGeneratePollingForScope({
            baseUrl,
            dateISO,
            scope: 'meal',
            prevRev: prevMealRev,
            prevTimestamp: prevMeal?.updatedAt,
            startedAtMs,
            prevLastAiRunId,
          });
        } else {
          useAiGenerationStore.getState().finishTask('meal');
        }
      }

      toast.success(
        scope === 'workout'
          ? 'Mac 허브에서 오늘 운동 생성을 요청했어요'
          : scope === 'meal'
            ? 'Mac 허브에서 오늘 식단 시간표 생성을 요청했어요'
            : 'Mac 허브에서 오늘 운동과 식단 생성을 요청했어요',
      );
      return { ok: true, mode: 'local_hub' };
    } catch {
      if (getActiveTargets().length === 0) {
        return { ok: false, mode: 'failed' };
      }
      toast.error('허브 생성 요청에 실패했어요. AI 코치 채팅으로 요청할게요');
    }
  }

  const remainingTargetsBeforeFallback = getActiveTargets();
  if (remainingTargetsBeforeFallback.length === 0) {
    return { ok: false, mode: 'failed' };
  }

  const prompt =
    scope === 'workout'
      ? `${dateISO} 오늘 컨디션과 최근 기록에 맞춰 오늘의 운동 루틴을 새로 만들어줘`
      : scope === 'meal'
        ? `${dateISO} 목표에 맞춰 오늘의 식단 시간표를 짜줘. 칼로리나 탄단지를 쉽게 맞춰줘`
        : `${dateISO} 오늘의 운동 루틴과 식단 시간표를 함께 만들어줘`;

  const sent = await sendCoachChatMessage({
    text: prompt,
    dateISO,
    contextHint: `generate_today:${scope}`,
  });
  const activeTargetsAfterFallback = getActiveTargets();
  if (activeTargetsAfterFallback.length === 0) {
    return { ok: false, mode: 'failed' };
  }
  if (sent) {
    useAiGenerationStore
      .getState()
      .attachPendingMessageId(activeTargetsAfterFallback, sent.messageId);

    const alreadyCompleted = hasChatMessageCompleted(
      useWorkoutStore.getState().chatMessages,
      sent.messageId,
    );
    if (alreadyCompleted) {
      for (const target of activeTargetsAfterFallback) {
        useAiGenerationStore.getState().finishTask(target);
      }
    } else if (!(detected && baseUrl)) {
      for (const target of activeTargetsAfterFallback) {
        scheduleFallbackTimeout(target, sent.messageId);
      }
    }

    toast.success('AI 코치에게 생성을 요청했어요');
    return { ok: true, mode: 'chat_fallback' };
  }

  for (const target of activeTargetsAfterFallback) {
    useAiGenerationStore.getState().finishTask(target);
  }
  return { ok: false, mode: 'failed' };
}

export function buildDefaultSurfaceForSchema(
  schema: DynamicFormSchemaDef,
): A2UISurface {
  const inputNodes: A2UINode[] = schema.fields.map((field) => {
    if (field.type === 'nrs_0_10') {
      return {
        id: field.key,
        type: 'NrsScale',
        props: {
          fieldKey: field.key,
          label: field.label,
        },
      };
    }
    if (field.type === 'enum') {
      return {
        id: field.key,
        type: 'SegmentedChoice',
        props: {
          fieldKey: field.key,
          label: field.label,
          options: field.options ?? [],
        },
      };
    }
    if (field.type === 'multi_enum') {
      return {
        id: field.key,
        type: 'ChipMultiSelect',
        props: {
          fieldKey: field.key,
          label: field.label,
          options: field.options ?? [],
        },
      };
    }
    if (field.type === 'boolean') {
      return {
        id: field.key,
        type: 'ToggleSwitch',
        props: {
          fieldKey: field.key,
          label: field.label,
        },
      };
    }
    if (field.type === 'text' || field.type === 'time') {
      return {
        id: field.key,
        type: 'TextAreaField',
        props: {
          fieldKey: field.key,
          label: field.label,
          placeholder: field.placeholder ?? '',
          rows: 2,
        },
      };
    }
    return {
      id: field.key,
      type: 'NumberStepper',
      props: {
        fieldKey: field.key,
        label: field.label,
        unit: field.unit ?? '',
        min: field.min ?? 0,
        max: field.max ?? 999,
        step: field.step ?? 1,
      },
    };
  });

  return {
    surfaceId: schema.targetSurfaceId,
    revision: schema.version,
    title: schema.title,
    createdBy: 'ai',
    updatedAt: new Date().toISOString(),
    schemaId: schema.schemaId,
    nodes: [
      {
        id: `card_${schema.schemaId}`,
        type: 'SectionCard',
        props: {
          title: schema.title,
          subtitle: schema.description ?? 'AI 코치가 추가한 맞춤 입력 항목이에요',
          badge: '커스텀 폼',
        },
        children: [
          ...inputNodes,
          {
            id: `submit_${schema.schemaId}`,
            type: 'SubmitFormButton',
            props: {
              label: '커스텀 항목 저장하기',
              action: 'save_dynamic_record',
            },
          },
        ],
      },
    ],
  };
}

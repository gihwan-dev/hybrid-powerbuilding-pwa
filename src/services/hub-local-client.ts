import type {
  A2UISurface,
  AiActivityStep,
  ChatMessage,
  ChatProposal,
  ChatSessionSummary,
  CoachMemoryItem,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DietProfile,
  DynamicFormSchemaDef,
  DynamicRecord,
} from '@liftlog/sync-protocol';
import { create } from 'zustand';
import type { WeightSessionLog } from '../domain/types';

export const ALLOWED_HUB_AI_PROVIDERS = [
  'agy',
  'gemini',
  'codex',
  'custom',
] as const;

export type HubAiProvider = (typeof ALLOWED_HUB_AI_PROVIDERS)[number];

export type HubRelayState =
  | 'unconfigured'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'auth_error';

export interface HubProviderAvailability {
  id: HubAiProvider;
  label: string;
  installed: boolean;
  executablePath: string | null;
  isDefault: boolean;
}

export type HubMorningAutoScope = 'meal' | 'workout' | 'both';

export interface HubAiConfig {
  provider: HubAiProvider;
  model: string | null;
  customCommand: string[] | null;
  autoAiEnabled: boolean;
  debounceMs: number;
  morningAutoEnabled?: boolean;
  morningTimeHHMM?: string;
  morningScope?: HubMorningAutoScope;
}

export interface HubActiveChatActivity {
  runId: string;
  userMessageId: string | null;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  finishedAt: string | null;
  steps: AiActivityStep[];
}

export interface HubAiRunRecord {
  id: string;
  trigger: string;
  provider: HubAiProvider;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  basedOnSeq: number;
  producedPlanRevision: string | null;
  producedCoachRevision: string | null;
  errorMessage: string | null;
  summary: string | null;
}

export interface HubStatusResponse {
  relayUrl: string | null;
  relayConnected: boolean;
  relayState: HubRelayState;
  relayAuthError: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastPulledSeq: number;
  hubDeviceId: string;
  aiConfig: HubAiConfig;
  lastMorningAutoDateISO?: string | null;
  availableProviders: HubProviderAvailability[];
  activeAiRun: HubAiRunRecord | null;
  lastAiRun: HubAiRunRecord | null;
  activeChatActivity?: HubActiveChatActivity | null;
  pendingOutboundCount: number;
  totalSyncEvents?: number;
}

export interface HubSyncNowResponse {
  ok: boolean;
  pulledCount: number;
  pushedCount: number;
  latestSeq: number;
  lastSyncAt: string;
}

export interface HubPairCreateResponse {
  code: string;
  expiresAt: string;
  relayUrl: string;
}

export interface HubDeviceSummary {
  deviceId: string;
  role: 'hub' | 'client';
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface HubDevicesResponse {
  devices: HubDeviceSummary[];
}

export interface HubDeviceRevokeResponse {
  deviceId: string;
  revokedAt: string;
  closedSockets: number;
}

export interface HubAiConfigResponse {
  config: HubAiConfig;
  lastMorningAutoDateISO?: string | null;
  availableProviders: HubProviderAvailability[];
}

export interface HubChatActivityResponse {
  activity: HubActiveChatActivity | null;
}

export interface HubChatCompactResponse {
  accepted?: boolean;
  ok?: boolean;
  status?: 'queued';
  compacted?: boolean;
  usedFallback?: boolean;
  compactedMessageCount?: number;
  preservedMessageCount?: number;
  appliedMemoryUpdates?: number;
  summary?: ChatSessionSummary | null;
}

export interface HubAiRunsResponse {
  runs: HubAiRunRecord[];
}

export type HubTodayPlanScope = 'workout' | 'meal' | 'both';

export type LocalHubWritableV3EntityType =
  | 'daily_workout_plan'
  | 'daily_meal_timeline'
  | 'diet_profile'
  | 'active_cycle'
  | 'a2ui_surface'
  | 'dynamic_form_schema'
  | 'dynamic_record'
  | 'workout_session';

export interface HubV3EntityUpsertRequest {
  entityType: LocalHubWritableV3EntityType;
  entityKey: string;
  payload: Record<string, unknown>;
  clientUpdatedAt?: string;
}

export interface HubV3EntityUpsertResponse {
  ok: boolean;
  ignored?: boolean;
  reason?: string;
  entityType: LocalHubWritableV3EntityType;
  entityKey: string;
  updatedAt: string;
}

export interface HubV3EntityDeleteRequest {
  entityType: LocalHubWritableV3EntityType;
  entityKey: string;
  deletedAt?: string;
}

export interface HubV3EntityDeleteResponse {
  ok: boolean;
  ignored?: boolean;
  reason?: string;
  entityType: LocalHubWritableV3EntityType;
  entityKey: string;
  deletedAt: string;
}

export interface HubChatMessagesResponse {
  messages: ChatMessage[];
}

export interface HubChatSendRequest {
  text: string;
  dateISO?: string;
  contextHint?: string;
  async?: boolean;
}

export interface HubChatSendResponse {
  accepted?: boolean;
  ok?: boolean;
  status?: 'pending';
  message: ChatMessage;
  assistantMessage?: ChatMessage | null;
  proposals?: ChatProposal[];
  attempts?: number;
  safetyTriggered?: boolean;
  removedSuggestedWeights?: number;
  run?: HubAiRunRecord | null;
  error?: string;
}

export interface HubGenerateTodayRequest {
  dateISO?: string;
  scope?: HubTodayPlanScope;
  async?: boolean;
}

export interface HubGenerateTodayResponse {
  accepted?: boolean;
  ok?: boolean;
  status?: 'queued';
  dateISO: string;
  scope: HubTodayPlanScope;
  attempts?: number;
  safetyTriggered?: boolean;
  removedSuggestedWeights?: number;
  workoutPlan?: DailyWorkoutPlan | null;
  mealTimeline?: DailyMealTimeline | null;
  replyText?: string | null;
  run?: HubAiRunRecord | null;
  error?: string;
}

export interface HubV3StateResponse {
  dailyWorkoutPlans: Record<string, DailyWorkoutPlan>;
  dailyMealTimelines: Record<string, DailyMealTimeline>;
  dietProfile: DietProfile | null;
  a2uiSurfaces: Record<string, A2UISurface>;
  dynamicFormSchemas: Record<string, DynamicFormSchemaDef>;
  recentDynamicRecords: DynamicRecord[];
  workoutSessions?: WeightSessionLog[];
  deletedWorkoutSessions?: Array<{ sessionId: string; deletedAt: string }>;
  coachMemories?: CoachMemoryItem[];
  archivedCoachMemories?: CoachMemoryItem[];
  deletedCoachMemories?: Array<{ memoryId: string; deletedAt: string }>;
  chatSessionSummary?: ChatSessionSummary | null;
  lastPulledSeq: number;
}

export interface HubDetectionResult {
  detected: boolean;
  baseUrl: string | null;
  version?: string;
}

export interface HubDetectionState {
  checked: boolean;
  detected: boolean;
  baseUrl: string | null;
  relayState: HubRelayState | null;
  lastSyncAt: string | null;
  aiProvider: HubAiProvider | null;
  cachedStatus: HubStatusResponse | null;
  cachedStatusAtMs: number | null;
  setDetection: (result: HubDetectionResult) => void;
  setLiveStatus: (
    relayState: HubRelayState,
    lastSyncAt: string | null,
    aiProvider?: HubAiProvider | null,
  ) => void;
  setCachedStatus: (status: HubStatusResponse) => void;
  reset: () => void;
}

export const useHubDetectionStore = create<HubDetectionState>()((set) => ({
  checked: false,
  detected: false,
  baseUrl: null,
  relayState: null,
  lastSyncAt: null,
  aiProvider: null,
  cachedStatus: null,
  cachedStatusAtMs: null,
  setDetection: (result) =>
    set({
      checked: true,
      detected: result.detected,
      baseUrl: result.baseUrl,
    }),
  setLiveStatus: (relayState, lastSyncAt, aiProvider) =>
    set((prev) => ({
      relayState,
      lastSyncAt,
      ...(aiProvider !== undefined ? { aiProvider } : { aiProvider: prev.aiProvider }),
    })),
  setCachedStatus: (status) =>
    set({
      cachedStatus: status,
      cachedStatusAtMs: Date.now(),
      relayState: status.relayState,
      lastSyncAt: status.lastSyncAt,
      aiProvider: status.aiConfig?.provider ?? null,
    }),
  reset: () =>
    set({
      checked: false,
      detected: false,
      baseUrl: null,
      relayState: null,
      lastSyncAt: null,
      aiProvider: null,
      cachedStatus: null,
      cachedStatusAtMs: null,
    }),
}));

export class HubLocalApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string = `http_${status}`) {
    super(message);
    this.name = 'HubLocalApiError';
    this.status = status;
    this.code = code;
  }
}

const ALLOWED_PROVIDER_SET = new Set<string>(ALLOWED_HUB_AI_PROVIDERS);
const DEFAULT_HUB_TIMEOUT_MS = 10_000;
export const SYNC_HUB_AI_TIMEOUT_MS = 185_000;
const HEALTH_TIMEOUT_MS = 2_000;

export function filterAllowedProviders(
  providers: readonly HubProviderAvailability[],
): HubProviderAvailability[] {
  return providers.filter((item) => ALLOWED_PROVIDER_SET.has(item.id));
}

function isLoopbackLocation(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const protocol = window.location.protocol.toLowerCase();
  const hostname = window.location.hostname.toLowerCase();
  return (
    protocol === 'http:' &&
    (hostname === '127.0.0.1' || hostname === 'localhost')
  );
}

async function fetchHubJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_HUB_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);

  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
    if (!res.ok) {
      let code = `http_${res.status}`;
      let message = `허브 요청이 실패했어요 (HTTP ${res.status}).`;
      try {
        const errBody = (await res.json()) as Record<string, unknown>;
        if (typeof errBody.code === 'string' && errBody.code.trim()) {
          code = errBody.code.trim();
        }
        if (typeof errBody.error === 'string' && errBody.error.trim()) {
          message = errBody.error.trim();
        }
      } catch {
        // Non-JSON error body
      }
      throw new HubLocalApiError(message, res.status, code);
    }
    return (await res.json()) as T;
  } catch (error) {
    if (error instanceof HubLocalApiError) {
      throw error;
    }
    throw new HubLocalApiError(
      '로컬 허브 서버에 연결하지 못했어요. 허브가 실행 중인지 확인해 주세요.',
      0,
      'network_error',
    );
  } finally {
    clearTimeout(timer);
  }
}

export function createHubLocalClient(
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
) {
  async function probeBaseUrl(baseUrl: string): Promise<HubDetectionResult> {
    const normalized = baseUrl.replace(/\/+$/, '');
    try {
      const data = await fetchHubJson<{
        ok?: boolean;
        service?: string;
        version?: string;
      }>(
        fetchImpl,
        `${normalized}/api/health`,
        { method: 'GET' },
        HEALTH_TIMEOUT_MS,
      );
      if (data?.ok === true && data.service === 'liftlog-hub') {
        return {
          detected: true,
          baseUrl: normalized,
          ...(typeof data.version === 'string' ? { version: data.version } : {}),
        };
      }
      return { detected: false, baseUrl: null };
    } catch {
      return { detected: false, baseUrl: null };
    }
  }

  return {
    async detectLocalHub(options?: {
      baseUrl?: string;
      probeDefaultPort?: boolean;
    }): Promise<HubDetectionResult> {
      if (options?.baseUrl) {
        return probeBaseUrl(options.baseUrl);
      }
      if (!isLoopbackLocation()) {
        return { detected: false, baseUrl: null };
      }

      const origin = window.location.origin;
      const sameOrigin = await probeBaseUrl(origin);
      if (sameOrigin.detected) {
        return sameOrigin;
      }

      if (
        options?.probeDefaultPort &&
        origin !== 'http://127.0.0.1:4318' &&
        origin !== 'http://localhost:4318'
      ) {
        return probeBaseUrl('http://127.0.0.1:4318');
      }

      return { detected: false, baseUrl: null };
    },

    async getStatus(baseUrl: string): Promise<HubStatusResponse> {
      const data = await fetchHubJson<HubStatusResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/status`,
        { method: 'GET' },
      );
      return {
        ...data,
        availableProviders: filterAllowedProviders(data.availableProviders ?? []),
      };
    },

    async syncNow(baseUrl: string): Promise<HubSyncNowResponse> {
      return fetchHubJson<HubSyncNowResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/sync/now`,
        { method: 'POST' },
      );
    },

    async createPairingCode(
      baseUrl: string,
      label?: string,
    ): Promise<HubPairCreateResponse> {
      return fetchHubJson<HubPairCreateResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/pairing/create`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(label?.trim() ? { label: label.trim() } : {}),
        },
      );
    },

    async listDevices(baseUrl: string): Promise<HubDevicesResponse> {
      return fetchHubJson<HubDevicesResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/devices`,
        { method: 'GET' },
      );
    },

    async revokeDevice(
      baseUrl: string,
      deviceId: string,
    ): Promise<HubDeviceRevokeResponse> {
      return fetchHubJson<HubDeviceRevokeResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/devices/revoke`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId }),
        },
      );
    },

    async getAiConfig(baseUrl: string): Promise<HubAiConfigResponse> {
      const data = await fetchHubJson<HubAiConfigResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/ai/config`,
        { method: 'GET' },
      );
      return {
        ...data,
        availableProviders: filterAllowedProviders(data.availableProviders ?? []),
      };
    },

    async updateAiConfig(
      baseUrl: string,
      patch: Partial<HubAiConfig>,
    ): Promise<HubAiConfigResponse> {
      const data = await fetchHubJson<HubAiConfigResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/ai/config`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      return {
        ...data,
        availableProviders: filterAllowedProviders(data.availableProviders ?? []),
      };
    },

    async triggerAiRun(
      baseUrl: string,
      options?: { async?: boolean; trigger?: string },
    ): Promise<{ accepted?: boolean; ok?: boolean; activeAiRun?: HubAiRunRecord | null }> {
      return fetchHubJson(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/ai/run`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            async: options?.async ?? true,
            trigger: options?.trigger ?? 'manual',
          }),
        },
      );
    },

    async listAiRuns(
      baseUrl: string,
      limit: number = 20,
    ): Promise<HubAiRunsResponse> {
      return fetchHubJson<HubAiRunsResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/ai/runs?limit=${Math.max(1, Math.min(limit, 100))}`,
        { method: 'GET' },
      );
    },

    async getChatMessages(
      baseUrl: string,
      limit: number = 50,
    ): Promise<HubChatMessagesResponse> {
      return fetchHubJson<HubChatMessagesResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/chat/messages?limit=${Math.max(1, Math.min(limit, 200))}`,
        { method: 'GET' },
      );
    },

    async getChatActivity(baseUrl: string): Promise<HubChatActivityResponse> {
      return fetchHubJson<HubChatActivityResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/chat/activity`,
        { method: 'GET' },
      );
    },

    async compactChat(
      baseUrl: string,
      options?: { force?: boolean; async?: boolean },
    ): Promise<HubChatCompactResponse> {
      return fetchHubJson<HubChatCompactResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/chat/compact`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            force: options?.force ?? true,
            async: options?.async ?? false,
          }),
        },
        options?.async ? DEFAULT_HUB_TIMEOUT_MS : SYNC_HUB_AI_TIMEOUT_MS,
      );
    },

    async sendChatMessage(
      baseUrl: string,
      params: HubChatSendRequest,
    ): Promise<HubChatSendResponse> {
      return fetchHubJson<HubChatSendResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/chat/send`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        },
        params.async === false ? SYNC_HUB_AI_TIMEOUT_MS : DEFAULT_HUB_TIMEOUT_MS,
      );
    },

    async generateTodayPlans(
      baseUrl: string,
      params?: HubGenerateTodayRequest,
    ): Promise<HubGenerateTodayResponse> {
      return fetchHubJson<HubGenerateTodayResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/generate-today`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params ?? {}),
        },
        params?.async === false
          ? SYNC_HUB_AI_TIMEOUT_MS
          : DEFAULT_HUB_TIMEOUT_MS,
      );
    },

    async getV3State(
      baseUrl: string,
      limit: number = 50,
    ): Promise<HubV3StateResponse> {
      return fetchHubJson<HubV3StateResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/state?limit=${Math.max(1, Math.min(limit, 200))}`,
        { method: 'GET' },
      );
    },

    async upsertCoachMemory(
      baseUrl: string,
      memory: CoachMemoryItem,
    ): Promise<{ ok: boolean; memory: CoachMemoryItem }> {
      return fetchHubJson<{ ok: boolean; memory: CoachMemoryItem }>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/memories/upsert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(memory),
        },
      );
    },

    async deleteCoachMemory(
      baseUrl: string,
      memoryId: string,
      updatedAt?: string,
    ): Promise<{ ok: boolean; memoryId: string; archivedAt: string }> {
      return fetchHubJson<{ ok: boolean; memoryId: string; archivedAt: string }>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/memories/delete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memoryId,
            ...(updatedAt ? { updatedAt } : {}),
          }),
        },
      );
    },

    async upsertV3Entity(
      baseUrl: string,
      params: HubV3EntityUpsertRequest,
    ): Promise<HubV3EntityUpsertResponse> {
      return fetchHubJson<HubV3EntityUpsertResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/entities/upsert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        },
      );
    },

    async deleteV3Entity(
      baseUrl: string,
      params: HubV3EntityDeleteRequest,
    ): Promise<HubV3EntityDeleteResponse> {
      return fetchHubJson<HubV3EntityDeleteResponse>(
        fetchImpl,
        `${baseUrl.replace(/\/+$/, '')}/api/v3/entities/delete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        },
      );
    },
  };
}

export const hubLocalClient = createHubLocalClient();

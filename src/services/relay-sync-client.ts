import {
  PairClaimRequestSchema,
  PairClaimResponseSchema,
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PULL_MAX_LIMIT,
  SyncEventInputSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  WsTicketResponseSchema,
  assertNoSecretKeysInPayload,
  canRoleWriteEntity,
  normalizePairingCode,
  type PairClaimResponse,
  type SyncEventInput,
  type SyncPullResponse,
  type SyncPushResponse,
  type WsTicketResponse,
} from '@liftlog/sync-protocol';
import {
  validateRelayUrl,
  type RelaySyncConfig,
} from './relay-sync-storage';

export const DEFAULT_RELAY_FETCH_TIMEOUT_MS = 15_000;
export const WS_CLOSE_CODE_REVOKED = 4001;
export const WS_CLOSE_CODE_TOKEN_ROTATED = 4002;
export const RELAY_RECONNECT_DELAYS_MS = [
  1_000,
  2_000,
  4_000,
  8_000,
  15_000,
  30_000,
] as const;

export class RelaySyncError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isAuthError: boolean;

  constructor(
    message: string,
    status: number,
    code: string = `http_${status}`,
  ) {
    super(message);
    this.name = 'RelaySyncError';
    this.status = status;
    this.code = code;
    this.isAuthError = isAuthFailureStatus(status);
  }
}

export function isAuthFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

export function isAuthCloseCode(code: number | undefined): boolean {
  return code === WS_CLOSE_CODE_REVOKED || code === WS_CLOSE_CODE_TOKEN_ROTATED;
}

export function toWebSocketUrl(relayUrl: string, ticket: string): string {
  const validated = validateRelayUrl(relayUrl);
  if (!validated.ok) {
    throw new RelaySyncError(validated.error, 400, 'invalid_relay_url');
  }
  const url = new URL(validated.url);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = url.toString().replace(/\/+$/, '');
  return `${base}/ws?ticket=${encodeURIComponent(ticket)}`;
}

export interface ClaimPairingCodeParams {
  code: string;
  deviceId: string;
  deviceName: string;
  deviceRole?: 'mobile' | 'client';
}

export interface RelaySyncClient {
  claimPairingCode: (
    relayUrl: string,
    params: ClaimPairingCodeParams,
  ) => Promise<PairClaimResponse>;
  pushEvents: (
    config: RelaySyncConfig,
    events: readonly SyncEventInput[],
  ) => Promise<SyncPushResponse>;
  pullEvents: (
    config: RelaySyncConfig,
    afterSeq: number,
    limit?: number,
  ) => Promise<SyncPullResponse>;
  issueWsTicket: (config: RelaySyncConfig) => Promise<WsTicketResponse>;
}

function mapRelayErrorMessage(status: number, code: string): string {
  if (code === 'invalid_pairing_code') {
    return '페어링 코드가 올바르지 않아요. 허브 화면의 6자리 코드를 다시 확인해 주세요.';
  }
  if (code === 'pairing_code_expired') {
    return '페어링 코드 유효 시간이 지났어요. 허브에서 새 코드를 발급해 주세요.';
  }
  if (code === 'pairing_code_used') {
    return '이미 사용된 페어링 코드예요. 허브에서 새 코드를 발급해 주세요.';
  }
  if (code === 'rate_limited' || status === 429) {
    return '실패 횟수가 많아 잠시 차단됐어요. 몇 분 뒤 다시 시도해 주세요.';
  }
  if (code === 'forbidden_entity_type') {
    return '이 기기에서 수정할 수 없는 데이터 항목이 포함됐어요.';
  }
  if (status === 401 || status === 403) {
    return '기기 연결이 해제됐어요. 허브에서 새 6자리 코드를 발급해 다시 연결해 주세요.';
  }
  if (status >= 500) {
    return 'Relay 서버가 잠시 응답하지 않아요. 잠시 후 다시 시도해 주세요.';
  }
  return `Relay 요청을 처리하지 못했어요 (HTTP ${status}).`;
}

async function parseRelayError(response: Response): Promise<RelaySyncError> {
  let code = `http_${response.status}`;
  try {
    const raw = (await response.json()) as Record<string, unknown>;
    if (typeof raw.code === 'string' && raw.code.trim()) {
      code = raw.code.trim();
    }
  } catch {
    // Non-JSON error response
  }
  return new RelaySyncError(
    mapRelayErrorMessage(response.status, code),
    response.status,
    code,
  );
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('timeout'));
  }, timeoutMs);

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof RelaySyncError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new RelaySyncError(
        'Relay 서버 응답 시간이 초과됐어요. 네트워크 상태를 확인해 주세요.',
        0,
        'timeout',
      );
    }
    throw new RelaySyncError(
      'Relay 서버에 연결하지 못했어요. 주소와 네트워크 상태를 확인해 주세요.',
      0,
      'network_error',
    );
  } finally {
    clearTimeout(timer);
  }
}

function assertValidAuthConfig(config: RelaySyncConfig): {
  relayUrl: string;
  deviceToken: string;
} {
  const validated = validateRelayUrl(config.relayUrl);
  if (!validated.ok) {
    throw new RelaySyncError(validated.error, 400, 'invalid_relay_url');
  }
  const token = config.deviceToken.trim();
  if (!token) {
    throw new RelaySyncError(
      '기기 인증 정보가 없어요. 허브에서 새 페어링 코드로 연결해 주세요.',
      401,
      'missing_device_token',
    );
  }
  return { relayUrl: validated.url, deviceToken: token };
}

export function createRelaySyncClient(
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
  timeoutMs: number = DEFAULT_RELAY_FETCH_TIMEOUT_MS,
): RelaySyncClient {
  return {
    async claimPairingCode(
      relayUrl: string,
      params: ClaimPairingCodeParams,
    ): Promise<PairClaimResponse> {
      const validatedUrl = validateRelayUrl(relayUrl);
      if (!validatedUrl.ok) {
        throw new RelaySyncError(validatedUrl.error, 400, 'invalid_relay_url');
      }

      const normalizedCode = normalizePairingCode(params.code);
      const requestParsed = PairClaimRequestSchema.safeParse({
        code: normalizedCode,
        deviceId: params.deviceId,
        label: params.deviceName.trim() || '모바일 기기',
      });
      if (!requestParsed.success) {
        throw new RelaySyncError(
          '6자리 페어링 코드(영문 대문자 및 숫자)와 기기 이름을 확인해 주세요.',
          400,
          'validation_error',
        );
      }

      const res = await fetchWithTimeout(
        fetchImpl,
        `${validatedUrl.url}/pair/claim`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestParsed.data),
        },
        timeoutMs,
      );

      if (!res.ok) {
        throw await parseRelayError(res);
      }

      const rawJson: unknown = await res.json();
      const parsed = PairClaimResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new RelaySyncError(
          'Relay 페어링 응답 형식이 올바르지 않아요.',
          502,
          'invalid_response',
        );
      }
      return parsed.data;
    },

    async pushEvents(
      config: RelaySyncConfig,
      events: readonly SyncEventInput[],
    ): Promise<SyncPushResponse> {
      const { relayUrl, deviceToken } = assertValidAuthConfig(config);
      if (events.length === 0) {
        return {
          acceptedCount: 0,
          duplicateCount: 0,
          latestSeq: 0,
          events: [],
        };
      }

      const validatedEvents: SyncEventInput[] = [];
      for (const event of events) {
        // Strict single-ownership enforcement: mobile/web client must never push ai_plan or ai_coach
        if (!canRoleWriteEntity('client', event.entityType)) {
          throw new RelaySyncError(
            '클라이언트는 AI 코칭 또는 AI 플랜 데이터를 전송할 수 없어요.',
            403,
            'forbidden_entity_type',
          );
        }
        assertNoSecretKeysInPayload(
          event.payload,
          `relay_push.${event.entityType}.${event.entityKey}`,
        );
        validatedEvents.push(SyncEventInputSchema.parse(event));
      }

      const res = await fetchWithTimeout(
        fetchImpl,
        `${relayUrl}/sync/push`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${deviceToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ events: validatedEvents }),
        },
        timeoutMs,
      );

      if (!res.ok) {
        throw await parseRelayError(res);
      }

      const rawJson: unknown = await res.json();
      const parsed = SyncPushResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new RelaySyncError(
          'Relay 업로드 응답 형식이 올바르지 않아요.',
          502,
          'invalid_response',
        );
      }
      return parsed.data;
    },

    async pullEvents(
      config: RelaySyncConfig,
      afterSeq: number,
      limit: number = SYNC_PULL_DEFAULT_LIMIT,
    ): Promise<SyncPullResponse> {
      const { relayUrl, deviceToken } = assertValidAuthConfig(config);
      const safeAfter = Math.max(0, Math.floor(afterSeq));
      const safeLimit = Math.max(1, Math.min(Math.floor(limit), SYNC_PULL_MAX_LIMIT));

      const res = await fetchWithTimeout(
        fetchImpl,
        `${relayUrl}/sync/pull?after=${safeAfter}&limit=${safeLimit}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${deviceToken}`,
          },
        },
        timeoutMs,
      );

      if (!res.ok) {
        throw await parseRelayError(res);
      }

      const rawJson: unknown = await res.json();
      const parsed = SyncPullResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new RelaySyncError(
          'Relay 다운로드 응답 형식이 올바르지 않아요.',
          502,
          'invalid_response',
        );
      }
      return parsed.data;
    },

    async issueWsTicket(config: RelaySyncConfig): Promise<WsTicketResponse> {
      const { relayUrl, deviceToken } = assertValidAuthConfig(config);
      const res = await fetchWithTimeout(
        fetchImpl,
        `${relayUrl}/ws/ticket`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${deviceToken}`,
          },
        },
        timeoutMs,
      );

      if (!res.ok) {
        throw await parseRelayError(res);
      }

      const rawJson: unknown = await res.json();
      const parsed = WsTicketResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new RelaySyncError(
          '실시간 연결 티켓 응답 형식이 올바르지 않아요.',
          502,
          'invalid_response',
        );
      }
      return parsed.data;
    },
  };
}

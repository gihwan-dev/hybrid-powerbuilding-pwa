import {
  DeviceListResponseSchema,
  DeviceRevokeResponseSchema,
  HubBootstrapResponseSchema,
  PairCreateRequestSchema,
  PairCreateResponseSchema,
  SYNC_PUSH_MAX_EVENTS,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  WsServerMessageSchema,
  WsTicketResponseSchema,
  type DeviceListResponse,
  type DeviceRevokeResponse,
  type PairCreateRequest,
  type StoredSyncEvent,
  type SyncEventInput,
} from '@liftlog/sync-protocol';
import type { CredentialsStore } from './credentials';
import type { HubDatabase } from './db';

export type RelayConnectionState =
  | 'unconfigured'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'auth_error';

export interface WebSocketMessageEventLike {
  data: unknown;
}

export interface WebSocketCloseEventLike {
  code?: number;
  reason?: string;
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (event: WebSocketMessageEventLike) => void,
  ): void;
  addEventListener(
    type: 'close',
    listener: (event?: WebSocketCloseEventLike) => void,
  ): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(
    type: 'message',
    listener: (event: WebSocketMessageEventLike) => void,
  ): void;
  removeEventListener(
    type: 'close',
    listener: (event?: WebSocketCloseEventLike) => void,
  ): void;
  removeEventListener(type: 'error', listener: (event: unknown) => void): void;
}

export type WebSocketConstructorLike = new (url: string) => WebSocketLike;

export interface RelayBridgeOptions {
  db: HubDatabase;
  credentials: CredentialsStore;
  relayUrl?: string;
  pullLimit?: number;
  pingIntervalMs?: number;
  fetchTimeoutMs?: number;
  reconnectDelaysMs?: readonly number[];
  fetchImpl?: typeof fetch;
  WebSocketImpl?: WebSocketConstructorLike;
  onNewEvents?: (events: StoredSyncEvent[]) => void;
  now?: () => number;
}

export interface RelaySyncResult {
  pulledCount: number;
  pushedCount: number;
  latestSeq: number;
  lastSyncAt: string;
}

export interface RelayBridgeStatus {
  relayUrl: string | null;
  state: RelayConnectionState;
  connected: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  authError: string | null;
  reconnectAttempt: number;
}

export class RelayHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'RelayHttpError';
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_RECONNECT_DELAYS_MS = [
  1_000, 2_000, 5_000, 15_000, 30_000,
] as const;
export const DEFAULT_PULL_LIMIT = 200;
export const DEFAULT_PING_INTERVAL_MS = 30_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

export const WS_CLOSE_CODE_REVOKED = 4001;
export const WS_CLOSE_CODE_TOKEN_ROTATED = 4002;

const NON_RETRYABLE_AUTH_HTTP_STATUSES = new Set([401, 403]);
const NON_RETRYABLE_WS_CLOSE_CODES = new Set([
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_CODE_TOKEN_ROTATED,
]);

const WS_READY_STATE_OPEN = 1;

function toWebSocketBaseUrl(httpUrl: string): string {
  const url = new URL(httpUrl);
  if (url.protocol === 'https:') {
    url.protocol = 'wss:';
  } else if (url.protocol === 'http:') {
    url.protocol = 'ws:';
  }
  return url.toString().replace(/\/+$/, '');
}

async function parseErrorResponse(response: Response): Promise<RelayHttpError> {
  let code = `http_${response.status}`;
  let message = `Relay request failed with HTTP ${response.status}`;
  try {
    const raw = (await response.json()) as Record<string, unknown>;
    if (typeof raw.code === 'string' && raw.code.trim()) {
      code = raw.code.trim();
    }
    if (typeof raw.error === 'string' && raw.error.trim()) {
      message = raw.error.trim();
    }
  } catch {
    // Response was not JSON
  }
  return new RelayHttpError(response.status, code, message);
}

/**
 * Outbound-only sync bridge between the local Mac hub daemon and Cloudflare Relay.
 * Opens zero inbound listening ports.
 */
export class RelayBridge {
  private readonly db: HubDatabase;
  private readonly credentials: CredentialsStore;
  private readonly pullLimit: number;
  private readonly pingIntervalMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly reconnectDelaysMs: readonly number[];
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketImpl: WebSocketConstructorLike;
  private readonly onNewEvents?: (events: StoredSyncEvent[]) => void;
  private readonly now: () => number;

  private running = false;
  private connectGeneration = 0;
  private connectionState: RelayConnectionState = 'disconnected';
  private lastError: string | null = null;
  private authError: string | null = null;
  private reconnectSuppressed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private activeSocket: WebSocketLike | null = null;
  private activeSocketCleanup: (() => void) | null = null;
  private readonly activeFetchControllers = new Set<AbortController>();

  private syncInFlight: Promise<RelaySyncResult> | null = null;
  private syncQueuedAgain = false;

  constructor(options: RelayBridgeOptions) {
    this.db = options.db;
    this.credentials = options.credentials;
    this.pullLimit = Math.max(
      1,
      Math.min(options.pullLimit ?? DEFAULT_PULL_LIMIT, 500),
    );
    this.pingIntervalMs = Math.max(
      50,
      options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS,
    );
    this.fetchTimeoutMs = Math.max(
      50,
      options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    );
    this.reconnectDelaysMs =
      options.reconnectDelaysMs && options.reconnectDelaysMs.length > 0
        ? options.reconnectDelaysMs
        : DEFAULT_RECONNECT_DELAYS_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.WebSocketImpl =
      options.WebSocketImpl ??
      (globalThis.WebSocket as unknown as WebSocketConstructorLike);
    this.onNewEvents = options.onNewEvents;
    this.now = options.now ?? (() => Date.now());

    if (options.relayUrl?.trim()) {
      this.db.setRelayUrl(options.relayUrl.trim());
    }

    if (!this.getRelayUrl() || !this.credentials.getDeviceToken()) {
      this.connectionState = 'unconfigured';
    }
  }

  getRelayUrl(): string | null {
    return this.db.getRelayUrl();
  }

  getStatus(): RelayBridgeStatus {
    const relayUrl = this.getRelayUrl();
    const configured = Boolean(relayUrl && this.credentials.getDeviceToken());
    const state: RelayConnectionState = configured
      ? this.connectionState
      : 'unconfigured';

    return {
      relayUrl,
      state,
      connected: state === 'connected',
      lastSyncAt: this.db.getLastSyncAt(),
      lastError: this.lastError,
      authError: this.authError,
      reconnectAttempt: this.reconnectAttempt,
    };
  }

  private requireAuthConfig(): { relayUrl: string; deviceToken: string } {
    const relayUrl = this.getRelayUrl();
    if (!relayUrl) {
      throw new RelayHttpError(
        503,
        'relay_unconfigured',
        'Relay URL is not configured',
      );
    }
    const deviceToken = this.credentials.getDeviceToken();
    if (!deviceToken) {
      throw new RelayHttpError(
        503,
        'device_token_missing',
        'Hub device token is not configured',
      );
    }
    return { relayUrl, deviceToken };
  }

  private async fetchWithTimeout(
    url: string,
    init?: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    this.activeFetchControllers.add(controller);

    const timeoutTimer = setTimeout(() => {
      controller.abort(
        new Error(`Relay request timed out after ${this.fetchTimeoutMs}ms`),
      );
    }, this.fetchTimeoutMs);
    timeoutTimer.unref?.();

    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutTimer);
      this.activeFetchControllers.delete(controller);
    }
  }

  private abortInFlightFetches(): void {
    for (const controller of [...this.activeFetchControllers]) {
      try {
        controller.abort(new Error('RelayBridge stopped'));
      } catch {
        // Ignore already-aborted controllers
      }
    }
    this.activeFetchControllers.clear();
  }

  private enterAuthError(message: string): void {
    this.running = false;
    this.authError = message;
    this.lastError = message;
    this.reconnectSuppressed = true;
    this.connectionState = 'auth_error';
    this.clearTimers();
    this.detachSocket(true);
  }

  start(): void {
    if (this.running && !this.reconnectSuppressed) return;
    this.running = true;
    this.authError = null;
    this.reconnectSuppressed = false;
    this.reconnectAttempt = 0;
    void this.connectCycle();
  }

  stop(): void {
    this.running = false;
    this.connectGeneration += 1;
    this.clearTimers();
    this.abortInFlightFetches();
    this.detachSocket(true);
    this.connectionState =
      this.getRelayUrl() && this.credentials.getDeviceToken()
        ? 'disconnected'
        : 'unconfigured';
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private detachSocket(closeSocket: boolean): void {
    const cleanup = this.activeSocketCleanup;
    const socket = this.activeSocket;
    this.activeSocketCleanup = null;
    this.activeSocket = null;
    if (cleanup) {
      cleanup();
    }
    if (closeSocket && socket) {
      try {
        socket.close(1000, 'hub_stopping');
      } catch {
        // Ignore already-closed socket
      }
    }
  }

  private scheduleReconnect(generation: number): void {
    if (!this.running || this.reconnectSuppressed) return;
    if (generation !== this.connectGeneration) return;
    if (this.reconnectTimer !== null) return;

    const index = Math.min(
      this.reconnectAttempt,
      this.reconnectDelaysMs.length - 1,
    );
    const delayMs = this.reconnectDelaysMs[index] ?? 30_000;
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.running || this.reconnectSuppressed) return;
      if (generation !== this.connectGeneration) return;
      void this.connectCycle();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async connectCycle(): Promise<void> {
    if (!this.running || this.reconnectSuppressed) return;

    const generation = ++this.connectGeneration;

    const relayUrl = this.getRelayUrl();
    const deviceToken = this.credentials.getDeviceToken();
    if (!relayUrl || !deviceToken) {
      this.connectionState = 'unconfigured';
      return;
    }

    this.clearTimers();
    this.detachSocket(true);
    this.connectionState = 'connecting';

    try {
      await this.syncNow();
      if (!this.running || generation !== this.connectGeneration) return;
      await this.openWebSocket(relayUrl, deviceToken, generation);
    } catch (error) {
      if (!this.running || generation !== this.connectGeneration) return;
      if (
        error instanceof RelayHttpError &&
        NON_RETRYABLE_AUTH_HTTP_STATUSES.has(error.status)
      ) {
        this.enterAuthError(error.message);
        return;
      }
      this.lastError =
        error instanceof Error ? error.message : 'Relay connection failed';
      this.connectionState = 'disconnected';
      this.scheduleReconnect(generation);
    }
  }

  private async openWebSocket(
    relayUrl: string,
    deviceToken: string,
    generation: number,
  ): Promise<void> {
    const ticketRes = await this.fetchWithTimeout(`${relayUrl}/ws/ticket`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
      },
    });

    if (!this.running || generation !== this.connectGeneration) return;

    if (!ticketRes.ok) {
      throw await parseErrorResponse(ticketRes);
    }

    const ticketData = WsTicketResponseSchema.parse(await ticketRes.json());
    if (!this.running || generation !== this.connectGeneration) return;

    const wsBase = toWebSocketBaseUrl(relayUrl);
    const wsUrl = `${wsBase}/ws?ticket=${encodeURIComponent(ticketData.ticket)}`;
    const ws = new this.WebSocketImpl(wsUrl);
    this.activeSocket = ws;

    let lastTickMs = this.now();
    let handledDisconnect = false;

    const handleDisconnect = (options?: {
      reason?: string;
      closeCode?: number;
      forceCloseSocket?: boolean;
    }): void => {
      if (handledDisconnect) return;
      if (generation !== this.connectGeneration) return;
      handledDisconnect = true;

      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }

      if (
        options?.closeCode !== undefined &&
        NON_RETRYABLE_WS_CLOSE_CODES.has(options.closeCode)
      ) {
        const authMsg = `WebSocket closed by relay with auth code ${options.closeCode}${options.reason ? ` (${options.reason})` : ''}`;
        this.enterAuthError(authMsg);
        return;
      }

      this.detachSocket(Boolean(options?.forceCloseSocket));

      if (!this.running) {
        this.connectionState = 'disconnected';
        return;
      }
      if (options?.reason) {
        this.lastError = options.reason;
      }
      this.connectionState = 'disconnected';
      this.scheduleReconnect(generation);
    };

    const onOpen = (): void => {
      if (
        !this.running ||
        generation !== this.connectGeneration ||
        this.activeSocket !== ws
      ) {
        return;
      }
      this.connectionState = 'connected';
      this.reconnectAttempt = 0;
      this.lastError = null;
      this.authError = null;
      lastTickMs = this.now();

      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
      }
      this.pingTimer = setInterval(() => {
        if (
          !this.running ||
          generation !== this.connectGeneration ||
          this.activeSocket !== ws
        ) {
          return;
        }
        const currentMs = this.now();
        const elapsedMs = currentMs - lastTickMs;
        lastTickMs = currentMs;

        // Detect macOS sleep/wake clock jumps and force catch-up sync
        if (elapsedMs > this.pingIntervalMs * 2.5) {
          void this.syncNow().catch((err) => {
            if (
              err instanceof RelayHttpError &&
              NON_RETRYABLE_AUTH_HTTP_STATUSES.has(err.status)
            ) {
              this.enterAuthError(err.message);
            }
          });
        }

        if (ws.readyState !== WS_READY_STATE_OPEN) {
          handleDisconnect({
            reason: 'WebSocket is no longer open',
            forceCloseSocket: true,
          });
          return;
        }

        try {
          ws.send(JSON.stringify({ type: 'ping', ts: currentMs }));
        } catch {
          handleDisconnect({
            reason: 'WebSocket ping send failed',
            forceCloseSocket: true,
          });
        }
      }, this.pingIntervalMs);
      this.pingTimer.unref?.();
    };

    const onMessage = (event: WebSocketMessageEventLike): void => {
      if (
        !this.running ||
        generation !== this.connectGeneration ||
        this.activeSocket !== ws
      ) {
        return;
      }
      const rawData =
        typeof event.data === 'string'
          ? event.data
          : Buffer.isBuffer(event.data)
            ? event.data.toString('utf8')
            : '';
      if (!rawData) return;

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawData);
      } catch {
        return;
      }

      const parsed = WsServerMessageSchema.safeParse(parsedJson);
      if (!parsed.success) return;

      if (parsed.data.type === 'sync_available') {
        void this.syncNow().catch((err) => {
          if (
            err instanceof RelayHttpError &&
            NON_RETRYABLE_AUTH_HTTP_STATUSES.has(err.status)
          ) {
            this.enterAuthError(err.message);
            return;
          }
          this.lastError =
            err instanceof Error ? err.message : 'Sync after notification failed';
        });
      }
    };

    const onClose = (event?: WebSocketCloseEventLike): void => {
      handleDisconnect({
        closeCode: event?.code,
        reason: event?.reason,
        forceCloseSocket: false,
      });
    };

    const onError = (): void => {
      handleDisconnect({
        reason: 'WebSocket connection error',
        forceCloseSocket: true,
      });
    };

    ws.addEventListener('open', onOpen);
    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    ws.addEventListener('error', onError);

    this.activeSocketCleanup = () => {
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('close', onClose);
      ws.removeEventListener('error', onError);
    };
  }

  async syncNow(): Promise<RelaySyncResult> {
    if (this.syncInFlight) {
      this.syncQueuedAgain = true;
      return this.syncInFlight;
    }

    const run = (async (): Promise<RelaySyncResult> => {
      let totalPulled = 0;
      let totalPushed = 0;
      let latestSeq = this.db.getLastPulledSeq();
      let lastSyncAt = new Date(this.now()).toISOString();

      do {
        this.syncQueuedAgain = false;
        const pass = await this.performSingleSyncPass();
        totalPulled += pass.pulledCount;
        totalPushed += pass.pushedCount;
        latestSeq = Math.max(latestSeq, pass.latestSeq);
        lastSyncAt = pass.lastSyncAt;
      } while (this.syncQueuedAgain);

      return {
        pulledCount: totalPulled,
        pushedCount: totalPushed,
        latestSeq,
        lastSyncAt,
      };
    })();

    this.syncInFlight = run;
    try {
      return await run;
    } finally {
      this.syncInFlight = null;
    }
  }

  private async performSingleSyncPass(): Promise<RelaySyncResult> {
    const { relayUrl, deviceToken } = this.requireAuthConfig();

    let pulledCount = 0;
    let latestSeq = this.db.getLastPulledSeq();
    const newlyInserted: StoredSyncEvent[] = [];

    // 1. Pull all pages until hasMore === false
    let after = this.db.getLastPulledSeq();
    for (let page = 0; page < 1_000; page += 1) {
      const pullUrl = `${relayUrl}/sync/pull?after=${after}&limit=${this.pullLimit}`;
      const res = await this.fetchWithTimeout(pullUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${deviceToken}`,
        },
      });

      if (!res.ok) {
        const err = await parseErrorResponse(res);
        this.lastError = err.message;
        if (NON_RETRYABLE_AUTH_HTTP_STATUSES.has(err.status)) {
          this.enterAuthError(err.message);
        }
        throw err;
      }

      const data = SyncPullResponseSchema.parse(await res.json());
      const applied = this.db.applyPulledEvents(data.events);
      pulledCount += applied.insertedCount;
      newlyInserted.push(...applied.insertedEvents);
      latestSeq = Math.max(latestSeq, data.latestSeq, applied.maxSeq);

      if (!data.hasMore) {
        break;
      }
      if (data.events.length === 0 || applied.maxSeq <= after) {
        break;
      }
      after = applied.maxSeq;
    }

    // 2. Push locally queued outbound events in batches
    let pushedCount = 0;
    for (let batch = 0; batch < 100; batch += 1) {
      const unpushed = this.db.getUnpushedEvents(SYNC_PUSH_MAX_EVENTS);
      if (unpushed.length === 0) {
        break;
      }

      const eventsPayload: SyncEventInput[] = unpushed.map((ev) => ({
        eventId: ev.eventId,
        entityType: ev.entityType,
        entityKey: ev.entityKey,
        payload: ev.payload,
        clientUpdatedAt: ev.clientUpdatedAt,
        ...(ev.deleted ? { deleted: true } : {}),
      }));

      const res = await this.fetchWithTimeout(`${relayUrl}/sync/push`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ events: eventsPayload }),
      });

      if (!res.ok) {
        const err = await parseErrorResponse(res);
        this.lastError = err.message;
        if (NON_RETRYABLE_AUTH_HTTP_STATUSES.has(err.status)) {
          this.enterAuthError(err.message);
        }
        throw err;
      }

      const data = SyncPushResponseSchema.parse(await res.json());
      const marked = this.db.markEventsPushed(data.events);
      pushedCount += marked;
      latestSeq = Math.max(latestSeq, data.latestSeq);

      if (marked === 0) {
        break;
      }
    }

    const lastSyncAt = new Date(this.now()).toISOString();
    this.db.setLastSyncAt(lastSyncAt);
    this.lastError = null;

    if (newlyInserted.length > 0 && this.onNewEvents) {
      this.onNewEvents(newlyInserted);
    }

    return {
      pulledCount,
      pushedCount,
      latestSeq,
      lastSyncAt,
    };
  }

  async bootstrapHub(options?: {
    hubId?: string;
    deviceId?: string;
    label?: string;
  }): Promise<{ hubId: string; deviceId: string }> {
    const relayUrl = this.getRelayUrl();
    if (!relayUrl) {
      throw new RelayHttpError(
        503,
        'relay_unconfigured',
        'Relay URL is not configured',
      );
    }
    const bootstrapSecret = this.credentials.getBootstrapSecret();
    if (!bootstrapSecret) {
      throw new RelayHttpError(
        503,
        'bootstrap_secret_missing',
        'Bootstrap secret is not configured',
      );
    }

    const res = await this.fetchWithTimeout(`${relayUrl}/hub/bootstrap`, {
      method: 'POST',
      headers: {
        'X-Bootstrap-Secret': bootstrapSecret,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(options ?? {}),
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const data = HubBootstrapResponseSchema.parse(await res.json());
    this.credentials.setDeviceToken(data.deviceToken);
    this.db.setHubDeviceId(data.deviceId);

    // Clear auth error suppression after successful re-bootstrap
    this.authError = null;
    this.lastError = null;
    this.reconnectSuppressed = false;
    this.reconnectAttempt = 0;
    this.connectionState = 'disconnected';

    return {
      hubId: data.hubId,
      deviceId: data.deviceId,
    };
  }

  async createPairingCode(
    input?: Partial<PairCreateRequest>,
  ): Promise<{ code: string; expiresAt: string; relayUrl: string }> {
    const { relayUrl, deviceToken } = this.requireAuthConfig();
    const validated = PairCreateRequestSchema.parse(input ?? {});

    const res = await this.fetchWithTimeout(`${relayUrl}/pair/create`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(validated),
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const data = PairCreateResponseSchema.parse(await res.json());
    return {
      code: data.code,
      expiresAt: data.expiresAt,
      relayUrl,
    };
  }

  async listDevices(): Promise<DeviceListResponse> {
    const { relayUrl, deviceToken } = this.requireAuthConfig();
    const res = await this.fetchWithTimeout(`${relayUrl}/devices`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
      },
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    return DeviceListResponseSchema.parse(await res.json());
  }

  async revokeDevice(deviceId: string): Promise<DeviceRevokeResponse> {
    const { relayUrl, deviceToken } = this.requireAuthConfig();
    const res = await this.fetchWithTimeout(`${relayUrl}/devices/revoke`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deviceId }),
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    return DeviceRevokeResponseSchema.parse(await res.json());
  }
}

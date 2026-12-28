import {
  DeviceRevokeRequestSchema,
  HubBootstrapRequestSchema,
  PairClaimRequestSchema,
  PairCreateRequestSchema,
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PULL_MAX_LIMIT,
  SyncPushRequestSchema,
  WS_TICKET_TTL_SECONDS,
  WsClientMessageSchema,
  canRoleWriteEntity,
  type DeviceRole,
  type DeviceSummary,
  type StoredSyncEvent,
  type SyncPushAckEvent,
  type WsServerMessage,
} from '@liftlog/sync-protocol';
import { isOriginAllowed } from './cors';
import {
  generateOpaqueToken,
  generatePairingCode,
  sha256Hex,
  timingSafeEqualString,
} from './crypto';
import {
  resolveHubId,
  type HubRuntimeOptions,
  type RelayEnv,
  type WebSocketUpgradeResult,
} from './env';

export const MAX_SYNC_PUSH_BODY_BYTES = 1024 * 1024; // 1 MiB
export const MAX_SMALL_JSON_BODY_BYTES = 16 * 1024; // 16 KiB
export const PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES = 10;
export const PAIR_CLAIM_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
export const WS_CLOSE_CODE_REVOKED = 4001;
export const WS_CLOSE_CODE_TOKEN_ROTATED = 4002;

interface DeviceRow {
  device_id: string;
  role: DeviceRole;
  label: string;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

interface PairingCodeRow {
  code_hash: string;
  created_by: string;
  label: string | null;
  expires_at: string;
  claimed_at: string | null;
  claimed_by: string | null;
}

interface WsTicketRow {
  ticket_hash: string;
  device_id: string;
  expires_at: string;
  used_at: string | null;
}

interface SyncEventRow {
  server_seq: number;
  event_id: string;
  device_id: string;
  entity_type: StoredSyncEvent['entityType'];
  entity_key: string;
  payload_json: string | null;
  deleted: number;
  client_updated_at: string;
  received_at: string;
}

interface WsAttachment {
  deviceId: string;
  role: DeviceRole;
}

type JsonBodyReadResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code: string; error: string };

const textDecoder = new TextDecoder();

function jsonResponse(
  body: unknown,
  status: number = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function errorResponse(
  status: number,
  code: string,
  error: string,
  details?: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return jsonResponse(
    details === undefined ? { error, code } : { error, code, details },
    status,
    extraHeaders,
  );
}

function defaultCreateWebSocketUpgrade(): WebSocketUpgradeResult {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  const response = new Response(null, {
    status: 101,
    webSocket: client,
  });
  return { server, response };
}

async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number,
  allowEmpty: boolean = false,
): Promise<JsonBodyReadResult> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'payload_too_large',
        error: `Request body exceeds ${maxBytes} bytes`,
      };
    }
  }

  let bytes: Uint8Array;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            return {
              ok: false,
              status: 413,
              code: 'payload_too_large',
              error: `Request body exceeds ${maxBytes} bytes`,
            };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'payload_too_large',
        error: `Request body exceeds ${maxBytes} bytes`,
      };
    }
    bytes = new Uint8Array(buffer);
  }

  const text = textDecoder.decode(bytes).trim();
  if (text.length === 0) {
    if (allowEmpty) {
      return { ok: true, data: {} };
    }
    return {
      ok: false,
      status: 400,
      code: 'invalid_json',
      error: 'Request body must be valid JSON',
    };
  }

  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'invalid_json',
      error: 'Request body must be valid JSON',
    };
  }
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !match[1]) return null;
  return match[1];
}

function parseNonNegativeInt(raw: string | null, defaultValue: number): number | null {
  if (raw === null || raw === '') return defaultValue;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function readWsAttachment(ws: WebSocket): WsAttachment | null {
  try {
    const raw = ws.deserializeAttachment() as Partial<WsAttachment> | null;
    if (
      raw &&
      typeof raw.deviceId === 'string' &&
      raw.deviceId.length > 0 &&
      (raw.role === 'hub' || raw.role === 'client')
    ) {
      return { deviceId: raw.deviceId, role: raw.role };
    }
    return null;
  } catch {
    return null;
  }
}

export class LiftlogHubDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: RelayEnv;
  private readonly now: () => number;
  private readonly createWebSocketUpgrade: () => WebSocketUpgradeResult;
  private schemaReady = false;

  constructor(
    ctx: DurableObjectState,
    env: RelayEnv,
    options?: HubRuntimeOptions,
  ) {
    this.ctx = ctx;
    this.env = env;
    this.now = options?.now ?? (() => Date.now());
    this.createWebSocketUpgrade =
      options?.createWebSocketUpgrade ?? defaultCreateWebSocketUpgrade;

    this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
    });
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  private get hubId(): string {
    return resolveHubId(this.env);
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;

    const statements = [
      `CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS pairing_codes (
        code_hash TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        label TEXT,
        expires_at TEXT NOT NULL,
        claimed_at TEXT,
        claimed_by TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS ws_tickets (
        ticket_hash TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS sync_events (
        server_seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        device_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        payload_json TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        client_updated_at TEXT NOT NULL,
        received_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS pair_claim_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_key TEXT NOT NULL,
        attempted_at_ms INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_events_entity
        ON sync_events (entity_type, entity_key, server_seq)`,
      `CREATE INDEX IF NOT EXISTS idx_pairing_expires
        ON pairing_codes (expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_pair_claim_attempts_time
        ON pair_claim_attempts (attempted_at_ms)`,
    ];

    for (const statement of statements) {
      this.sql.exec(statement);
    }

    this.schemaReady = true;
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path === '/hub/bootstrap') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handleHubBootstrap(request);
    }

    if (path === '/pair/create') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handlePairCreate(request);
    }

    if (path === '/pair/claim') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handlePairClaim(request);
    }

    if (path === '/devices') {
      if (method !== 'GET') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'GET',
        });
      }
      return this.handleListDevices(request);
    }

    if (path === '/devices/revoke') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handleRevokeDevice(request);
    }

    if (path === '/sync/push') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handleSyncPush(request);
    }

    if (path === '/sync/pull') {
      if (method !== 'GET') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'GET',
        });
      }
      return this.handleSyncPull(request, url);
    }

    if (path === '/ws/ticket') {
      if (method !== 'POST') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'POST',
        });
      }
      return this.handleCreateWsTicket(request);
    }

    if (path === '/ws') {
      if (method !== 'GET') {
        return errorResponse(405, 'method_not_allowed', 'Method not allowed', undefined, {
          Allow: 'GET',
        });
      }
      return this.handleWsUpgrade(request, url);
    }

    return errorResponse(404, 'not_found', 'Endpoint not found');
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const rawText =
      typeof message === 'string'
        ? message
        : textDecoder.decode(new Uint8Array(message));

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return;
    }

    const parsed = WsClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return;
    }

    if (parsed.data.type === 'ping') {
      const reply: WsServerMessage = { type: 'pong', ts: parsed.data.ts };
      try {
        ws.send(JSON.stringify(reply));
      } catch {
        // Ignore broken sockets during hibernation wake
      }
    }
  }

  webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): void {
    const canSendCode = code === 1000 || (code >= 3000 && code <= 4999);
    try {
      if (canSendCode) {
        ws.close(code, reason);
      } else {
        ws.close(1000);
      }
    } catch {
      // Socket already closed
    }
  }

  webSocketError(ws: WebSocket, _error: unknown): void {
    try {
      ws.close(1011, 'websocket_error');
    } catch {
      // Socket already closed
    }
  }

  private async authenticateDevice(
    request: Request,
    requiredRole?: DeviceRole,
  ): Promise<
    | { ok: true; device: DeviceRow; tokenHash: string }
    | { ok: false; response: Response }
  > {
    const token = extractBearerToken(request);
    if (!token) {
      return {
        ok: false,
        response: errorResponse(
          401,
          'unauthorized',
          'Missing or invalid Bearer token',
        ),
      };
    }

    const tokenHash = await sha256Hex(token);
    const rows = this.sql
      .exec(
        `SELECT device_id, role, label, created_at, last_seen_at, revoked_at
         FROM devices
         WHERE token_hash = ?`,
        tokenHash,
      )
      .toArray() as unknown as DeviceRow[];

    const device = rows[0];
    if (!device || device.revoked_at !== null) {
      return {
        ok: false,
        response: errorResponse(
          401,
          'unauthorized',
          'Device token is invalid or revoked',
        ),
      };
    }

    const nowIso = this.nowIso();
    this.sql.exec(
      `UPDATE devices SET last_seen_at = ? WHERE device_id = ?`,
      nowIso,
      device.device_id,
    );

    if (requiredRole && device.role !== requiredRole) {
      return {
        ok: false,
        response: errorResponse(
          403,
          'forbidden_role',
          `Endpoint requires ${requiredRole} role`,
        ),
      };
    }

    return {
      ok: true,
      device: {
        ...device,
        last_seen_at: nowIso,
      },
      tokenHash,
    };
  }

  private getLatestSeq(): number {
    const rows = this.sql
      .exec(`SELECT COALESCE(MAX(server_seq), 0) AS latest_seq FROM sync_events`)
      .toArray() as Array<{ latest_seq: number }>;
    return Number(rows[0]?.latest_seq ?? 0);
  }

  private closeDeviceSockets(
    deviceId: string,
    code: number,
    reason: string,
  ): number {
    let closed = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = readWsAttachment(ws);
      if (attachment?.deviceId !== deviceId) continue;
      try {
        ws.close(code, reason);
        closed += 1;
      } catch {
        // Socket already closed
      }
    }
    return closed;
  }

  private broadcastSyncAvailable(
    latestSeq: number,
    originDeviceId: string,
  ): void {
    const payload: WsServerMessage = {
      type: 'sync_available',
      latestSeq,
      originDeviceId,
    };
    const serialized = JSON.stringify(payload);

    for (const ws of this.ctx.getWebSockets()) {
      const attachment = readWsAttachment(ws);
      if (!attachment || attachment.deviceId === originDeviceId) {
        continue;
      }
      try {
        ws.send(serialized);
      } catch {
        // Dead socket will be cleaned up by runtime
      }
    }
  }

  private async handleHubBootstrap(request: Request): Promise<Response> {
    const configuredSecret = this.env.RELAY_BOOTSTRAP_SECRET?.trim();
    if (!configuredSecret) {
      return errorResponse(
        503,
        'bootstrap_not_configured',
        'Bootstrap secret is not configured',
      );
    }

    const providedSecret = request.headers.get('X-Bootstrap-Secret');
    if (
      !providedSecret ||
      !(await timingSafeEqualString(providedSecret, configuredSecret))
    ) {
      return errorResponse(
        401,
        'invalid_bootstrap_secret',
        'Invalid bootstrap secret',
      );
    }

    const bodyResult = await readJsonBodyWithLimit(
      request,
      MAX_SMALL_JSON_BODY_BYTES,
      true,
    );
    if (!bodyResult.ok) {
      return errorResponse(bodyResult.status, bodyResult.code, bodyResult.error);
    }

    const parsed = HubBootstrapRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return errorResponse(
        400,
        'validation_error',
        'Invalid hub bootstrap request',
        parsed.error.flatten(),
      );
    }

    if (parsed.data.hubId && parsed.data.hubId !== this.hubId) {
      return errorResponse(
        400,
        'hub_id_mismatch',
        'Requested hubId does not match configured relay hub',
      );
    }

    const deviceId = parsed.data.deviceId ?? 'hub-primary';
    const label = parsed.data.label ?? 'Desktop Hub';
    const deviceToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(deviceToken);
    const nowIso = this.nowIso();

    const bootstrapResult = this.ctx.storage.transactionSync<
      { kind: 'role_conflict' } | { kind: 'ok'; rotatedExistingHub: boolean }
    >(() => {
      const existingRows = this.sql
        .exec(
          `SELECT device_id, role FROM devices WHERE device_id = ?`,
          deviceId,
        )
        .toArray() as Array<{ device_id: string; role: DeviceRole }>;

      const existing = existingRows[0];
      if (existing && existing.role !== 'hub') {
        return { kind: 'role_conflict' };
      }

      if (existing) {
        this.sql.exec(
          `UPDATE devices
           SET label = ?, token_hash = ?, last_seen_at = ?, revoked_at = NULL
           WHERE device_id = ?`,
          label,
          tokenHash,
          nowIso,
          deviceId,
        );
        this.sql.exec(
          `UPDATE ws_tickets SET used_at = ? WHERE device_id = ? AND used_at IS NULL`,
          nowIso,
          deviceId,
        );
        return { kind: 'ok', rotatedExistingHub: true };
      }

      this.sql.exec(
        `INSERT INTO devices (device_id, role, label, token_hash, created_at, last_seen_at, revoked_at)
         VALUES (?, 'hub', ?, ?, ?, ?, NULL)`,
        deviceId,
        label,
        tokenHash,
        nowIso,
        nowIso,
      );
      return { kind: 'ok', rotatedExistingHub: false };
    });

    if (bootstrapResult.kind === 'role_conflict') {
      return errorResponse(
        409,
        'device_role_conflict',
        'Device ID already belongs to a non-hub device',
      );
    }

    if (bootstrapResult.rotatedExistingHub) {
      this.closeDeviceSockets(
        deviceId,
        WS_CLOSE_CODE_TOKEN_ROTATED,
        'token_rotated',
      );
    }

    return jsonResponse(
      {
        hubId: this.hubId,
        deviceId,
        deviceToken,
      },
      200,
    );
  }

  private async handlePairCreate(request: Request): Promise<Response> {
    const auth = await this.authenticateDevice(request, 'hub');
    if (!auth.ok) return auth.response;

    const bodyResult = await readJsonBodyWithLimit(
      request,
      MAX_SMALL_JSON_BODY_BYTES,
      true,
    );
    if (!bodyResult.ok) {
      return errorResponse(bodyResult.status, bodyResult.code, bodyResult.error);
    }

    const parsed = PairCreateRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return errorResponse(
        400,
        'validation_error',
        'Invalid pair create request',
        parsed.error.flatten(),
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(
      nowMs + parsed.data.ttlSeconds * 1000,
    ).toISOString();

    this.sql.exec(
      `DELETE FROM pairing_codes WHERE expires_at <= ? AND claimed_at IS NULL`,
      nowIso,
    );

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generatePairingCode();
      const codeHash = await sha256Hex(code);

      const existing = this.sql
        .exec(`SELECT code_hash FROM pairing_codes WHERE code_hash = ?`, codeHash)
        .toArray();
      if (existing.length > 0) {
        continue;
      }

      this.sql.exec(
        `INSERT INTO pairing_codes (code_hash, created_by, label, expires_at, claimed_at, claimed_by)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
        codeHash,
        auth.device.device_id,
        parsed.data.label ?? null,
        expiresAt,
      );

      return jsonResponse({ code, expiresAt }, 201);
    }

    return errorResponse(
      500,
      'code_generation_failed',
      'Unable to allocate a unique pairing code',
    );
  }

  private checkPairClaimRateLimit(
    nowMs: number,
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const cutoffMs = nowMs - PAIR_CLAIM_RATE_LIMIT_WINDOW_MS;
    this.sql.exec(
      `DELETE FROM pair_claim_attempts WHERE attempted_at_ms <= ?`,
      cutoffMs,
    );

    const rateRows = this.sql
      .exec(
        `SELECT COUNT(*) AS failure_count, MIN(attempted_at_ms) AS oldest_ms
         FROM pair_claim_attempts`,
      )
      .toArray() as Array<{ failure_count: number; oldest_ms: number | null }>;

    const failureCount = Number(rateRows[0]?.failure_count ?? 0);
    if (failureCount >= PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES) {
      const oldestMs = Number(rateRows[0]?.oldest_ms ?? nowMs);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestMs + PAIR_CLAIM_RATE_LIMIT_WINDOW_MS - nowMs) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }

    return { allowed: true };
  }

  private recordPairClaimFailure(clientKey: string, nowMs: number): void {
    this.sql.exec(
      `INSERT INTO pair_claim_attempts (client_key, attempted_at_ms) VALUES (?, ?)`,
      clientKey,
      nowMs,
    );
  }

  private async handlePairClaim(request: Request): Promise<Response> {
    const clientKey =
      request.headers.get('CF-Connecting-IP')?.trim() || 'global';

    const earlyRateCheck = this.checkPairClaimRateLimit(this.now());
    if (!earlyRateCheck.allowed) {
      return errorResponse(
        429,
        'rate_limited',
        'Too many failed pairing attempts',
        undefined,
        { 'Retry-After': String(earlyRateCheck.retryAfterSeconds) },
      );
    }

    const bodyResult = await readJsonBodyWithLimit(
      request,
      MAX_SMALL_JSON_BODY_BYTES,
      false,
    );
    if (!bodyResult.ok) {
      return errorResponse(bodyResult.status, bodyResult.code, bodyResult.error);
    }

    const parsed = PairClaimRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      const codeIssue = parsed.error.issues.some((issue) => issue.path[0] === 'code');
      if (codeIssue) {
        const invalidCodeRate = this.ctx.storage.transactionSync<
          { allowed: true } | { allowed: false; retryAfterSeconds: number }
        >(() => {
          const txNowMs = this.now();
          const check = this.checkPairClaimRateLimit(txNowMs);
          if (!check.allowed) {
            return check;
          }
          this.recordPairClaimFailure(clientKey, txNowMs);
          return { allowed: true };
        });

        if (!invalidCodeRate.allowed) {
          return errorResponse(
            429,
            'rate_limited',
            'Too many failed pairing attempts',
            undefined,
            { 'Retry-After': String(invalidCodeRate.retryAfterSeconds) },
          );
        }
      }
      return errorResponse(
        400,
        'validation_error',
        'Invalid pair claim request',
        parsed.error.flatten(),
      );
    }

    const { code, deviceId, label } = parsed.data;
    const codeHash = await sha256Hex(code);
    const deviceToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(deviceToken);

    type ClaimOutcome =
      | { kind: 'ok'; latestSeq: number; replacedExistingClient: boolean }
      | { kind: 'rate_limited'; retryAfterSeconds: number }
      | { kind: 'invalid' }
      | { kind: 'used' }
      | { kind: 'expired' }
      | { kind: 'hub_conflict' };

    const outcome = this.ctx.storage.transactionSync<ClaimOutcome>(() => {
      const txNowMs = this.now();
      const txNowIso = new Date(txNowMs).toISOString();

      const txRateCheck = this.checkPairClaimRateLimit(txNowMs);
      if (!txRateCheck.allowed) {
        return {
          kind: 'rate_limited',
          retryAfterSeconds: txRateCheck.retryAfterSeconds,
        };
      }

      const codeRows = this.sql
        .exec(
          `SELECT code_hash, created_by, label, expires_at, claimed_at, claimed_by
           FROM pairing_codes
           WHERE code_hash = ?`,
          codeHash,
        )
        .toArray() as unknown as PairingCodeRow[];

      const codeRow = codeRows[0];
      if (!codeRow) {
        this.recordPairClaimFailure(clientKey, txNowMs);
        return { kind: 'invalid' };
      }

      if (codeRow.claimed_at !== null) {
        this.recordPairClaimFailure(clientKey, txNowMs);
        return { kind: 'used' };
      }

      const expiresMs = Date.parse(codeRow.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs <= txNowMs) {
        this.recordPairClaimFailure(clientKey, txNowMs);
        return { kind: 'expired' };
      }

      const existingDevices = this.sql
        .exec(
          `SELECT device_id, role FROM devices WHERE device_id = ?`,
          deviceId,
        )
        .toArray() as Array<{ device_id: string; role: DeviceRole }>;

      const existingDevice = existingDevices[0];
      if (existingDevice && existingDevice.role === 'hub') {
        return { kind: 'hub_conflict' };
      }

      const claimedRows = this.sql
        .exec(
          `UPDATE pairing_codes
           SET claimed_at = ?, claimed_by = ?
           WHERE code_hash = ? AND claimed_at IS NULL
           RETURNING code_hash`,
          txNowIso,
          deviceId,
          codeHash,
        )
        .toArray();

      if (claimedRows.length !== 1) {
        this.recordPairClaimFailure(clientKey, txNowMs);
        return { kind: 'used' };
      }

      if (existingDevice) {
        this.sql.exec(
          `UPDATE devices
           SET label = ?, token_hash = ?, last_seen_at = ?, revoked_at = NULL
           WHERE device_id = ?`,
          label,
          tokenHash,
          txNowIso,
          deviceId,
        );
        this.sql.exec(
          `UPDATE ws_tickets SET used_at = ? WHERE device_id = ? AND used_at IS NULL`,
          txNowIso,
          deviceId,
        );
      } else {
        this.sql.exec(
          `INSERT INTO devices (device_id, role, label, token_hash, created_at, last_seen_at, revoked_at)
           VALUES (?, 'client', ?, ?, ?, ?, NULL)`,
          deviceId,
          label,
          tokenHash,
          txNowIso,
          txNowIso,
        );
      }

      return {
        kind: 'ok',
        latestSeq: this.getLatestSeq(),
        replacedExistingClient: Boolean(existingDevice),
      };
    });

    if (outcome.kind === 'rate_limited') {
      return errorResponse(
        429,
        'rate_limited',
        'Too many failed pairing attempts',
        undefined,
        { 'Retry-After': String(outcome.retryAfterSeconds) },
      );
    }

    if (outcome.kind === 'invalid') {
      return errorResponse(401, 'invalid_pairing_code', 'Invalid pairing code');
    }
    if (outcome.kind === 'used') {
      return errorResponse(
        409,
        'pairing_code_used',
        'Pairing code has already been claimed',
      );
    }
    if (outcome.kind === 'expired') {
      return errorResponse(
        401,
        'pairing_code_expired',
        'Pairing code has expired',
      );
    }
    if (outcome.kind === 'hub_conflict') {
      return errorResponse(
        409,
        'device_role_conflict',
        'Device ID belongs to a hub device',
      );
    }

    if (outcome.replacedExistingClient) {
      this.closeDeviceSockets(
        deviceId,
        WS_CLOSE_CODE_TOKEN_ROTATED,
        'token_rotated',
      );
    }

    return jsonResponse(
      {
        deviceId,
        role: 'client',
        deviceToken,
        latestSeq: outcome.latestSeq,
      },
      200,
    );
  }

  private async handleListDevices(request: Request): Promise<Response> {
    const auth = await this.authenticateDevice(request, 'hub');
    if (!auth.ok) return auth.response;

    const rows = this.sql
      .exec(
        `SELECT device_id, role, label, created_at, last_seen_at, revoked_at
         FROM devices
         ORDER BY created_at ASC, device_id ASC`,
      )
      .toArray() as unknown as DeviceRow[];

    const devices: DeviceSummary[] = rows.map((row) => ({
      deviceId: row.device_id,
      role: row.role,
      label: row.label,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    }));

    return jsonResponse({ devices }, 200);
  }

  private async handleRevokeDevice(request: Request): Promise<Response> {
    const auth = await this.authenticateDevice(request, 'hub');
    if (!auth.ok) return auth.response;

    const bodyResult = await readJsonBodyWithLimit(
      request,
      MAX_SMALL_JSON_BODY_BYTES,
      false,
    );
    if (!bodyResult.ok) {
      return errorResponse(bodyResult.status, bodyResult.code, bodyResult.error);
    }

    const parsed = DeviceRevokeRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return errorResponse(
        400,
        'validation_error',
        'Invalid device revoke request',
        parsed.error.flatten(),
      );
    }

    const targetDeviceId = parsed.data.deviceId;
    if (targetDeviceId === auth.device.device_id) {
      return errorResponse(
        400,
        'cannot_revoke_self',
        'Cannot revoke the active hub device',
      );
    }

    const nowIso = this.nowIso();
    const revokedAt = this.ctx.storage.transactionSync<string | null>(() => {
      const rows = this.sql
        .exec(
          `SELECT device_id, revoked_at FROM devices WHERE device_id = ?`,
          targetDeviceId,
        )
        .toArray() as Array<{ device_id: string; revoked_at: string | null }>;

      const target = rows[0];
      if (!target) {
        return null;
      }

      const effectiveRevokedAt = target.revoked_at ?? nowIso;
      if (target.revoked_at === null) {
        this.sql.exec(
          `UPDATE devices SET revoked_at = ? WHERE device_id = ?`,
          effectiveRevokedAt,
          targetDeviceId,
        );
      }

      this.sql.exec(
        `UPDATE ws_tickets SET used_at = ? WHERE device_id = ? AND used_at IS NULL`,
        nowIso,
        targetDeviceId,
      );
      return effectiveRevokedAt;
    });

    if (revokedAt === null) {
      return errorResponse(404, 'device_not_found', 'Device not found');
    }

    const closedSockets = this.closeDeviceSockets(
      targetDeviceId,
      WS_CLOSE_CODE_REVOKED,
      'revoked',
    );

    return jsonResponse(
      {
        deviceId: targetDeviceId,
        revokedAt,
        closedSockets,
      },
      200,
    );
  }

  private async handleSyncPush(request: Request): Promise<Response> {
    const auth = await this.authenticateDevice(request);
    if (!auth.ok) return auth.response;

    const bodyResult = await readJsonBodyWithLimit(
      request,
      MAX_SYNC_PUSH_BODY_BYTES,
      false,
    );
    if (!bodyResult.ok) {
      return errorResponse(bodyResult.status, bodyResult.code, bodyResult.error);
    }

    const parsed = SyncPushRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return errorResponse(
        400,
        'validation_error',
        'Invalid sync push payload',
        parsed.error.flatten(),
      );
    }

    for (const event of parsed.data.events) {
      if (!canRoleWriteEntity(auth.device.role, event.entityType)) {
        return errorResponse(
          403,
          'forbidden_entity_type',
          `Role "${auth.device.role}" cannot write entity type "${event.entityType}"`,
          { entityType: event.entityType, role: auth.device.role },
        );
      }
    }

    type PushOutcome =
      | { kind: 'revoked' }
      | {
          kind: 'ok';
          acceptedCount: number;
          duplicateCount: number;
          latestSeq: number;
          acks: SyncPushAckEvent[];
        };

    const pushOutcome = this.ctx.storage.transactionSync<PushOutcome>(() => {
      const deviceRows = this.sql
        .exec(
          `SELECT revoked_at, token_hash FROM devices WHERE device_id = ?`,
          auth.device.device_id,
        )
        .toArray() as Array<{ revoked_at: string | null; token_hash: string }>;

      const currentDevice = deviceRows[0];
      if (
        !currentDevice ||
        currentDevice.revoked_at !== null ||
        currentDevice.token_hash !== auth.tokenHash
      ) {
        return { kind: 'revoked' };
      }

      const nowIso = this.nowIso();
      const acks: SyncPushAckEvent[] = [];
      let acceptedCount = 0;
      let duplicateCount = 0;

      for (const event of parsed.data.events) {
        const existingRows = this.sql
          .exec(
            `SELECT server_seq FROM sync_events WHERE event_id = ?`,
            event.eventId,
          )
          .toArray() as Array<{ server_seq: number }>;

        const existing = existingRows[0];
        if (existing) {
          duplicateCount += 1;
          acks.push({
            eventId: event.eventId,
            serverSeq: Number(existing.server_seq),
            duplicate: true,
          });
          continue;
        }

        const payloadJson =
          event.payload === null ? null : JSON.stringify(event.payload);
        const deletedFlag = event.deleted ? 1 : 0;

        const insertedRows = this.sql
          .exec(
            `INSERT INTO sync_events (
               event_id,
               device_id,
               entity_type,
               entity_key,
               payload_json,
               deleted,
               client_updated_at,
               received_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             RETURNING server_seq`,
            event.eventId,
            auth.device.device_id,
            event.entityType,
            event.entityKey,
            payloadJson,
            deletedFlag,
            event.clientUpdatedAt,
            nowIso,
          )
          .toArray() as Array<{ server_seq: number }>;

        const serverSeq = Number(insertedRows[0]!.server_seq);
        acceptedCount += 1;
        acks.push({
          eventId: event.eventId,
          serverSeq,
          duplicate: false,
        });
      }

      return {
        kind: 'ok',
        acceptedCount,
        duplicateCount,
        latestSeq: this.getLatestSeq(),
        acks,
      };
    });

    if (pushOutcome.kind === 'revoked') {
      return errorResponse(
        401,
        'unauthorized',
        'Device token is invalid or revoked',
      );
    }

    if (pushOutcome.acceptedCount > 0) {
      this.broadcastSyncAvailable(pushOutcome.latestSeq, auth.device.device_id);
    }

    return jsonResponse(
      {
        acceptedCount: pushOutcome.acceptedCount,
        duplicateCount: pushOutcome.duplicateCount,
        latestSeq: pushOutcome.latestSeq,
        events: pushOutcome.acks,
      },
      200,
    );
  }

  private async handleSyncPull(request: Request, url: URL): Promise<Response> {
    const auth = await this.authenticateDevice(request);
    if (!auth.ok) return auth.response;

    const after = parseNonNegativeInt(url.searchParams.get('after'), 0);
    if (after === null) {
      return errorResponse(
        400,
        'invalid_query',
        'Query parameter "after" must be a non-negative integer',
      );
    }

    const rawLimit = parseNonNegativeInt(
      url.searchParams.get('limit'),
      SYNC_PULL_DEFAULT_LIMIT,
    );
    if (rawLimit === null || rawLimit < 1) {
      return errorResponse(
        400,
        'invalid_query',
        'Query parameter "limit" must be an integer >= 1',
      );
    }

    const limit = Math.min(rawLimit, SYNC_PULL_MAX_LIMIT);

    const rows = this.sql
      .exec(
        `SELECT server_seq, event_id, device_id, entity_type, entity_key, payload_json, deleted, client_updated_at, received_at
         FROM sync_events
         WHERE server_seq > ?
         ORDER BY server_seq ASC
         LIMIT ?`,
        after,
        limit + 1,
      )
      .toArray() as unknown as SyncEventRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const latestSeq = this.getLatestSeq();

    const events: StoredSyncEvent[] = pageRows.map((row) => ({
      serverSeq: Number(row.server_seq),
      eventId: row.event_id,
      deviceId: row.device_id,
      entityType: row.entity_type,
      entityKey: row.entity_key,
      payload:
        row.payload_json === null
          ? null
          : (JSON.parse(row.payload_json) as Record<string, unknown>),
      deleted: Boolean(row.deleted),
      clientUpdatedAt: row.client_updated_at,
      receivedAt: row.received_at,
    }));

    return jsonResponse({ events, latestSeq, hasMore }, 200);
  }

  private async handleCreateWsTicket(request: Request): Promise<Response> {
    const auth = await this.authenticateDevice(request);
    if (!auth.ok) return auth.response;

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(
      nowMs + WS_TICKET_TTL_SECONDS * 1000,
    ).toISOString();

    const ticket = generateOpaqueToken(32);
    const ticketHash = await sha256Hex(ticket);

    this.sql.exec(
      `DELETE FROM ws_tickets WHERE expires_at <= ? OR used_at IS NOT NULL`,
      nowIso,
    );
    this.sql.exec(
      `INSERT INTO ws_tickets (ticket_hash, device_id, expires_at, used_at)
       VALUES (?, ?, ?, NULL)`,
      ticketHash,
      auth.device.device_id,
      expiresAt,
    );

    return jsonResponse({ ticket, expiresAt }, 200);
  }

  private async handleWsUpgrade(request: Request, url: URL): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return errorResponse(
        426,
        'upgrade_required',
        'Expected WebSocket upgrade request',
      );
    }

    const origin = request.headers.get('Origin');
    if (origin && !isOriginAllowed(origin, this.env.ALLOWED_ORIGINS)) {
      return errorResponse(
        403,
        'cors_origin_denied',
        'WebSocket origin is not allowed',
      );
    }

    const ticket = url.searchParams.get('ticket')?.trim();
    if (!ticket) {
      return errorResponse(401, 'missing_ws_ticket', 'Missing WebSocket ticket');
    }

    const ticketHash = await sha256Hex(ticket);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    type TicketOutcome =
      | { ok: true; deviceId: string; role: DeviceRole }
      | { ok: false; code: string; error: string };

    const outcome = this.ctx.storage.transactionSync<TicketOutcome>(() => {
      const ticketRows = this.sql
        .exec(
          `SELECT ticket_hash, device_id, expires_at, used_at
           FROM ws_tickets
           WHERE ticket_hash = ?`,
          ticketHash,
        )
        .toArray() as unknown as WsTicketRow[];

      const ticketRow = ticketRows[0];
      if (!ticketRow) {
        return {
          ok: false,
          code: 'invalid_ws_ticket',
          error: 'Invalid WebSocket ticket',
        };
      }

      if (ticketRow.used_at !== null) {
        return {
          ok: false,
          code: 'ws_ticket_used',
          error: 'WebSocket ticket has already been used',
        };
      }

      const expiresMs = Date.parse(ticketRow.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
        return {
          ok: false,
          code: 'ws_ticket_expired',
          error: 'WebSocket ticket has expired',
        };
      }

      const deviceRows = this.sql
        .exec(
          `SELECT device_id, role, revoked_at FROM devices WHERE device_id = ?`,
          ticketRow.device_id,
        )
        .toArray() as Array<{
          device_id: string;
          role: DeviceRole;
          revoked_at: string | null;
        }>;

      const device = deviceRows[0];
      if (!device || device.revoked_at !== null) {
        return {
          ok: false,
          code: 'device_revoked',
          error: 'Device is revoked or missing',
        };
      }

      const updatedRows = this.sql
        .exec(
          `UPDATE ws_tickets
           SET used_at = ?
           WHERE ticket_hash = ? AND used_at IS NULL
           RETURNING ticket_hash`,
          nowIso,
          ticketHash,
        )
        .toArray();

      if (updatedRows.length !== 1) {
        return {
          ok: false,
          code: 'ws_ticket_used',
          error: 'WebSocket ticket has already been used',
        };
      }

      this.sql.exec(
        `UPDATE devices SET last_seen_at = ? WHERE device_id = ?`,
        nowIso,
        device.device_id,
      );

      return {
        ok: true,
        deviceId: device.device_id,
        role: device.role,
      };
    });

    if (!outcome.ok) {
      return errorResponse(401, outcome.code, outcome.error);
    }

    const { server, response } = this.createWebSocketUpgrade();
    this.ctx.acceptWebSocket(server, [outcome.deviceId]);
    server.serializeAttachment({
      deviceId: outcome.deviceId,
      role: outcome.role,
    } satisfies WsAttachment);

    return response;
  }
}

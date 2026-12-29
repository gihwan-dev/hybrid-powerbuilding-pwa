import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  A2UISurfaceIdSchema,
  A2UISurfaceSchema,
  ActiveMesocycleSchema,
  ChatMessageSchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  DeviceRevokeRequestSchema,
  DietProfileSchema,
  DynamicFormSchemaDefSchema,
  DynamicFormSchemaIdSchema,
  DynamicRecordSchema,
  IsoDateSchema,
  IsoTimestampSchema,
  PairCreateRequestSchema,
  SecretPayloadError,
  TIME_HHMM_REGEX,
  WORKOUT_SESSION_ID_REGEX,
  WorkoutSessionSyncSchema,
  assertNoSecretKeysInPayload,
  findPrototypePollutionPaths,
  isForbiddenPrototypeKey,
  type ChatMessage,
  type CoachMemoryItem,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import {
  detectAvailableProviders,
  type ProviderAvailability,
} from './ai/providers';
import { AiRunAlreadyActiveError, type AiRunQueue } from './ai/queue';
import {
  AI_PROVIDERS,
  CONTROL_CHAR_REGEX,
  MORNING_AUTO_SCOPES,
  SAFE_MODEL_NAME_REGEX,
  type HubAiConfig,
  type HubDatabase,
} from './db';
import { RelayHttpError, type RelayBridge } from './relay-bridge';

export const HUB_HOST = '127.0.0.1' as const;
export const DEFAULT_HUB_PORT = 4318;
export const MAX_LOCAL_JSON_BODY_BYTES = 64 * 1024; // 64 KiB

const ALLOWED_LOCAL_ORIGIN_REGEX =
  /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;

const ALLOWED_LOCAL_HOST_REGEX = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;

const UpdateAiConfigBodySchema = z
  .object({
    provider: z.enum(AI_PROVIDERS).optional(),
    model: z
      .string()
      .trim()
      .regex(
        SAFE_MODEL_NAME_REGEX,
        'Model name must start with an alphanumeric character and exclude leading hyphens or control characters',
      )
      .nullable()
      .optional(),
    customCommand: z
      .array(
        z
          .string()
          .refine(
            (arg) => !CONTROL_CHAR_REGEX.test(arg),
            'Command arguments must not contain null bytes or control characters',
          )
          .transform((arg) => arg.trim())
          .refine((arg) => arg.length > 0 && arg.length <= 512, 'Invalid command argument length'),
      )
      .min(1)
      .max(32)
      .nullable()
      .optional(),
    autoAiEnabled: z.boolean().optional(),
    debounceMs: z.number().int().min(0).max(600_000).optional(),
    morningAutoEnabled: z.boolean().optional(),
    morningTimeHHMM: z
      .string()
      .trim()
      .regex(TIME_HHMM_REGEX, 'Expected HH:MM 24-hour time format')
      .optional(),
    morningScope: z.enum(MORNING_AUTO_SCOPES).optional(),
  })
  .strict();

const CompactChatBodySchema = z
  .object({
    force: z.boolean().optional(),
    async: z.boolean().optional(),
  })
  .strict();

const LOCAL_HUB_WRITABLE_V3_ENTITY_TYPES = [
  'daily_workout_plan',
  'daily_meal_timeline',
  'diet_profile',
  'active_cycle',
  'a2ui_surface',
  'dynamic_form_schema',
  'dynamic_record',
  'workout_session',
] as const;

type LocalHubWritableV3EntityType =
  (typeof LOCAL_HUB_WRITABLE_V3_ENTITY_TYPES)[number];

const LocalHubWritableV3EntityTypeSchema = z.enum(
  LOCAL_HUB_WRITABLE_V3_ENTITY_TYPES,
);

const SafeEntityKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key');

const UpsertV3EntityBodySchema = z
  .object({
    entityType: LocalHubWritableV3EntityTypeSchema,
    entityKey: SafeEntityKeySchema,
    payload: z.record(z.string(), z.unknown()),
    clientUpdatedAt: IsoTimestampSchema.optional(),
  })
  .strict();

const DeleteV3EntityBodySchema = z
  .object({
    entityType: LocalHubWritableV3EntityTypeSchema,
    entityKey: SafeEntityKeySchema,
    deletedAt: IsoTimestampSchema.optional(),
  })
  .strict();

const DYNAMIC_RECORD_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function validateV3EntityKeyFormat(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
): { ok: true } | { ok: false; error: string } {
  if (isForbiddenPrototypeKey(entityKey)) {
    return { ok: false, error: `Forbidden entityKey "${entityKey}"` };
  }
  switch (entityType) {
    case 'daily_workout_plan':
    case 'daily_meal_timeline': {
      if (!IsoDateSchema.safeParse(entityKey).success) {
        return {
          ok: false,
          error: `${entityType} entityKey must be a valid YYYY-MM-DD date`,
        };
      }
      return { ok: true };
    }
    case 'diet_profile':
    case 'active_cycle': {
      if (entityKey !== 'current') {
        return {
          ok: false,
          error: `${entityType} entityKey must be "current"`,
        };
      }
      return { ok: true };
    }
    case 'a2ui_surface': {
      if (!A2UISurfaceIdSchema.safeParse(entityKey).success) {
        return {
          ok: false,
          error: `Invalid a2ui_surface entityKey "${entityKey}"`,
        };
      }
      return { ok: true };
    }
    case 'dynamic_form_schema': {
      if (!DynamicFormSchemaIdSchema.safeParse(entityKey).success) {
        return {
          ok: false,
          error: `Invalid dynamic_form_schema entityKey "${entityKey}"`,
        };
      }
      return { ok: true };
    }
    case 'dynamic_record': {
      if (entityKey.includes(':')) {
        const parts = entityKey.split(':');
        if (
          parts.length === 2 &&
          DynamicFormSchemaIdSchema.safeParse(parts[0]).success &&
          IsoDateSchema.safeParse(parts[1]).success
        ) {
          return { ok: true };
        }
        return {
          ok: false,
          error: `Invalid dynamic_record composite entityKey "${entityKey}"`,
        };
      }
      if (!DYNAMIC_RECORD_ID_REGEX.test(entityKey)) {
        return {
          ok: false,
          error: `Invalid dynamic_record entityKey "${entityKey}"`,
        };
      }
      return { ok: true };
    }
    case 'workout_session': {
      if (!WORKOUT_SESSION_ID_REGEX.test(entityKey)) {
        return {
          ok: false,
          error: `Invalid workout_session entityKey "${entityKey}"`,
        };
      }
      return { ok: true };
    }
  }
}

function extractRevisionFromPayload(
  entityType: LocalHubWritableV3EntityType,
  payload: Record<string, unknown> | null,
): number | null {
  if (!payload) return null;
  if (
    entityType === 'daily_workout_plan' ||
    entityType === 'daily_meal_timeline' ||
    entityType === 'a2ui_surface'
  ) {
    const rev = payload.revision;
    return typeof rev === 'number' && Number.isFinite(rev) ? rev : null;
  }
  if (entityType === 'dynamic_form_schema') {
    const ver = payload.version;
    return typeof ver === 'number' && Number.isFinite(ver) ? ver : null;
  }
  return null;
}

function extractIntrinsicTimestampFromPayload(
  entityType: LocalHubWritableV3EntityType,
  payload: Record<string, unknown> | null,
): string | undefined {
  if (!payload) return undefined;
  const field =
    entityType === 'daily_workout_plan'
      ? 'generatedAt'
      : entityType === 'dynamic_record'
        ? 'recordedAt'
        : 'updatedAt';
  const raw = payload[field];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : undefined;
}

function resolveSnapshotEffectiveTimestamp(
  entityType: LocalHubWritableV3EntityType,
  existing: {
    deleted: boolean;
    updatedAt: string;
    payload: Record<string, unknown> | null;
  },
): string {
  if (existing.deleted) return existing.updatedAt;
  const intrinsic = extractIntrinsicTimestampFromPayload(
    entityType,
    existing.payload,
  );
  if (!intrinsic) return existing.updatedAt;
  const intrinsicMs = Date.parse(intrinsic);
  const rowMs = Date.parse(existing.updatedAt);
  if (Number.isFinite(intrinsicMs) && Number.isFinite(rowMs)) {
    return intrinsicMs >= rowMs ? intrinsic : existing.updatedAt;
  }
  return intrinsic > existing.updatedAt ? intrinsic : existing.updatedAt;
}

function isIncomingV3WriteStale(params: {
  entityType: LocalHubWritableV3EntityType;
  existing: {
    deleted: boolean;
    updatedAt: string;
    payload: Record<string, unknown> | null;
  } | null;
  incomingTimestamp: string;
  incomingRevision: number | null;
  isDelete: boolean;
}): { stale: boolean; existingTimestamp?: string } {
  const { entityType, existing, incomingTimestamp, incomingRevision, isDelete } =
    params;
  if (!existing) return { stale: false };

  const existingTimestamp = resolveSnapshotEffectiveTimestamp(
    entityType,
    existing,
  );
  const incomingMs = Date.parse(incomingTimestamp);
  const existingMs = Date.parse(existingTimestamp);

  if (Number.isFinite(incomingMs) && Number.isFinite(existingMs)) {
    if (incomingMs < existingMs) {
      return { stale: true, existingTimestamp };
    }
    if (incomingMs === existingMs) {
      if (existing.deleted) {
        // Equal-or-older write/delete cannot supersede an existing tombstone at the same timestamp
        return { stale: true, existingTimestamp };
      }
      if (!isDelete && incomingRevision !== null) {
        const existingRevision = extractRevisionFromPayload(
          entityType,
          existing.payload,
        );
        if (existingRevision !== null && incomingRevision < existingRevision) {
          return { stale: true, existingTimestamp };
        }
      }
    }
    return { stale: false, existingTimestamp };
  }

  if (incomingTimestamp < existingTimestamp) {
    return { stale: true, existingTimestamp };
  }
  return { stale: false, existingTimestamp };
}

function validateAndExtractV3Entity(
  entityType: LocalHubWritableV3EntityType,
  entityKey: string,
  payload: Record<string, unknown>,
  fallbackNowIso: string,
  explicitClientUpdatedAt?: string,
):
  | {
      ok: true;
      data: Record<string, unknown>;
      clientUpdatedAt: string;
      revision: number | null;
    }
  | { ok: false; error: string; details?: unknown } {
  const keyFormatCheck = validateV3EntityKeyFormat(entityType, entityKey);
  if (!keyFormatCheck.ok) {
    return keyFormatCheck;
  }

  switch (entityType) {
    case 'daily_workout_plan': {
      const parsed = DailyWorkoutPlanSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid daily_workout_plan payload',
          details: parsed.error.flatten(),
        };
      }
      if (parsed.data.dateISO !== entityKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match dateISO "${parsed.data.dateISO}"`,
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.generatedAt,
        revision: parsed.data.revision,
      };
    }
    case 'daily_meal_timeline': {
      const parsed = DailyMealTimelineSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid daily_meal_timeline payload',
          details: parsed.error.flatten(),
        };
      }
      if (parsed.data.dateISO !== entityKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match dateISO "${parsed.data.dateISO}"`,
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.updatedAt,
        revision: parsed.data.revision,
      };
    }
    case 'diet_profile': {
      const parsed = DietProfileSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid diet_profile payload',
          details: parsed.error.flatten(),
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.updatedAt,
        revision: null,
      };
    }
    case 'active_cycle': {
      const parsed = ActiveMesocycleSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid active_cycle payload',
          details: parsed.error.flatten(),
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? fallbackNowIso,
        revision: null,
      };
    }
    case 'a2ui_surface': {
      const parsed = A2UISurfaceSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid a2ui_surface payload',
          details: parsed.error.flatten(),
        };
      }
      if (parsed.data.surfaceId !== entityKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match surfaceId "${parsed.data.surfaceId}"`,
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.updatedAt,
        revision: parsed.data.revision,
      };
    }
    case 'dynamic_form_schema': {
      const parsed = DynamicFormSchemaDefSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid dynamic_form_schema payload',
          details: parsed.error.flatten(),
        };
      }
      if (parsed.data.schemaId !== entityKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match schemaId "${parsed.data.schemaId}"`,
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.updatedAt,
        revision: parsed.data.version,
      };
    }
    case 'dynamic_record': {
      const parsed = DynamicRecordSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid dynamic_record payload',
          details: parsed.error.flatten(),
        };
      }
      const expectedKey =
        parsed.data.recordId ?? `${parsed.data.schemaId}:${parsed.data.dateISO}`;
      if (entityKey !== expectedKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match dynamic_record key "${expectedKey}"`,
        };
      }
      return {
        ok: true,
        data: parsed.data as unknown as Record<string, unknown>,
        clientUpdatedAt: explicitClientUpdatedAt ?? parsed.data.recordedAt,
        revision: null,
      };
    }
    case 'workout_session': {
      const parsed = WorkoutSessionSyncSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          ok: false,
          error: 'Invalid workout_session payload',
          details: parsed.error.flatten(),
        };
      }
      if (parsed.data.id !== entityKey) {
        return {
          ok: false,
          error: `entityKey "${entityKey}" must match workout_session id "${parsed.data.id}"`,
        };
      }
      const resolvedUpdatedAt =
        explicitClientUpdatedAt ?? parsed.data.updatedAt ?? fallbackNowIso;
      const normalizedData: Record<string, unknown> = {
        ...parsed.data,
        updatedAt: parsed.data.updatedAt ?? resolvedUpdatedAt,
      };
      return {
        ok: true,
        data: normalizedData,
        clientUpdatedAt: resolvedUpdatedAt,
        revision: null,
      };
    }
  }
}

const DeleteCoachMemoryBodySchema = z
  .object({
    memoryId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
    updatedAt: IsoTimestampSchema.optional(),
  })
  .strict();

const TriggerAiRunBodySchema = z
  .object({
    async: z.boolean().optional(),
    trigger: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

const ChatSendBodySchema = z
  .object({
    text: z.string().trim().min(1).max(4000),
    dateISO: IsoDateSchema.optional(),
    contextHint: z.string().trim().max(1000).optional(),
    async: z.boolean().optional(),
  })
  .strict();

const GenerateTodayBodySchema = z
  .object({
    dateISO: IsoDateSchema.optional(),
    scope: z.enum(['workout', 'meal', 'both']).optional(),
    async: z.boolean().optional(),
  })
  .strict();

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

export interface HubHttpServerOptions {
  db: HubDatabase;
  relayBridge: RelayBridge;
  aiQueue: AiRunQueue;
  port?: number;
  host?: string;
  staticDir?: string | null;
  providerDetector?: (config: HubAiConfig) => ProviderAvailability[];
  now?: () => Date;
}

export function isAllowedLocalOrigin(origin: string): boolean {
  return ALLOWED_LOCAL_ORIGIN_REGEX.test(origin.trim());
}

export function isAllowedLocalHost(host: string): boolean {
  return ALLOWED_LOCAL_HOST_REGEX.test(host.trim());
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendError(
  res: http.ServerResponse,
  status: number,
  code: string,
  error: string,
  extraHeaders?: Record<string, string>,
  details?: unknown,
): void {
  const headers: Record<string, string> = {
    ...extraHeaders,
    ...(status === 413 ? { Connection: 'close' } : {}),
  };
  sendJson(
    res,
    status,
    details === undefined ? { error, code } : { error, code, details },
    headers,
  );
}

async function readJsonBody(
  req: http.IncomingMessage,
  allowEmpty: boolean,
): Promise<
  | { ok: true; data: unknown }
  | { ok: false; status: number; code: string; error: string }
> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_LOCAL_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        code: 'payload_too_large',
        error: `Request body exceeds ${MAX_LOCAL_JSON_BODY_BYTES} bytes`,
      };
    }
    chunks.push(buf);
  }

  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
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

function parsePositiveInt(
  raw: string | null,
  defaultValue: number,
  maxValue: number,
): number {
  if (!raw) return defaultValue;
  if (!/^\d+$/.test(raw)) return defaultValue;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return defaultValue;
  return Math.min(parsed, maxValue);
}

export class HubHttpServer {
  private readonly db: HubDatabase;
  private readonly relayBridge: RelayBridge;
  private readonly aiQueue: AiRunQueue;
  private readonly port: number;
  private readonly staticDir: string | null;
  private readonly providerDetector: (config: HubAiConfig) => ProviderAvailability[];
  private readonly now: () => Date;
  private readonly server: http.Server;

  private boundPort: number | null = null;
  private closing = false;

  constructor(options: HubHttpServerOptions) {
    if (options.host !== undefined && options.host !== HUB_HOST) {
      throw new Error(
        `Refusing to bind hub HTTP server to non-loopback host "${options.host}"; only ${HUB_HOST} is allowed`,
      );
    }

    this.db = options.db;
    this.relayBridge = options.relayBridge;
    this.aiQueue = options.aiQueue;
    this.port = options.port ?? DEFAULT_HUB_PORT;
    this.staticDir = options.staticDir ? path.resolve(options.staticDir) : null;
    this.providerDetector =
      options.providerDetector ??
      ((config) =>
        detectAvailableProviders({
          customCommand: config.customCommand,
        }));
    this.now = options.now ?? (() => new Date());

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  get address(): { host: typeof HUB_HOST; port: number; url: string } | null {
    if (this.boundPort === null) return null;
    return {
      host: HUB_HOST,
      port: this.boundPort,
      url: `http://${HUB_HOST}:${this.boundPort}`,
    };
  }

  async listen(): Promise<{ host: typeof HUB_HOST; port: number; url: string }> {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.off('error', onError);
        const addr = this.server.address();
        if (addr && typeof addr === 'object') {
          this.boundPort = addr.port;
        }
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.port, HUB_HOST);
    });

    return this.address!;
  }

  closeIdleConnections(): void {
    this.server.closeIdleConnections?.();
  }

  async close(): Promise<void> {
    if (this.boundPort === null) return;
    this.closing = true;
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        this.boundPort = null;
        this.closing = false;
        if (error) reject(error);
        else resolve();
      });
      this.server.closeIdleConnections?.();
    });
  }

  private buildCorsHeaders(
    req: http.IncomingMessage,
  ): { allowed: true; headers: Record<string, string> } | { allowed: false; headers: Record<string, string> } {
    const origin = req.headers.origin;
    const baseHeaders: Record<string, string> = {
      Vary: 'Origin',
    };

    if (!origin) {
      return { allowed: true, headers: baseHeaders };
    }

    if (!isAllowedLocalOrigin(origin)) {
      return { allowed: false, headers: baseHeaders };
    }

    return {
      allowed: true,
      headers: {
        ...baseHeaders,
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    };
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const cors = this.buildCorsHeaders(req);

    // Defend against DNS rebinding attacks by allowing only loopback Host headers
    const hostHeader = req.headers.host;
    if (hostHeader !== undefined && !isAllowedLocalHost(hostHeader)) {
      sendError(
        res,
        403,
        'host_denied',
        'Host header is not allowed; only localhost and 127.0.0.1 are permitted',
        cors.headers,
      );
      return;
    }

    if (!cors.allowed) {
      sendError(
        res,
        403,
        'cors_origin_denied',
        'Cross-origin request denied; only localhost origins are allowed',
        cors.headers,
      );
      return;
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, cors.headers);
      res.end();
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${HUB_HOST}:${this.boundPort ?? this.port}`);
    } catch {
      sendError(res, 400, 'invalid_url', 'Malformed request URL', cors.headers);
      return;
    }

    const pathname = url.pathname;

    try {
      if (pathname === '/api/health') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'liftlog-hub',
            version: '0.1.0',
            now: this.now().toISOString(),
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/status') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const relayStatus = this.relayBridge.getStatus();
        const aiConfig = this.db.getAiConfig();
        sendJson(
          res,
          200,
          {
            relayUrl: relayStatus.relayUrl,
            relayConnected: relayStatus.connected,
            relayState: relayStatus.state,
            relayAuthError: relayStatus.authError,
            lastSyncAt: relayStatus.lastSyncAt,
            lastSyncError: relayStatus.lastError,
            lastPulledSeq: this.db.getLastPulledSeq(),
            hubDeviceId: this.db.getHubDeviceId(),
            aiConfig,
            lastMorningAutoDateISO: this.db.getLastMorningAutoDateISO(),
            availableProviders: this.providerDetector(aiConfig),
            activeAiRun: this.db.getActiveAiRun(),
            lastAiRun: this.db.getLastAiRun(),
            activeChatActivity: this.aiQueue.getActiveChatActivity(),
            pendingOutboundCount: this.db.countPendingOutbound(),
            totalSyncEvents: this.db.countAllSyncEvents(),
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/overview') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const recentLimit = parsePositiveInt(
          url.searchParams.get('limit'),
          30,
          100,
        );
        sendJson(
          res,
          200,
          this.db.getOverviewSnapshot({ recentLimit }),
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/sync/now') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const result = await this.relayBridge.syncNow();
        sendJson(res, 200, { ok: true, ...result }, cors.headers);
        return;
      }

      if (pathname === '/api/pairing/create') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, true);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        const parsed = PairCreateRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid pairing create request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const created = await this.relayBridge.createPairingCode(parsed.data);
        sendJson(res, 201, created, cors.headers);
        return;
      }

      if (pathname === '/api/devices') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const devices = await this.relayBridge.listDevices();
        sendJson(res, 200, devices, cors.headers);
        return;
      }

      if (pathname === '/api/devices/revoke') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        const parsed = DeviceRevokeRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid device revoke request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const revoked = await this.relayBridge.revokeDevice(
          parsed.data.deviceId,
        );
        sendJson(res, 200, revoked, cors.headers);
        return;
      }

      if (pathname === '/api/ai/config') {
        if (method === 'GET') {
          const config = this.db.getAiConfig();
          sendJson(
            res,
            200,
            {
              config,
              lastMorningAutoDateISO: this.db.getLastMorningAutoDateISO(),
              availableProviders: this.providerDetector(config),
            },
            cors.headers,
          );
          return;
        }

        if (method === 'PUT') {
          const bodyResult = await readJsonBody(req, false);
          if (!bodyResult.ok) {
            sendError(
              res,
              bodyResult.status,
              bodyResult.code,
              bodyResult.error,
              cors.headers,
            );
            return;
          }
          const parsed = UpdateAiConfigBodySchema.safeParse(bodyResult.data);
          if (!parsed.success) {
            sendError(
              res,
              400,
              'validation_error',
              'Invalid AI configuration update',
              cors.headers,
              parsed.error.flatten(),
            );
            return;
          }

          try {
            const updated = this.db.setAiConfig(parsed.data);
            sendJson(
              res,
              200,
              {
                config: updated,
                lastMorningAutoDateISO: this.db.getLastMorningAutoDateISO(),
                availableProviders: this.providerDetector(updated),
              },
              cors.headers,
            );
          } catch (error) {
            sendError(
              res,
              400,
              'invalid_ai_config',
              error instanceof Error ? error.message : 'Invalid AI config',
              cors.headers,
            );
          }
          return;
        }

        sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
          ...cors.headers,
          Allow: 'GET, PUT',
        });
        return;
      }

      if (pathname === '/api/ai/run') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, true);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        const parsed = TriggerAiRunBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid AI run request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }

        const trigger = parsed.data.trigger ?? 'manual';
        try {
          if (parsed.data.async) {
            void this.aiQueue.startManualAsync(trigger).catch(() => {
              // Background manual run errors are recorded in ai_runs
            });
            sendJson(
              res,
              202,
              {
                accepted: true,
                status: 'running',
                activeAiRun: this.db.getActiveAiRun(),
              },
              cors.headers,
            );
            return;
          }

          const result = await this.aiQueue.runManual(trigger);
          sendJson(
            res,
            200,
            {
              ok: result.ok,
              run: result.run,
              attempts: result.attempts,
              safetyTriggered: result.safetyTriggered,
              blockedWeightIncreases: result.blockedWeightIncreases,
              ...(result.error ? { error: result.error } : {}),
            },
            cors.headers,
          );
        } catch (error) {
          if (error instanceof AiRunAlreadyActiveError) {
            sendError(
              res,
              409,
              'ai_run_already_active',
              error.message,
              cors.headers,
              { activeAiRun: error.activeRun },
            );
            return;
          }
          throw error;
        }
        return;
      }

      if (pathname === '/api/ai/runs') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 100);
        sendJson(
          res,
          200,
          {
            runs: this.db.listAiRuns(limit),
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/chat/messages') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const limit = parsePositiveInt(url.searchParams.get('limit'), 50, 200);
        sendJson(
          res,
          200,
          {
            messages: this.db.listChatMessages(limit),
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/chat/activity') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        sendJson(
          res,
          200,
          {
            activity: this.aiQueue.getActiveChatActivity(),
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/chat/compact') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, true);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        const parsed = CompactChatBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid chat compact request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        if (!this.aiQueue.hasChatPipeline()) {
          sendError(
            res,
            503,
            'chat_pipeline_unavailable',
            'Chat AI pipeline is not configured on this hub',
            cors.headers,
          );
          return;
        }

        const force = parsed.data.force !== false;
        if (parsed.data.async === true) {
          void this.aiQueue.enqueueCompactChat({ force }).catch(() => {
            // Background compaction errors fall back gracefully
          });
          sendJson(
            res,
            202,
            {
              accepted: true,
              status: 'queued',
            },
            cors.headers,
          );
          return;
        }

        const result = await this.aiQueue.enqueueCompactChat({ force });
        sendJson(
          res,
          200,
          result,
          this.closing
            ? { ...cors.headers, Connection: 'close' }
            : cors.headers,
        );
        return;
      }

      if (pathname === '/api/chat/send') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        try {
          assertNoSecretKeysInPayload(bodyResult.data, 'chat_send');
        } catch (error) {
          if (error instanceof SecretPayloadError) {
            sendError(
              res,
              400,
              'secret_payload_blocked',
              'Sensitive keys or token values are not allowed in chat messages',
              cors.headers,
            );
            return;
          }
          throw error;
        }
        const parsed = ChatSendBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid chat send request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }

        if (!this.aiQueue.hasChatPipeline()) {
          sendError(
            res,
            503,
            'chat_pipeline_unavailable',
            'Chat AI pipeline is not configured on this hub',
            cors.headers,
          );
          return;
        }

        const nowIso = this.now().toISOString();
        const messageId = `msg_${crypto.randomUUID()}`;
        const userMessage: ChatMessage = ChatMessageSchema.parse({
          messageId,
          role: 'user',
          text: parsed.data.text,
          createdAt: nowIso,
          status: 'pending',
        });

        this.db.recordLocalEvent(
          {
            eventId: `evt_chat_user_${crypto.randomUUID()}`,
            entityType: 'chat_message',
            entityKey: messageId,
            payload: userMessage as unknown as Record<string, unknown>,
            clientUpdatedAt: nowIso,
          },
          this.db.getHubDeviceId(),
          nowIso,
        );

        const isAsync = parsed.data.async !== false;
        if (isAsync) {
          void this.aiQueue
            .enqueueChatMessage(messageId, {
              dateISO: parsed.data.dateISO,
              contextHint: parsed.data.contextHint,
              immediate: true,
            })
            .catch(() => {
              // Errors are persisted on user message status and ai_runs
            });
          sendJson(
            res,
            202,
            {
              accepted: true,
              status: 'pending',
              message: userMessage,
            },
            this.closing
              ? { ...cors.headers, Connection: 'close' }
              : cors.headers,
          );
          return;
        }

        const result = await this.aiQueue.runChatMessage(messageId, {
          dateISO: parsed.data.dateISO,
          contextHint: parsed.data.contextHint,
        });
        const latestSnap = this.db.getSnapshot('chat_message', messageId);
        const latestPayload =
          latestSnap && !latestSnap.deleted ? latestSnap.payload : null;
        const resolvedStatus =
          latestPayload &&
          (latestPayload.status === 'completed' ||
            latestPayload.status === 'failed')
            ? latestPayload.status
            : result.ok
              ? 'completed'
              : 'failed';
        const responseMessage: ChatMessage = {
          ...userMessage,
          status: resolvedStatus,
        };
        sendJson(
          res,
          200,
          {
            ok: result.ok,
            message: responseMessage,
            assistantMessage: result.assistantMessage ?? null,
            proposals: result.output?.proposals ?? [],
            attempts: result.attempts,
            safetyTriggered: result.safetyTriggered,
            removedSuggestedWeights: result.removedSuggestedWeights,
            run: result.run,
            ...(result.error ? { error: result.error } : {}),
          },
          this.closing
            ? { ...cors.headers, Connection: 'close' }
            : cors.headers,
        );
        return;
      }

      if (pathname === '/api/v3/generate-today') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, true);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        try {
          assertNoSecretKeysInPayload(bodyResult.data, 'v3_generate_today');
        } catch (error) {
          if (error instanceof SecretPayloadError) {
            sendError(
              res,
              400,
              'secret_payload_blocked',
              'Sensitive keys or token values are not allowed',
              cors.headers,
            );
            return;
          }
          throw error;
        }
        const parsed = GenerateTodayBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid generate-today request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }

        if (!this.aiQueue.hasChatPipeline()) {
          sendError(
            res,
            503,
            'chat_pipeline_unavailable',
            'Chat AI pipeline is not configured on this hub',
            cors.headers,
          );
          return;
        }

        const dateISO = parsed.data.dateISO ?? formatLocalIsoDate(this.now());
        const scope = parsed.data.scope ?? 'both';
        const isAsync = parsed.data.async !== false;

        if (isAsync) {
          void this.aiQueue
            .enqueueGenerateTodayPlans(dateISO, scope)
            .catch(() => {
              // Background failures are recorded in ai_runs
            });
          sendJson(
            res,
            202,
            {
              accepted: true,
              status: 'queued',
              dateISO,
              scope,
            },
            cors.headers,
          );
          return;
        }

        const result = await this.aiQueue.runGenerateTodayPlans(dateISO, scope);
        sendJson(
          res,
          200,
          {
            ok: result.ok,
            dateISO: result.dateISO,
            scope: result.scope,
            attempts: result.attempts,
            safetyTriggered: result.safetyTriggered,
            removedSuggestedWeights: result.removedSuggestedWeights,
            workoutPlan: result.workoutPlan ?? null,
            mealTimeline: result.mealTimeline ?? null,
            replyText: result.replyText ?? null,
            run: result.run,
            ...(result.error ? { error: result.error } : {}),
          },
          this.closing
            ? { ...cors.headers, Connection: 'close' }
            : cors.headers,
        );
        return;
      }

      if (pathname === '/api/v3/state') {
        if (method !== 'GET') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'GET',
          });
          return;
        }
        const limit = parsePositiveInt(url.searchParams.get('limit'), 50, 200);
        sendJson(
          res,
          200,
          this.db.getV3StateSnapshot({ recentLimit: limit }),
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/v3/memories/upsert') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        if (
          findPrototypePollutionPaths(bodyResult.data, 'coach_memory_upsert')
            .length > 0
        ) {
          sendError(
            res,
            400,
            'validation_error',
            'Forbidden prototype pollution key in coach memory payload',
            cors.headers,
          );
          return;
        }
        try {
          assertNoSecretKeysInPayload(bodyResult.data, 'coach_memory_upsert');
        } catch (error) {
          if (error instanceof SecretPayloadError) {
            sendError(
              res,
              400,
              'secret_payload_blocked',
              'Sensitive keys or token values are not allowed in coach memories',
              cors.headers,
            );
            return;
          }
          throw error;
        }
        const parsed = CoachMemoryItemSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid coach memory payload',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const memory: CoachMemoryItem = parsed.data;
        const nowIso = this.now().toISOString();
        this.db.recordLocalEvent(
          {
            eventId: `evt_local_mem_up_${crypto.randomUUID()}`,
            entityType: 'coach_memory',
            entityKey: memory.memoryId,
            payload: memory as unknown as Record<string, unknown>,
            clientUpdatedAt: memory.updatedAt,
          },
          this.db.getHubDeviceId(),
          nowIso,
        );
        if (this.relayBridge.getStatus().state !== 'unconfigured') {
          void this.relayBridge.syncNow().catch(() => {});
        }
        sendJson(res, 200, { ok: true, memory }, cors.headers);
        return;
      }

      if (pathname === '/api/v3/memories/delete') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        const parsed = DeleteCoachMemoryBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid coach memory delete request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const nowIso = parsed.data.updatedAt ?? this.now().toISOString();
        const existingSnap = this.db.getSnapshot(
          'coach_memory',
          parsed.data.memoryId,
        );
        const existingParsed =
          existingSnap && !existingSnap.deleted && existingSnap.payload
            ? CoachMemoryItemSchema.safeParse(existingSnap.payload)
            : null;
        if (existingParsed?.success) {
          const archivedMemory: CoachMemoryItem = CoachMemoryItemSchema.parse({
            ...existingParsed.data,
            archived: true,
            updatedAt: nowIso,
          });
          this.db.recordLocalEvent(
            {
              eventId: `evt_local_mem_rm_${crypto.randomUUID()}`,
              entityType: 'coach_memory',
              entityKey: archivedMemory.memoryId,
              payload: archivedMemory as unknown as Record<string, unknown>,
              clientUpdatedAt: nowIso,
            },
            this.db.getHubDeviceId(),
            nowIso,
          );
        } else {
          this.db.recordLocalEvent(
            {
              eventId: `evt_local_mem_del_${crypto.randomUUID()}`,
              entityType: 'coach_memory',
              entityKey: parsed.data.memoryId,
              payload: null,
              deleted: true,
              clientUpdatedAt: nowIso,
            },
            this.db.getHubDeviceId(),
            nowIso,
          );
        }
        if (this.relayBridge.getStatus().state !== 'unconfigured') {
          void this.relayBridge.syncNow().catch(() => {});
        }
        sendJson(
          res,
          200,
          { ok: true, memoryId: parsed.data.memoryId, archivedAt: nowIso },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/v3/entities/upsert') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        if (
          findPrototypePollutionPaths(bodyResult.data, 'v3_entity_upsert')
            .length > 0
        ) {
          sendError(
            res,
            400,
            'validation_error',
            'Forbidden prototype pollution key in v3 entity payload',
            cors.headers,
          );
          return;
        }
        try {
          assertNoSecretKeysInPayload(bodyResult.data, 'v3_entity_upsert');
        } catch (error) {
          if (error instanceof SecretPayloadError) {
            sendError(
              res,
              400,
              'secret_payload_blocked',
              'Sensitive keys or token values are not allowed in v3 entity payloads',
              cors.headers,
            );
            return;
          }
          throw error;
        }
        const parsed = UpsertV3EntityBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid v3 entity upsert request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const nowIso = this.now().toISOString();
        const validatedEntity = validateAndExtractV3Entity(
          parsed.data.entityType,
          parsed.data.entityKey,
          parsed.data.payload,
          nowIso,
          parsed.data.clientUpdatedAt,
        );
        if (!validatedEntity.ok) {
          sendError(
            res,
            400,
            'validation_error',
            validatedEntity.error,
            cors.headers,
            validatedEntity.details,
          );
          return;
        }
        const existingSnap = this.db.getSnapshot(
          parsed.data.entityType,
          parsed.data.entityKey,
        );
        const lwwCheck = isIncomingV3WriteStale({
          entityType: parsed.data.entityType,
          existing: existingSnap,
          incomingTimestamp: validatedEntity.clientUpdatedAt,
          incomingRevision: validatedEntity.revision,
          isDelete: false,
        });
        if (lwwCheck.stale) {
          sendJson(
            res,
            200,
            {
              ok: true,
              ignored: true,
              reason: 'stale_write',
              entityType: parsed.data.entityType,
              entityKey: parsed.data.entityKey,
              updatedAt:
                lwwCheck.existingTimestamp ?? validatedEntity.clientUpdatedAt,
            },
            cors.headers,
          );
          return;
        }
        this.db.recordLocalEvent(
          {
            eventId: `evt_local_v3_up_${crypto.randomUUID()}`,
            entityType: parsed.data.entityType,
            entityKey: parsed.data.entityKey,
            payload: validatedEntity.data,
            clientUpdatedAt: validatedEntity.clientUpdatedAt,
          },
          this.db.getHubDeviceId(),
          nowIso,
        );
        if (this.relayBridge.getStatus().state !== 'unconfigured') {
          void this.relayBridge.syncNow().catch(() => {});
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            ignored: false,
            entityType: parsed.data.entityType,
            entityKey: parsed.data.entityKey,
            updatedAt: validatedEntity.clientUpdatedAt,
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api/v3/entities/delete') {
        if (method !== 'POST') {
          sendError(res, 405, 'method_not_allowed', 'Method not allowed', {
            ...cors.headers,
            Allow: 'POST',
          });
          return;
        }
        const bodyResult = await readJsonBody(req, false);
        if (!bodyResult.ok) {
          sendError(
            res,
            bodyResult.status,
            bodyResult.code,
            bodyResult.error,
            cors.headers,
          );
          return;
        }
        if (
          findPrototypePollutionPaths(bodyResult.data, 'v3_entity_delete')
            .length > 0
        ) {
          sendError(
            res,
            400,
            'validation_error',
            'Forbidden prototype pollution key in v3 entity delete request',
            cors.headers,
          );
          return;
        }
        try {
          assertNoSecretKeysInPayload(bodyResult.data, 'v3_entity_delete');
        } catch (error) {
          if (error instanceof SecretPayloadError) {
            sendError(
              res,
              400,
              'secret_payload_blocked',
              'Sensitive keys or token values are not allowed in v3 entity delete requests',
              cors.headers,
            );
            return;
          }
          throw error;
        }
        const parsed = DeleteV3EntityBodySchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'validation_error',
            'Invalid v3 entity delete request',
            cors.headers,
            parsed.error.flatten(),
          );
          return;
        }
        const keyCheck = validateV3EntityKeyFormat(
          parsed.data.entityType,
          parsed.data.entityKey,
        );
        if (!keyCheck.ok) {
          sendError(
            res,
            400,
            'validation_error',
            keyCheck.error,
            cors.headers,
          );
          return;
        }
        const nowIso = parsed.data.deletedAt ?? this.now().toISOString();
        const existingSnap = this.db.getSnapshot(
          parsed.data.entityType,
          parsed.data.entityKey,
        );
        const lwwCheck = isIncomingV3WriteStale({
          entityType: parsed.data.entityType,
          existing: existingSnap,
          incomingTimestamp: nowIso,
          incomingRevision: null,
          isDelete: true,
        });
        if (lwwCheck.stale) {
          sendJson(
            res,
            200,
            {
              ok: true,
              ignored: true,
              reason: 'stale_write',
              entityType: parsed.data.entityType,
              entityKey: parsed.data.entityKey,
              deletedAt: lwwCheck.existingTimestamp ?? nowIso,
            },
            cors.headers,
          );
          return;
        }
        this.db.recordLocalEvent(
          {
            eventId: `evt_local_v3_del_${crypto.randomUUID()}`,
            entityType: parsed.data.entityType,
            entityKey: parsed.data.entityKey,
            payload: null,
            deleted: true,
            clientUpdatedAt: nowIso,
          },
          this.db.getHubDeviceId(),
          nowIso,
        );
        if (this.relayBridge.getStatus().state !== 'unconfigured') {
          void this.relayBridge.syncNow().catch(() => {});
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            ignored: false,
            entityType: parsed.data.entityType,
            entityKey: parsed.data.entityKey,
            deletedAt: nowIso,
          },
          cors.headers,
        );
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        sendError(res, 404, 'not_found', 'API endpoint not found', cors.headers);
        return;
      }

      if (this.staticDir && (method === 'GET' || method === 'HEAD')) {
        const rawPath = (req.url ?? '/').split('?')[0] ?? '/';
        this.serveStaticFile(rawPath, pathname, method, res, cors.headers);
        return;
      }

      sendError(res, 404, 'not_found', 'Not found', cors.headers);
    } catch (error) {
      if (error instanceof RelayHttpError) {
        sendError(
          res,
          error.status,
          error.code,
          error.message,
          cors.headers,
        );
        return;
      }
      sendError(
        res,
        500,
        'internal_error',
        error instanceof Error ? error.message : 'Unexpected hub server error',
        cors.headers,
      );
    }
  }

  private serveStaticFile(
    rawRequestPath: string,
    normalizedPathname: string,
    method: string,
    res: http.ServerResponse,
    corsHeaders: Record<string, string>,
  ): void {
    const rootDir = this.staticDir!;
    if (/(?:^|[\\/])(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:[\\/]|$)/i.test(rawRequestPath)) {
      sendError(res, 403, 'forbidden_path', 'Path traversal denied', corsHeaders);
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(normalizedPathname);
    } catch {
      sendError(res, 400, 'invalid_path', 'Invalid static path', corsHeaders);
      return;
    }

    if (decodedPath.includes('\0')) {
      sendError(res, 400, 'invalid_path', 'Invalid static path', corsHeaders);
      return;
    }

    const relativePath = decodedPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(
      rootDir,
      relativePath || 'index.html',
    );

    if (
      candidatePath !== rootDir &&
      !candidatePath.startsWith(`${rootDir}${path.sep}`)
    ) {
      sendError(res, 403, 'forbidden_path', 'Path traversal denied', corsHeaders);
      return;
    }

    let fileToServe: string | null = null;
    try {
      if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
        fileToServe = candidatePath;
      }
    } catch {
      fileToServe = null;
    }

    // SPA fallback for client-side routes without an explicit file extension
    if (!fileToServe && !path.extname(relativePath)) {
      const fallbackIndex = path.join(rootDir, 'index.html');
      if (fs.existsSync(fallbackIndex) && fs.statSync(fallbackIndex).isFile()) {
        fileToServe = fallbackIndex;
      }
    }

    if (!fileToServe) {
      sendError(res, 404, 'not_found', 'Static asset not found', corsHeaders);
      return;
    }

    // Block symlinks resolving outside staticDir
    try {
      const realRoot = fs.realpathSync(rootDir);
      const realFile = fs.realpathSync(fileToServe);
      if (
        realFile !== realRoot &&
        !realFile.startsWith(`${realRoot}${path.sep}`)
      ) {
        sendError(res, 403, 'forbidden_path', 'Symlink traversal denied', corsHeaders);
        return;
      }
      fileToServe = realFile;
    } catch {
      sendError(res, 404, 'not_found', 'Static asset not found', corsHeaders);
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const content = fs.readFileSync(fileToServe);

    res.writeHead(200, {
      ...corsHeaders,
      'Content-Type': contentType,
      'Content-Length': String(content.byteLength),
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });

    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(content);
    }
  }
}

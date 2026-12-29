import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ChatSessionSummarySchema,
  CoachMemoryItemSchema,
  IsoDateSchema,
  SyncEventInputSchema,
  TIME_HHMM_REGEX,
  assertNoSecretKeysInPayload,
  findSecretIssuesInPayload,
  SecretPayloadError,
  type ChatSessionSummary,
  type CoachMemoryItem,
  type StoredSyncEvent,
  type SyncEntityType,
  type SyncEventInput,
  type SyncPushAckEvent,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import { redactSecrets } from './ai/sanitize';

/**
 * Supported personal AI CLI providers.
 * Company-account CLIs (such as `claude`) are intentionally excluded.
 */
export const AI_PROVIDERS = ['agy', 'gemini', 'codex', 'custom'] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AiProviderSchema = z.enum(AI_PROVIDERS);

export const SAFE_MODEL_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;
export const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

export function validateModelName(model: string): string {
  const trimmed = model.trim();
  if (!SAFE_MODEL_NAME_REGEX.test(trimmed)) {
    throw new Error(
      'Invalid AI model name; must start with an alphanumeric character and contain only safe model characters without leading hyphens or control characters',
    );
  }
  return trimmed;
}

export function validateCustomCommand(command: readonly string[]): string[] {
  if (!Array.isArray(command) || command.length === 0) {
    throw new Error('customCommand must be a non-empty array of arguments');
  }
  const normalized: string[] = [];
  for (const rawArg of command) {
    if (typeof rawArg !== 'string') {
      throw new Error('customCommand arguments must be strings');
    }
    if (CONTROL_CHAR_REGEX.test(rawArg)) {
      throw new Error(
        'customCommand arguments must not contain null bytes or ASCII control characters',
      );
    }
    const trimmed = rawArg.trim();
    if (trimmed.length === 0) {
      throw new Error('customCommand arguments must not be empty');
    }
    normalized.push(trimmed);
  }
  return normalized;
}

export const DEFAULT_AI_PROVIDER: AiProvider = 'agy';
export const DEFAULT_DEBOUNCE_MS = 15_000;
export const DEFAULT_HUB_DEVICE_ID = 'hub-primary';

export const MORNING_AUTO_SCOPES = ['meal', 'workout', 'both'] as const;
export type MorningAutoScope = (typeof MORNING_AUTO_SCOPES)[number];
export const MorningAutoScopeSchema = z.enum(MORNING_AUTO_SCOPES);

export const DEFAULT_MORNING_AUTO_ENABLED = true;
export const DEFAULT_MORNING_TIME_HHMM = '06:30';
export const DEFAULT_MORNING_SCOPE: MorningAutoScope = 'both';

export function validateMorningTimeHHMM(raw: string): string {
  const trimmed = raw.trim();
  if (!TIME_HHMM_REGEX.test(trimmed)) {
    throw new Error('morningTimeHHMM must match 24-hour HH:MM format (00:00-23:59)');
  }
  return trimmed;
}

export interface HubAiConfig {
  provider: AiProvider;
  model: string | null;
  customCommand: string[] | null;
  autoAiEnabled: boolean;
  debounceMs: number;
  morningAutoEnabled: boolean;
  morningTimeHHMM: string;
  morningScope: MorningAutoScope;
}

export type AiRunStatus = 'running' | 'succeeded' | 'failed';

export interface AiRunRecord {
  id: string;
  trigger: string;
  provider: AiProvider;
  status: AiRunStatus;
  startedAt: string;
  finishedAt: string | null;
  basedOnSeq: number;
  producedPlanRevision: string | null;
  producedCoachRevision: string | null;
  errorMessage: string | null;
  summary: string | null;
}

export interface LocalSyncEventRecord {
  eventId: string;
  serverSeq: number | null;
  deviceId: string;
  entityType: SyncEntityType;
  entityKey: string;
  payload: Record<string, unknown> | null;
  deleted: boolean;
  clientUpdatedAt: string;
  receivedAt: string;
  pushedToRelay: boolean;
}

export interface EntitySnapshotRecord {
  entityType: SyncEntityType;
  entityKey: string;
  latestEventId: string;
  latestServerSeq: number | null;
  payload: Record<string, unknown> | null;
  deleted: boolean;
  updatedAt: string;
}

export interface HubOverviewSnapshot {
  profile: Record<string, unknown> | null;
  activeCycle: Record<string, unknown> | null;
  aiPlan: Record<string, unknown> | null;
  aiCoach: Record<string, unknown> | null;
  workouts: Array<Record<string, unknown>>;
  f45Sessions: Array<Record<string, unknown>>;
  ptSessions: Array<Record<string, unknown>>;
  recoveryChecks: Array<Record<string, unknown>>;
  dietLogs: Array<Record<string, unknown>>;
  bodyCheckIns: Array<Record<string, unknown>>;
  coachRequests: Array<Record<string, unknown>>;
  lastPulledSeq: number;
}

export interface HubV3StateSnapshot {
  dailyWorkoutPlans: Record<string, Record<string, unknown>>;
  dailyMealTimelines: Record<string, Record<string, unknown>>;
  dietProfile: Record<string, unknown> | null;
  a2uiSurfaces: Record<string, Record<string, unknown>>;
  dynamicFormSchemas: Record<string, Record<string, unknown>>;
  recentDynamicRecords: Array<Record<string, unknown>>;
  workoutSessions: Array<Record<string, unknown>>;
  deletedWorkoutSessions: Array<{ sessionId: string; deletedAt: string }>;
  coachMemories: CoachMemoryItem[];
  archivedCoachMemories: CoachMemoryItem[];
  deletedCoachMemories: Array<{ memoryId: string; deletedAt: string }>;
  chatSessionSummary: ChatSessionSummary | null;
  lastPulledSeq: number;
}

export interface ApplyPulledEventsResult {
  insertedCount: number;
  duplicateCount: number;
  maxSeq: number;
  insertedEvents: StoredSyncEvent[];
}

export interface HubDatabaseOptions {
  dbPath?: string;
  dataDir?: string;
}

interface RawSyncEventRow {
  event_id: string;
  server_seq: number | null;
  device_id: string;
  entity_type: SyncEntityType;
  entity_key: string;
  payload_json: string | null;
  deleted: number;
  client_updated_at: string;
  received_at: string;
  pushed_to_relay: number;
}

interface RawSnapshotRow {
  entity_type: SyncEntityType;
  entity_key: string;
  latest_event_id: string;
  latest_server_seq: number | null;
  payload_json: string | null;
  deleted: number;
  updated_at: string;
}

interface RawAiRunRow {
  id: string;
  trigger: string;
  provider: AiProvider;
  status: AiRunStatus;
  started_at: string;
  finished_at: string | null;
  based_on_seq: number;
  produced_plan_revision: string | null;
  produced_coach_revision: string | null;
  error_message: string | null;
  summary: string | null;
}

export function resolveHubDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.LIFTLOG_HUB_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), 'Library', 'Application Support', 'liftlog-hub');
}

export function assertMetaKeyNotSecret(key: string): void {
  const issues = findSecretIssuesInPayload({ [key]: 'placeholder' }, 'hub_meta');
  if (issues.length > 0) {
    throw new SecretPayloadError(issues);
  }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function isTimestampStrictlyNewer(incoming: string, existing: string): boolean {
  const incomingMs = Date.parse(incoming);
  const existingMs = Date.parse(existing);
  if (Number.isFinite(incomingMs) && Number.isFinite(existingMs)) {
    return incomingMs > existingMs;
  }
  return incoming > existing;
}

function extractSortableKey(record: Record<string, unknown>, fallback: string): string {
  const dateISO = typeof record.dateISO === 'string' ? record.dateISO : '';
  const createdAt = typeof record.createdAt === 'string' ? record.createdAt : '';
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : '';
  return `${dateISO}|${createdAt}|${updatedAt}|${fallback}`;
}

export class HubDatabase {
  private readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly journalMode: string;

  constructor(options?: HubDatabaseOptions) {
    if (options?.dbPath) {
      this.dbPath = options.dbPath;
    } else {
      const dataDir = options?.dataDir ?? resolveHubDataDir();
      this.dbPath = path.join(dataDir, 'liftlog.db');
    }

    if (this.dbPath !== ':memory:') {
      const dir = path.dirname(this.dbPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }

    this.db = new DatabaseSync(this.dbPath);
    const modeRow = this.db.prepare('PRAGMA journal_mode = WAL').get() as
      | { journal_mode?: string }
      | undefined;
    this.journalMode = String(modeRow?.journal_mode ?? '').toLowerCase();
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hub_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_events (
        event_id TEXT PRIMARY KEY,
        server_seq INTEGER UNIQUE,
        device_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        payload_json TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        client_updated_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        pushed_to_relay INTEGER NOT NULL DEFAULT 1
      );

      CREATE INDEX IF NOT EXISTS idx_sync_events_entity
        ON sync_events (entity_type, entity_key, server_seq);

      CREATE INDEX IF NOT EXISTS idx_sync_events_unpushed
        ON sync_events (pushed_to_relay, received_at);

      CREATE TABLE IF NOT EXISTS entity_snapshots (
        entity_type TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        latest_event_id TEXT NOT NULL,
        latest_server_seq INTEGER,
        payload_json TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_key)
      );

      CREATE TABLE IF NOT EXISTS ai_runs (
        id TEXT PRIMARY KEY,
        trigger TEXT NOT NULL,
        provider TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        based_on_seq INTEGER NOT NULL,
        produced_plan_revision TEXT,
        produced_coach_revision TEXT,
        error_message TEXT,
        summary TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_ai_runs_started
        ON ai_runs (started_at DESC);

      CREATE TABLE IF NOT EXISTS chat_replies (
        user_message_id TEXT PRIMARY KEY,
        assistant_message_id TEXT NOT NULL,
        replied_at TEXT NOT NULL
      );
    `);
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction was already aborted
      }
      throw error;
    }
  }

  getMeta(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM hub_meta WHERE key = ?')
      .get(key) as { value?: string } | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    assertMetaKeyNotSecret(key);
    assertNoSecretKeysInPayload({ value }, `hub_meta.${key}`);
    this.db
      .prepare(
        `INSERT INTO hub_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM hub_meta WHERE key = ?').run(key);
  }

  getLastPulledSeq(): number {
    const raw = this.getMeta('last_pulled_seq');
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  setLastPulledSeq(seq: number): void {
    const normalized = Math.max(0, Math.floor(seq));
    this.setMeta('last_pulled_seq', String(normalized));
  }

  getRelayUrl(): string | null {
    const raw = this.getMeta('relay_url')?.trim();
    return raw ? raw : null;
  }

  setRelayUrl(url: string): void {
    this.setMeta('relay_url', url.trim().replace(/\/+$/, ''));
  }

  getHubDeviceId(): string {
    return this.getMeta('hub_device_id')?.trim() || DEFAULT_HUB_DEVICE_ID;
  }

  setHubDeviceId(deviceId: string): void {
    this.setMeta('hub_device_id', deviceId.trim());
  }

  getLastSyncAt(): string | null {
    return this.getMeta('last_sync_at');
  }

  setLastSyncAt(iso: string): void {
    this.setMeta('last_sync_at', iso);
  }

  getLastMorningAutoDateISO(): string | null {
    const raw = this.getMeta('last_morning_auto_date')?.trim() ?? '';
    const parsed = IsoDateSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  setLastMorningAutoDateISO(dateISO: string): void {
    const valid = IsoDateSchema.parse(dateISO.trim());
    this.setMeta('last_morning_auto_date', valid);
  }

  getAiConfig(): HubAiConfig {
    const rawProvider = this.getMeta('ai_provider');
    const parsedProvider = AiProviderSchema.safeParse(rawProvider);
    const provider: AiProvider = parsedProvider.success
      ? parsedProvider.data
      : DEFAULT_AI_PROVIDER;

    const rawModel = this.getMeta('ai_model')?.trim() ?? '';
    const model =
      rawModel.length > 0 && SAFE_MODEL_NAME_REGEX.test(rawModel)
        ? rawModel
        : null;

    let customCommand: string[] | null = null;
    const rawCmd = this.getMeta('ai_custom_command_json');
    if (rawCmd) {
      try {
        const parsed = JSON.parse(rawCmd) as unknown;
        if (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every(
            (item) =>
              typeof item === 'string' &&
              item.trim().length > 0 &&
              !CONTROL_CHAR_REGEX.test(item),
          )
        ) {
          customCommand = parsed;
        }
      } catch {
        customCommand = null;
      }
    }

    const rawAuto = this.getMeta('auto_ai_enabled');
    const autoAiEnabled = rawAuto === null ? true : rawAuto !== 'false';

    const rawDebounce = this.getMeta('debounce_ms');
    const parsedDebounce = rawDebounce !== null ? Number(rawDebounce) : NaN;
    const debounceMs =
      Number.isFinite(parsedDebounce) && parsedDebounce >= 0
        ? Math.floor(parsedDebounce)
        : DEFAULT_DEBOUNCE_MS;

    const rawMorningEnabled = this.getMeta('morning_auto_enabled');
    const morningAutoEnabled =
      rawMorningEnabled === null
        ? DEFAULT_MORNING_AUTO_ENABLED
        : rawMorningEnabled !== 'false';

    const rawMorningTime = this.getMeta('morning_time_hhmm')?.trim() ?? '';
    const morningTimeHHMM = TIME_HHMM_REGEX.test(rawMorningTime)
      ? rawMorningTime
      : DEFAULT_MORNING_TIME_HHMM;

    const rawMorningScope = this.getMeta('morning_scope');
    const parsedMorningScope = MorningAutoScopeSchema.safeParse(rawMorningScope);
    const morningScope: MorningAutoScope = parsedMorningScope.success
      ? parsedMorningScope.data
      : DEFAULT_MORNING_SCOPE;

    return {
      provider,
      model,
      customCommand,
      autoAiEnabled,
      debounceMs,
      morningAutoEnabled,
      morningTimeHHMM,
      morningScope,
    };
  }

  setAiConfig(update: Partial<HubAiConfig>): HubAiConfig {
    const current = this.getAiConfig();
    const nextProvider =
      update.provider !== undefined
        ? AiProviderSchema.parse(update.provider)
        : current.provider;
    const nextModel =
      update.model !== undefined
        ? update.model && update.model.trim().length > 0
          ? validateModelName(update.model)
          : null
        : current.model;
    const nextCustomCommand =
      update.customCommand !== undefined
        ? update.customCommand && update.customCommand.length > 0
          ? validateCustomCommand(update.customCommand)
          : null
        : current.customCommand;
    const nextAutoAiEnabled =
      update.autoAiEnabled !== undefined
        ? Boolean(update.autoAiEnabled)
        : current.autoAiEnabled;
    const nextDebounceMs =
      update.debounceMs !== undefined
        ? Math.max(0, Math.floor(update.debounceMs))
        : current.debounceMs;
    const nextMorningAutoEnabled =
      update.morningAutoEnabled !== undefined
        ? Boolean(update.morningAutoEnabled)
        : current.morningAutoEnabled;
    const nextMorningTimeHHMM =
      update.morningTimeHHMM !== undefined
        ? validateMorningTimeHHMM(update.morningTimeHHMM)
        : current.morningTimeHHMM;
    const nextMorningScope =
      update.morningScope !== undefined
        ? MorningAutoScopeSchema.parse(update.morningScope)
        : current.morningScope;

    if (
      nextProvider === 'custom' &&
      (!nextCustomCommand || nextCustomCommand.length === 0)
    ) {
      throw new Error('custom provider requires a non-empty customCommand array');
    }

    this.runInTransaction(() => {
      this.setMeta('ai_provider', nextProvider);
      if (nextModel) {
        this.setMeta('ai_model', nextModel);
      } else {
        this.deleteMeta('ai_model');
      }
      if (nextCustomCommand && nextCustomCommand.length > 0) {
        this.setMeta(
          'ai_custom_command_json',
          JSON.stringify(nextCustomCommand),
        );
      } else {
        this.deleteMeta('ai_custom_command_json');
      }
      this.setMeta('auto_ai_enabled', String(nextAutoAiEnabled));
      this.setMeta('debounce_ms', String(nextDebounceMs));
      this.setMeta('morning_auto_enabled', String(nextMorningAutoEnabled));
      this.setMeta('morning_time_hhmm', nextMorningTimeHHMM);
      this.setMeta('morning_scope', nextMorningScope);
    });

    return this.getAiConfig();
  }

  private upsertSnapshotIfNewer(params: {
    entityType: SyncEntityType;
    entityKey: string;
    eventId: string;
    serverSeq: number | null;
    payloadJson: string | null;
    deleted: number;
    updatedAt: string;
  }): void {
    const existing = this.db
      .prepare(
        `SELECT latest_event_id, latest_server_seq, updated_at
         FROM entity_snapshots
         WHERE entity_type = ? AND entity_key = ?`,
      )
      .get(params.entityType, params.entityKey) as
      | {
          latest_event_id: string;
          latest_server_seq: number | null;
          updated_at: string;
        }
      | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO entity_snapshots (
             entity_type, entity_key, latest_event_id, latest_server_seq,
             payload_json, deleted, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.entityType,
          params.entityKey,
          params.eventId,
          params.serverSeq,
          params.payloadJson,
          params.deleted,
          params.updatedAt,
        );
      return;
    }

    let shouldUpdate = false;
    if (params.eventId === existing.latest_event_id) {
      shouldUpdate = true;
    } else if (params.serverSeq !== null && existing.latest_server_seq !== null) {
      shouldUpdate = params.serverSeq >= existing.latest_server_seq;
    } else if (params.serverSeq === null) {
      // Local hub write supersedes previous snapshot immediately
      shouldUpdate = true;
    } else {
      // Incoming pulled event vs unpushed local snapshot: require strictly newer timestamp
      shouldUpdate = isTimestampStrictlyNewer(
        params.updatedAt,
        existing.updated_at,
      );
    }

    if (!shouldUpdate) return;

    this.db
      .prepare(
        `UPDATE entity_snapshots
         SET latest_event_id = ?,
             latest_server_seq = ?,
             payload_json = ?,
             deleted = ?,
             updated_at = ?
         WHERE entity_type = ? AND entity_key = ?`,
      )
      .run(
        params.eventId,
        params.serverSeq,
        params.payloadJson,
        params.deleted,
        params.updatedAt,
        params.entityType,
        params.entityKey,
      );
  }

  applyPulledEvents(events: readonly StoredSyncEvent[]): ApplyPulledEventsResult {
    return this.runInTransaction(() => {
      let insertedCount = 0;
      let duplicateCount = 0;
      let maxSeq = this.getLastPulledSeq();
      const insertedEvents: StoredSyncEvent[] = [];

      const findByIdStmt = this.db.prepare(
        `SELECT event_id, server_seq, pushed_to_relay
         FROM sync_events
         WHERE event_id = ?`,
      );
      const insertStmt = this.db.prepare(
        `INSERT INTO sync_events (
           event_id, server_seq, device_id, entity_type, entity_key,
           payload_json, deleted, client_updated_at, received_at, pushed_to_relay
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      );
      const markSyncedStmt = this.db.prepare(
        `UPDATE sync_events
         SET server_seq = ?, received_at = ?, pushed_to_relay = 1
         WHERE event_id = ?`,
      );

      for (const event of events) {
        assertNoSecretKeysInPayload(event.payload, `sync_event.${event.eventId}`);

        const payloadJson =
          event.payload === null ? null : JSON.stringify(event.payload);
        const deletedFlag = event.deleted ? 1 : 0;

        const existing = findByIdStmt.get(event.eventId) as
          | { event_id: string; server_seq: number | null; pushed_to_relay: number }
          | undefined;

        if (existing) {
          duplicateCount += 1;
          if (existing.server_seq === null || existing.pushed_to_relay === 0) {
            markSyncedStmt.run(event.serverSeq, event.receivedAt, event.eventId);
          }
        } else {
          insertStmt.run(
            event.eventId,
            event.serverSeq,
            event.deviceId,
            event.entityType,
            event.entityKey,
            payloadJson,
            deletedFlag,
            event.clientUpdatedAt,
            event.receivedAt,
          );
          insertedCount += 1;
          insertedEvents.push(event);
        }

        this.upsertSnapshotIfNewer({
          entityType: event.entityType,
          entityKey: event.entityKey,
          eventId: event.eventId,
          serverSeq: event.serverSeq,
          payloadJson,
          deleted: deletedFlag,
          updatedAt: event.clientUpdatedAt,
        });

        if (event.serverSeq > maxSeq) {
          maxSeq = event.serverSeq;
        }
      }

      if (maxSeq > this.getLastPulledSeq()) {
        this.setLastPulledSeq(maxSeq);
      }

      return {
        insertedCount,
        duplicateCount,
        maxSeq,
        insertedEvents,
      };
    });
  }

  recordLocalEvent(
    input: SyncEventInput,
    deviceId: string = this.getHubDeviceId(),
    nowIso: string = new Date().toISOString(),
  ): LocalSyncEventRecord {
    const validated = SyncEventInputSchema.parse(input);
    const payloadJson =
      validated.payload === null ? null : JSON.stringify(validated.payload);
    const deletedFlag = validated.deleted ? 1 : 0;

    return this.runInTransaction(() => {
      const existing = this.db
        .prepare(
          `SELECT event_id, server_seq, device_id, entity_type, entity_key,
                  payload_json, deleted, client_updated_at, received_at, pushed_to_relay
           FROM sync_events
           WHERE event_id = ?`,
        )
        .get(validated.eventId) as unknown as RawSyncEventRow | undefined;

      if (existing) {
        return this.mapSyncEventRow(existing);
      }

      this.db
        .prepare(
          `INSERT INTO sync_events (
             event_id, server_seq, device_id, entity_type, entity_key,
             payload_json, deleted, client_updated_at, received_at, pushed_to_relay
           )
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 0)`,
        )
        .run(
          validated.eventId,
          deviceId,
          validated.entityType,
          validated.entityKey,
          payloadJson,
          deletedFlag,
          validated.clientUpdatedAt,
          nowIso,
        );

      this.upsertSnapshotIfNewer({
        entityType: validated.entityType,
        entityKey: validated.entityKey,
        eventId: validated.eventId,
        serverSeq: null,
        payloadJson,
        deleted: deletedFlag,
        updatedAt: validated.clientUpdatedAt,
      });

      return {
        eventId: validated.eventId,
        serverSeq: null,
        deviceId,
        entityType: validated.entityType,
        entityKey: validated.entityKey,
        payload: validated.payload,
        deleted: Boolean(deletedFlag),
        clientUpdatedAt: validated.clientUpdatedAt,
        receivedAt: nowIso,
        pushedToRelay: false,
      };
    });
  }

  getUnpushedEvents(limit: number = 100): LocalSyncEventRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 500));
    const rows = this.db
      .prepare(
        `SELECT event_id, server_seq, device_id, entity_type, entity_key,
                payload_json, deleted, client_updated_at, received_at, pushed_to_relay
         FROM sync_events
         WHERE pushed_to_relay = 0
         ORDER BY rowid ASC
         LIMIT ?`,
      )
      .all(safeLimit) as unknown as RawSyncEventRow[];

    return rows.map((row) => this.mapSyncEventRow(row));
  }

  markEventsPushed(acks: readonly SyncPushAckEvent[]): number {
    if (acks.length === 0) return 0;

    return this.runInTransaction(() => {
      const updateEventStmt = this.db.prepare(
        `UPDATE sync_events
         SET server_seq = ?, pushed_to_relay = 1
         WHERE event_id = ?`,
      );
      const selectEventStmt = this.db.prepare(
        `SELECT event_id, server_seq, device_id, entity_type, entity_key,
                payload_json, deleted, client_updated_at, received_at, pushed_to_relay
         FROM sync_events
         WHERE event_id = ?`,
      );

      let updated = 0;
      for (const ack of acks) {
        const res = updateEventStmt.run(ack.serverSeq, ack.eventId);
        if (Number(res.changes) > 0) {
          updated += 1;
        }
        const row = selectEventStmt.get(ack.eventId) as unknown as
          | RawSyncEventRow
          | undefined;
        if (row) {
          this.upsertSnapshotIfNewer({
            entityType: row.entity_type,
            entityKey: row.entity_key,
            eventId: row.event_id,
            serverSeq: ack.serverSeq,
            payloadJson: row.payload_json,
            deleted: row.deleted,
            updatedAt: row.client_updated_at,
          });
        }
      }
      return updated;
    });
  }

  countPendingOutbound(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sync_events WHERE pushed_to_relay = 0`,
      )
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  countAllSyncEvents(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM sync_events`)
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  getSnapshot(
    entityType: SyncEntityType,
    entityKey: string,
  ): EntitySnapshotRecord | null {
    const row = this.db
      .prepare(
        `SELECT entity_type, entity_key, latest_event_id, latest_server_seq,
                payload_json, deleted, updated_at
         FROM entity_snapshots
         WHERE entity_type = ? AND entity_key = ?`,
      )
      .get(entityType, entityKey) as unknown as RawSnapshotRow | undefined;

    return row ? this.mapSnapshotRow(row) : null;
  }

  listSnapshots(
    entityType: SyncEntityType,
    options?: { includeDeleted?: boolean; limit?: number },
  ): EntitySnapshotRecord[] {
    const includeDeleted = options?.includeDeleted ?? false;
    const limit = Math.max(1, Math.min(options?.limit ?? 100, 500));

    const sql = includeDeleted
      ? `SELECT entity_type, entity_key, latest_event_id, latest_server_seq,
                payload_json, deleted, updated_at
         FROM entity_snapshots
         WHERE entity_type = ?
         ORDER BY updated_at DESC, entity_key DESC
         LIMIT ?`
      : `SELECT entity_type, entity_key, latest_event_id, latest_server_seq,
                payload_json, deleted, updated_at
         FROM entity_snapshots
         WHERE entity_type = ? AND deleted = 0
         ORDER BY updated_at DESC, entity_key DESC
         LIMIT ?`;

    const rows = this.db
      .prepare(sql)
      .all(entityType, limit) as unknown as RawSnapshotRow[];

    return rows.map((row) => this.mapSnapshotRow(row));
  }

  private getLatestNonDeletedPayload(
    entityType: SyncEntityType,
  ): Record<string, unknown> | null {
    const list = this.listSnapshots(entityType, {
      includeDeleted: false,
      limit: 1,
    });
    return list[0]?.payload ?? null;
  }

  private listRecentPayloads(
    entityType: SyncEntityType,
    limit: number = 30,
  ): Array<Record<string, unknown>> {
    const rows = this.listSnapshots(entityType, {
      includeDeleted: false,
      limit: Math.max(limit * 2, 60),
    });

    return rows
      .filter((row) => row.payload !== null)
      .sort((a, b) => {
        const keyA = extractSortableKey(a.payload!, a.updatedAt);
        const keyB = extractSortableKey(b.payload!, b.updatedAt);
        return keyB.localeCompare(keyA);
      })
      .slice(0, limit)
      .map((row) => row.payload!);
  }

  getOverviewSnapshot(options?: { recentLimit?: number }): HubOverviewSnapshot {
    const limit = options?.recentLimit ?? 30;
    return {
      profile: this.getLatestNonDeletedPayload('profile_snapshot'),
      activeCycle: this.getLatestNonDeletedPayload('active_cycle'),
      aiPlan: this.getLatestNonDeletedPayload('ai_plan'),
      aiCoach: this.getLatestNonDeletedPayload('ai_coach'),
      workouts: this.listRecentPayloads('workout_session', limit),
      f45Sessions: this.listRecentPayloads('f45_session', limit),
      ptSessions: this.listRecentPayloads('pt_session', limit),
      recoveryChecks: this.listRecentPayloads('recovery_check', limit),
      dietLogs: this.listRecentPayloads('diet_log', limit),
      bodyCheckIns: this.listRecentPayloads('body_checkin', limit),
      coachRequests: this.listRecentPayloads('coach_request', limit),
      lastPulledSeq: this.getLastPulledSeq(),
    };
  }

  private mapSnapshotsByKey(
    entityType: SyncEntityType,
    limit: number = 200,
  ): Record<string, Record<string, unknown>> {
    const rows = this.listSnapshots(entityType, {
      includeDeleted: false,
      limit,
    });
    const out: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      if (row.payload !== null) {
        out[row.entityKey] = row.payload;
      }
    }
    return out;
  }

  listChatMessages(limit: number = 50): Array<Record<string, unknown>> {
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), 200));
    const rows = this.listSnapshots('chat_message', {
      includeDeleted: false,
      limit: 500,
    });

    const messages = rows
      .filter((row) => row.payload !== null)
      .map((row) => ({
        entityKey: row.entityKey,
        updatedAt: row.updatedAt,
        payload: row.payload!,
      }))
      .sort((a, b) => {
        const createdA =
          typeof a.payload.createdAt === 'string'
            ? a.payload.createdAt
            : a.updatedAt;
        const createdB =
          typeof b.payload.createdAt === 'string'
            ? b.payload.createdAt
            : b.updatedAt;
        const cmp = createdA.localeCompare(createdB);
        if (cmp !== 0) return cmp;
        const idA =
          typeof a.payload.messageId === 'string'
            ? a.payload.messageId
            : a.entityKey;
        const idB =
          typeof b.payload.messageId === 'string'
            ? b.payload.messageId
            : b.entityKey;
        if (b.payload.inReplyToMessageId === idA) return -1;
        if (a.payload.inReplyToMessageId === idB) return 1;
        const roleRank = (role: unknown) =>
          role === 'user' ? 0 : role === 'assistant' ? 1 : 2;
        const roleCmp = roleRank(a.payload.role) - roleRank(b.payload.role);
        if (roleCmp !== 0) return roleCmp;
        return idA.localeCompare(idB);
      });

    return messages.slice(-safeLimit).map((item) => item.payload);
  }

  recordChatReply(
    userMessageId: string,
    assistantMessageId: string,
    repliedAt: string = new Date().toISOString(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO chat_replies (user_message_id, assistant_message_id, replied_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_message_id) DO UPDATE SET
           assistant_message_id = excluded.assistant_message_id,
           replied_at = excluded.replied_at`,
      )
      .run(userMessageId, assistantMessageId, repliedAt);
  }

  findChatReply(
    userMessageId: string,
  ): { assistantMessageId: string; repliedAt: string } | null {
    const row = this.db
      .prepare(
        `SELECT assistant_message_id, replied_at
         FROM chat_replies
         WHERE user_message_id = ?`,
      )
      .get(userMessageId) as
      | { assistant_message_id?: string; replied_at?: string }
      | undefined;

    if (
      typeof row?.assistant_message_id === 'string' &&
      typeof row?.replied_at === 'string'
    ) {
      return {
        assistantMessageId: row.assistant_message_id,
        repliedAt: row.replied_at,
      };
    }

    // Fallback: inspect materialized assistant chat_message snapshots for inReplyToMessageId
    const snapshots = this.listSnapshots('chat_message', {
      includeDeleted: false,
      limit: 500,
    });
    for (const snap of snapshots) {
      const payload = snap.payload;
      if (
        payload &&
        payload.role === 'assistant' &&
        payload.inReplyToMessageId === userMessageId
      ) {
        const assistantMessageId =
          typeof payload.messageId === 'string'
            ? payload.messageId
            : snap.entityKey;
        const repliedAt =
          typeof payload.createdAt === 'string'
            ? payload.createdAt
            : snap.updatedAt;
        return { assistantMessageId, repliedAt };
      }
    }

    return null;
  }

  hasRepliedToChatMessage(userMessageId: string): boolean {
    return this.findChatReply(userMessageId) !== null;
  }

  listDynamicFormSchemas(limit: number = 100): Array<Record<string, unknown>> {
    return this.listSnapshots('dynamic_form_schema', {
      includeDeleted: false,
      limit,
    })
      .filter((row) => row.payload !== null)
      .map((row) => row.payload!);
  }

  listRecentDynamicRecords(
    limit: number = 100,
  ): Array<Record<string, unknown>> {
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), 300));
    const rows = this.listSnapshots('dynamic_record', {
      includeDeleted: false,
      limit: Math.max(safeLimit * 2, 120),
    });

    return rows
      .filter((row) => row.payload !== null)
      .sort((a, b) => {
        const dateA =
          typeof a.payload!.dateISO === 'string' ? a.payload!.dateISO : '';
        const dateB =
          typeof b.payload!.dateISO === 'string' ? b.payload!.dateISO : '';
        const dateCmp = dateB.localeCompare(dateA);
        if (dateCmp !== 0) return dateCmp;
        const recA =
          typeof a.payload!.recordedAt === 'string'
            ? a.payload!.recordedAt
            : a.updatedAt;
        const recB =
          typeof b.payload!.recordedAt === 'string'
            ? b.payload!.recordedAt
            : b.updatedAt;
        return recB.localeCompare(recA);
      })
      .slice(0, safeLimit)
      .map((row) => row.payload!);
  }

  listCoachMemories(options?: {
    includeArchived?: boolean;
    limit?: number;
  }): CoachMemoryItem[] {
    const includeArchived = options?.includeArchived ?? false;
    const limit = Math.max(1, Math.min(Math.floor(options?.limit ?? 100), 200));
    const rows = this.listSnapshots('coach_memory', {
      includeDeleted: false,
      limit: 300,
    });

    const parsed: CoachMemoryItem[] = [];
    for (const row of rows) {
      if (!row.payload) continue;
      const result = CoachMemoryItemSchema.safeParse(row.payload);
      if (!result.success) continue;
      if (!includeArchived && result.data.archived) continue;
      parsed.push(result.data);
    }

    return parsed
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, limit);
  }

  getChatSessionSummary(): ChatSessionSummary | null {
    const snap = this.getSnapshot('chat_session_summary', 'current');
    if (!snap || snap.deleted || !snap.payload) return null;
    const parsed = ChatSessionSummarySchema.safeParse(snap.payload);
    return parsed.success ? parsed.data : null;
  }

  listDailyMealTimelines(limit: number = 60): Array<Record<string, unknown>> {
    return this.listRecentPayloads('daily_meal_timeline', limit);
  }

  getV3StateSnapshot(options?: { recentLimit?: number }): HubV3StateSnapshot {
    const recentLimit = options?.recentLimit ?? 50;
    const allMemoryRows = this.listSnapshots('coach_memory', {
      includeDeleted: true,
      limit: 300,
    });
    const activeMemories: CoachMemoryItem[] = [];
    const archivedMemories: CoachMemoryItem[] = [];
    const deletedCoachMemories: Array<{ memoryId: string; deletedAt: string }> =
      [];

    for (const row of allMemoryRows) {
      if (row.deleted) {
        deletedCoachMemories.push({
          memoryId: row.entityKey,
          deletedAt: row.updatedAt,
        });
        continue;
      }
      if (!row.payload) continue;
      const parsed = CoachMemoryItemSchema.safeParse(row.payload);
      if (!parsed.success) continue;
      if (parsed.data.archived) {
        archivedMemories.push(parsed.data);
      } else {
        activeMemories.push(parsed.data);
      }
    }

    const sortMemories = (a: CoachMemoryItem, b: CoachMemoryItem) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    };

    const coachMemories = activeMemories.sort(sortMemories).slice(0, 100);
    const archivedCoachMemories = archivedMemories
      .sort(sortMemories)
      .slice(0, 100);

    const allWorkoutRows = this.listSnapshots('workout_session', {
      includeDeleted: true,
      limit: 200,
    });
    const activeWorkouts: Array<{
      payload: Record<string, unknown>;
      updatedAt: string;
    }> = [];
    const deletedWorkoutSessions: Array<{
      sessionId: string;
      deletedAt: string;
    }> = [];
    for (const row of allWorkoutRows) {
      if (row.deleted) {
        deletedWorkoutSessions.push({
          sessionId: row.entityKey,
          deletedAt: row.updatedAt,
        });
        continue;
      }
      if (!row.payload) continue;
      activeWorkouts.push({
        payload:
          typeof row.payload.updatedAt === 'string'
            ? row.payload
            : { ...row.payload, updatedAt: row.updatedAt },
        updatedAt: row.updatedAt,
      });
    }
    const workoutSessions = activeWorkouts
      .sort((a, b) =>
        extractSortableKey(b.payload, b.updatedAt).localeCompare(
          extractSortableKey(a.payload, a.updatedAt),
        ),
      )
      .slice(0, Math.max(recentLimit, 60))
      .map((entry) => entry.payload);

    return {
      dailyWorkoutPlans: this.mapSnapshotsByKey('daily_workout_plan', 60),
      dailyMealTimelines: this.mapSnapshotsByKey('daily_meal_timeline', 60),
      dietProfile: this.getLatestNonDeletedPayload('diet_profile'),
      a2uiSurfaces: this.mapSnapshotsByKey('a2ui_surface', 50),
      dynamicFormSchemas: this.mapSnapshotsByKey('dynamic_form_schema', 100),
      recentDynamicRecords: this.listRecentDynamicRecords(recentLimit),
      workoutSessions,
      deletedWorkoutSessions: deletedWorkoutSessions.slice(0, 200),
      coachMemories,
      archivedCoachMemories,
      deletedCoachMemories: deletedCoachMemories.slice(0, 200),
      chatSessionSummary: this.getChatSessionSummary(),
      lastPulledSeq: this.getLastPulledSeq(),
    };
  }

  createAiRun(input: {
    id: string;
    trigger: string;
    provider: AiProvider;
    startedAt: string;
    basedOnSeq: number;
  }): AiRunRecord {
    this.db
      .prepare(
        `INSERT INTO ai_runs (
           id, trigger, provider, status, started_at, finished_at,
           based_on_seq, produced_plan_revision, produced_coach_revision,
           error_message, summary
         )
         VALUES (?, ?, ?, 'running', ?, NULL, ?, NULL, NULL, NULL, NULL)`,
      )
      .run(
        input.id,
        input.trigger,
        input.provider,
        input.startedAt,
        input.basedOnSeq,
      );

    return {
      id: input.id,
      trigger: input.trigger,
      provider: input.provider,
      status: 'running',
      startedAt: input.startedAt,
      finishedAt: null,
      basedOnSeq: input.basedOnSeq,
      producedPlanRevision: null,
      producedCoachRevision: null,
      errorMessage: null,
      summary: null,
    };
  }

  completeAiRun(
    id: string,
    result: {
      finishedAt: string;
      producedPlanRevision: string;
      producedCoachRevision: string;
      summary: string;
    },
  ): AiRunRecord | null {
    this.db
      .prepare(
        `UPDATE ai_runs
         SET status = 'succeeded',
             finished_at = ?,
             produced_plan_revision = ?,
             produced_coach_revision = ?,
             error_message = NULL,
             summary = ?
         WHERE id = ?`,
      )
      .run(
        result.finishedAt,
        result.producedPlanRevision,
        result.producedCoachRevision,
        result.summary,
        id,
      );

    return this.getAiRunById(id);
  }

  failAiRun(
    id: string,
    result: {
      finishedAt: string;
      errorMessage: string;
    },
  ): AiRunRecord | null {
    const safeErrorMessage = redactSecrets(result.errorMessage);
    this.db
      .prepare(
        `UPDATE ai_runs
         SET status = 'failed',
             finished_at = ?,
             error_message = ?
         WHERE id = ?`,
      )
      .run(result.finishedAt, safeErrorMessage, id);

    return this.getAiRunById(id);
  }

  recoverInterruptedRuns(nowIso: string = new Date().toISOString()): number {
    const res = this.db
      .prepare(
        `UPDATE ai_runs
         SET status = 'failed',
             finished_at = ?,
             error_message = 'Interrupted by hub restart'
         WHERE status = 'running'`,
      )
      .run(nowIso);
    return Number(res.changes);
  }

  getAiRunById(id: string): AiRunRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, trigger, provider, status, started_at, finished_at,
                based_on_seq, produced_plan_revision, produced_coach_revision,
                error_message, summary
         FROM ai_runs
         WHERE id = ?`,
      )
      .get(id) as unknown as RawAiRunRow | undefined;

    return row ? this.mapAiRunRow(row) : null;
  }

  getActiveAiRun(): AiRunRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, trigger, provider, status, started_at, finished_at,
                based_on_seq, produced_plan_revision, produced_coach_revision,
                error_message, summary
         FROM ai_runs
         WHERE status = 'running'
         ORDER BY started_at DESC
         LIMIT 1`,
      )
      .get() as unknown as RawAiRunRow | undefined;

    return row ? this.mapAiRunRow(row) : null;
  }

  getLastAiRun(): AiRunRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, trigger, provider, status, started_at, finished_at,
                based_on_seq, produced_plan_revision, produced_coach_revision,
                error_message, summary
         FROM ai_runs
         ORDER BY started_at DESC
         LIMIT 1`,
      )
      .get() as unknown as RawAiRunRow | undefined;

    return row ? this.mapAiRunRow(row) : null;
  }

  listAiRuns(limit: number = 20): AiRunRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(
        `SELECT id, trigger, provider, status, started_at, finished_at,
                based_on_seq, produced_plan_revision, produced_coach_revision,
                error_message, summary
         FROM ai_runs
         ORDER BY started_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(safeLimit) as unknown as RawAiRunRow[];

    return rows.map((row) => this.mapAiRunRow(row));
  }

  private mapSyncEventRow(row: RawSyncEventRow): LocalSyncEventRecord {
    return {
      eventId: row.event_id,
      serverSeq: row.server_seq === null ? null : Number(row.server_seq),
      deviceId: row.device_id,
      entityType: row.entity_type,
      entityKey: row.entity_key,
      payload: parseJsonObject(row.payload_json),
      deleted: Boolean(row.deleted),
      clientUpdatedAt: row.client_updated_at,
      receivedAt: row.received_at,
      pushedToRelay: Boolean(row.pushed_to_relay),
    };
  }

  private mapSnapshotRow(row: RawSnapshotRow): EntitySnapshotRecord {
    return {
      entityType: row.entity_type,
      entityKey: row.entity_key,
      latestEventId: row.latest_event_id,
      latestServerSeq:
        row.latest_server_seq === null ? null : Number(row.latest_server_seq),
      payload: parseJsonObject(row.payload_json),
      deleted: Boolean(row.deleted),
      updatedAt: row.updated_at,
    };
  }

  private mapAiRunRow(row: RawAiRunRow): AiRunRecord {
    return {
      id: row.id,
      trigger: row.trigger,
      provider: row.provider,
      status: row.status,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      basedOnSeq: Number(row.based_on_seq),
      producedPlanRevision: row.produced_plan_revision,
      producedCoachRevision: row.produced_coach_revision,
      errorMessage: row.error_message,
      summary: row.summary,
    };
  }

  close(): void {
    this.db.close();
  }
}

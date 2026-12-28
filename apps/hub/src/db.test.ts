import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SecretPayloadError, type StoredSyncEvent } from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { FileCredentialsStore } from './credentials';
import { HubDatabase } from './db';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftlog-hub-db-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('HubDatabase (SQLite WAL)', () => {
  it('enables WAL mode on disk, persists across reopens, and keeps eventId idempotent', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'liftlog.db');

    const db1 = new HubDatabase({ dbPath });
    expect(db1.journalMode).toBe('wal');

    const pulledBatch: StoredSyncEvent[] = [
      {
        serverSeq: 1,
        eventId: 'evt_workout_001',
        deviceId: 'pixel-9',
        entityType: 'workout_session',
        entityKey: '2026-04-10:mon',
        payload: {
          id: 'w1',
          dateISO: '2026-04-10',
          dayKey: 'mon',
          title: '상체 스트렝스',
        },
        deleted: false,
        clientUpdatedAt: '2026-04-10T09:00:00.000Z',
        receivedAt: '2026-04-10T09:00:05.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_workout_002',
        deviceId: 'pixel-9',
        entityType: 'workout_session',
        entityKey: '2026-04-10:mon',
        payload: {
          id: 'w1',
          dateISO: '2026-04-10',
          dayKey: 'mon',
          title: '상체 스트렝스 (수정)',
        },
        deleted: false,
        clientUpdatedAt: '2026-04-10T09:30:00.000Z',
        receivedAt: '2026-04-10T09:30:05.000Z',
      },
    ];

    const firstApply = db1.applyPulledEvents(pulledBatch);
    expect(firstApply.insertedCount).toBe(2);
    expect(firstApply.duplicateCount).toBe(0);
    expect(firstApply.maxSeq).toBe(2);
    expect(db1.getLastPulledSeq()).toBe(2);

    // Re-applying identical events is 100% idempotent
    const secondApply = db1.applyPulledEvents(pulledBatch);
    expect(secondApply.insertedCount).toBe(0);
    expect(secondApply.duplicateCount).toBe(2);
    expect(db1.countAllSyncEvents()).toBe(2);

    const snap = db1.getSnapshot('workout_session', '2026-04-10:mon');
    expect(snap?.latestEventId).toBe('evt_workout_002');
    expect(snap?.latestServerSeq).toBe(2);
    expect(snap?.payload?.title).toBe('상체 스트렝스 (수정)');

    db1.close();

    // Reopen from disk to prove WAL persistence
    const db2 = new HubDatabase({ dbPath });
    expect(db2.getLastPulledSeq()).toBe(2);
    expect(db2.countAllSyncEvents()).toBe(2);
    expect(db2.getOverviewSnapshot().workouts).toHaveLength(1);
    expect(db2.getOverviewSnapshot().workouts[0]?.title).toBe(
      '상체 스트렝스 (수정)',
    );
    db2.close();
  });

  it('tracks unpushed local events and updates snapshots when deleted or pushed', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });

    const local = db.recordLocalEvent({
      eventId: 'evt_ai_plan_local_01',
      entityType: 'ai_plan',
      entityKey: 'current',
      payload: {
        schemaVersion: 1,
        revision: 'rev-1',
        summary: '정상 진행해요',
      },
      clientUpdatedAt: '2026-04-11T08:00:00.000Z',
    });

    expect(local.pushedToRelay).toBe(false);
    expect(local.serverSeq).toBeNull();
    expect(db.countPendingOutbound()).toBe(1);
    expect(db.getOverviewSnapshot().aiPlan?.revision).toBe('rev-1');

    const updated = db.markEventsPushed([
      { eventId: 'evt_ai_plan_local_01', serverSeq: 12, duplicate: false },
    ]);
    expect(updated).toBe(1);
    expect(db.countPendingOutbound()).toBe(0);
    expect(db.getSnapshot('ai_plan', 'current')?.latestServerSeq).toBe(12);

    // Tombstone hides entity from overview
    db.applyPulledEvents([
      {
        serverSeq: 13,
        eventId: 'evt_ai_plan_delete_01',
        deviceId: 'hub-primary',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: null,
        deleted: true,
        clientUpdatedAt: '2026-04-11T09:00:00.000Z',
        receivedAt: '2026-04-11T09:00:01.000Z',
      },
    ]);
    expect(db.getOverviewSnapshot().aiPlan).toBeNull();

    db.close();
  });

  it('blocks storing secrets in hub_meta and isolates credentials in a 0600 file', () => {
    const dir = makeTempDir();
    const db = new HubDatabase({ dbPath: path.join(dir, 'liftlog.db') });

    expect(() => db.setMeta('deviceToken', 'some-value')).toThrow(
      SecretPayloadError,
    );
    expect(() => db.setMeta('bootstrap_secret', 'some-value')).toThrow(
      SecretPayloadError,
    );
    expect(() =>
      db.setMeta('relay_url', 'github_pat_1234567890abcdef'),
    ).toThrow(SecretPayloadError);

    // Provider defaults to agy and rejects claude
    expect(db.getAiConfig().provider).toBe('agy');
    expect(() =>
      db.setAiConfig({ provider: 'claude' as unknown as 'agy' }),
    ).toThrow();

    const credPath = path.join(dir, 'credentials.json');
    const store = new FileCredentialsStore({
      filePath: credPath,
      allowEnvOverride: false,
    });
    store.setDeviceToken('tok_hub_secret_1234567890');
    store.setBootstrapSecret('boot_secret_1234567890');

    expect(store.getDeviceToken()).toBe('tok_hub_secret_1234567890');
    expect(store.getBootstrapSecret()).toBe('boot_secret_1234567890');

    const stat = fs.statSync(credPath);
    expect(stat.mode & 0o777).toBe(0o600);

    // Env override takes precedence without modifying disk
    const envStore = new FileCredentialsStore({
      filePath: credPath,
      allowEnvOverride: true,
      env: {
        LIFTLOG_RELAY_DEVICE_TOKEN: 'env_tok_override_999',
      },
    });
    expect(envStore.getDeviceToken()).toBe('env_tok_override_999');

    db.close();
  });

  it('recovers stale running ai_runs rows on restart', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.createAiRun({
      id: 'airun_stale',
      trigger: 'manual',
      provider: 'agy',
      startedAt: '2026-04-10T10:00:00.000Z',
      basedOnSeq: 5,
    });

    expect(db.getActiveAiRun()?.id).toBe('airun_stale');
    const recovered = db.recoverInterruptedRuns('2026-04-10T10:05:00.000Z');
    expect(recovered).toBe(1);
    expect(db.getActiveAiRun()).toBeNull();
    expect(db.getLastAiRun()?.status).toBe('failed');
    expect(db.getLastAiRun()?.errorMessage).toContain('Interrupted');

    db.close();
  });

  it('redacts secrets in failAiRun and validates model/customCommand strictly (M1, M2)', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });

    // M2: reject leading-hyphen model and control chars in customCommand
    expect(() => db.setAiConfig({ model: '--yolo' })).toThrow();
    expect(() => db.setAiConfig({ model: '-m bad' })).toThrow();
    expect(() =>
      db.setAiConfig({
        provider: 'custom',
        customCommand: ['node', 'script\x00.mjs'],
      }),
    ).toThrow();
    expect(() =>
      db.setAiConfig({
        provider: 'custom',
        customCommand: ['node', 'bad\narg'],
      }),
    ).toThrow();

    const validCfg = db.setAiConfig({ model: 'gemini-2.5-pro' });
    expect(validCfg.model).toBe('gemini-2.5-pro');

    // M1: redact secret patterns in ai_runs.error_message
    db.createAiRun({
      id: 'airun_secret_err',
      trigger: 'manual',
      provider: 'agy',
      startedAt: '2026-04-10T10:00:00.000Z',
      basedOnSeq: 1,
    });
    const failed = db.failAiRun('airun_secret_err', {
      finishedAt: '2026-04-10T10:00:05.000Z',
      errorMessage:
        'Auth failed: Bearer abcdef1234567890 sk-secret1234567890 github_pat_1234567890abcdef ghp_1234567890abcdef',
    });
    expect(failed?.errorMessage).not.toContain('abcdef1234567890');
    expect(failed?.errorMessage).not.toContain('sk-secret1234567890');
    expect(failed?.errorMessage).not.toContain('github_pat_1234567890abcdef');
    expect(failed?.errorMessage).not.toContain('ghp_1234567890abcdef');
    expect(failed?.errorMessage).toContain('[REDACTED]');

    db.close();
  });

  it('preserves unpushed local snapshot on equal-timestamp pull and updates snapshot via markEventsPushed (M3)', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const sameTs = '2026-04-14T10:00:00.000Z';

    db.recordLocalEvent({
      eventId: 'evt_local_plan_same_ts',
      entityType: 'ai_plan',
      entityKey: 'current',
      payload: { schemaVersion: 1, revision: 'local-rev' },
      clientUpdatedAt: sameTs,
    });

    // Pulled event with identical timestamp must NOT clobber unpushed local snapshot
    db.applyPulledEvents([
      {
        serverSeq: 5,
        eventId: 'evt_remote_plan_same_ts',
        deviceId: 'other-hub',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: { schemaVersion: 1, revision: 'remote-same-ts' },
        deleted: false,
        clientUpdatedAt: sameTs,
        receivedAt: '2026-04-14T10:00:01.000Z',
      },
    ]);

    expect(db.getSnapshot('ai_plan', 'current')?.latestEventId).toBe(
      'evt_local_plan_same_ts',
    );
    expect(db.getSnapshot('ai_plan', 'current')?.payload?.revision).toBe(
      'local-rev',
    );

    // Different timezone offset representing the exact same instant must NOT overwrite local snapshot
    db.applyPulledEvents([
      {
        serverSeq: 55,
        eventId: 'evt_remote_plan_same_instant_kst',
        deviceId: 'other-hub',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: { schemaVersion: 1, revision: 'remote-same-instant-kst' },
        deleted: false,
        clientUpdatedAt: '2026-04-14T19:00:00.000+09:00',
        receivedAt: '2026-04-14T10:00:02.000Z',
      },
    ]);
    expect(db.getSnapshot('ai_plan', 'current')?.latestEventId).toBe(
      'evt_local_plan_same_ts',
    );

    // Strictly newer pulled event supersedes unpushed local snapshot
    db.applyPulledEvents([
      {
        serverSeq: 6,
        eventId: 'evt_remote_plan_newer',
        deviceId: 'other-hub',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: { schemaVersion: 1, revision: 'remote-newer' },
        deleted: false,
        clientUpdatedAt: '2026-04-14T10:05:00.000Z',
        receivedAt: '2026-04-14T10:05:01.000Z',
      },
    ]);
    expect(db.getSnapshot('ai_plan', 'current')?.latestEventId).toBe(
      'evt_remote_plan_newer',
    );

    // When local event is pushed and receives a higher serverSeq (10 > 6),
    // markEventsPushed reconciles entity_snapshots via upsertSnapshotIfNewer
    db.markEventsPushed([
      {
        eventId: 'evt_local_plan_same_ts',
        serverSeq: 10,
        duplicate: false,
      },
    ]);
    const reconciled = db.getSnapshot('ai_plan', 'current');
    expect(reconciled?.latestEventId).toBe('evt_local_plan_same_ts');
    expect(reconciled?.latestServerSeq).toBe(10);
    expect(reconciled?.payload?.revision).toBe('local-rev');

    db.close();
  });
});

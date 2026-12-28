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
});

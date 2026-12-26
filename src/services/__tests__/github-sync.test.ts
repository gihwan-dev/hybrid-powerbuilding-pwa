import { describe, expect, it, vi } from 'vitest';
import {
  createGitHubSyncClient,
  decodeBase64ToUtf8,
  encodeUtf8ToBase64,
  GitHubSyncError,
} from '../github-sync-client';
import {
  clearGitHubSyncConfig,
  getOrCreateDeviceId,
  loadGitHubSyncConfig,
  saveGitHubSyncConfig,
  type GitHubSyncConfig,
} from '../github-sync-storage';
import { createSyncManager } from '../sync-manager';
import {
  AI_PLAN_PATH,
  buildDailyLogPath,
  buildDailySyncLogPayload,
  buildProfileSnapshotPath,
  buildProfileSnapshotPayload,
  DailySyncLogFileSchema,
  ProfileSnapshotFileSchema,
} from '../sync-payloads';
import { createWorkoutStore } from '../../store/workout-store';

function createMemoryStorage(initial?: Record<string, string>): Storage {
  const map = new Map<string, string>(
    initial ? Object.entries(initial) : [],
  );
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const SAMPLE_CONFIG: GitHubSyncConfig = {
  owner: 'sample-user',
  repo: 'liftlog-data',
  branch: 'main',
  token: 'github_pat_fake_test_secret_value_12345',
};

describe('GitHub sync client, payloads, and sync manager', () => {
  it('round-trips Korean UTF-8 JSON through base64 including GitHub line-wrapped responses', () => {
    const original = JSON.stringify({
      title: '금요일 하체 A',
      exercise: '백 스쿼트 (탑세트)',
      note: '허리 컨디션 양호, 다음 주 2.5kg 증량 고려',
    });

    const encoded = encodeUtf8ToBase64(original);
    // GitHub Contents API wraps base64 strings with newlines every 60 chars
    const wrapped = encoded.replace(/(.{60})/g, '$1\n');
    const decoded = decodeBase64ToUtf8(wrapped);

    expect(decoded).toBe(original);
    expect(JSON.parse(decoded)).toEqual({
      title: '금요일 하체 A',
      exercise: '백 스쿼트 (탑세트)',
      note: '허리 컨디션 양호, 다음 주 2.5kg 증량 고려',
    });
  });

  it('creates a new file with PUT without sha when GET returns 404', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: { sha: 'sha_new_001' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const client = createGitHubSyncClient(fetchMock);
    const result = await client.writeJsonFile(
      SAMPLE_CONFIG,
      'logs/2026-12-26.dev_abc123.json',
      { hello: '한글 로그' },
      'sync(logs): 2026-12-26',
    );

    expect(result).toEqual({ sha: 'sha_new_001', attempts: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const putCall = fetchMock.mock.calls[1];
    expect(putCall?.[1]?.method).toBe('PUT');
    const putBody = JSON.parse(String(putCall?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect(putBody.sha).toBeUndefined();
    expect(putBody.branch).toBe('main');
    expect(decodeBase64ToUtf8(String(putBody.content))).toContain('한글 로그');
  });

  it('updates an existing file with PUT including current sha', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 'sha_existing_111' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: { sha: 'sha_updated_222' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const client = createGitHubSyncClient(fetchMock);
    const result = await client.writeJsonFile(
      SAMPLE_CONFIG,
      'state/profile.dev_abc123.json',
      { schemaVersion: 1 },
      'sync(profile)',
    );

    expect(result).toEqual({ sha: 'sha_updated_222', attempts: 1 });
    const putBody = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(putBody.sha).toBe('sha_existing_111');
  });

  it('retries up to 2 times on 409 Conflict by refreshing sha and succeeds on 3rd attempt', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // Attempt 1: GET sha_1 -> PUT 409
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 'sha_1' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
      // Attempt 2: GET sha_2 -> PUT 409
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 'sha_2' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
      // Attempt 3: GET sha_3 -> PUT 200
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 'sha_3' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: { sha: 'sha_4' } }), {
          status: 200,
        }),
      );

    const client = createGitHubSyncClient(fetchMock);
    const result = await client.writeJsonFile(
      SAMPLE_CONFIG,
      'logs/2026-12-26.dev_abc123.json',
      { ok: true },
      'sync',
    );

    expect(result).toEqual({ sha: 'sha_4', attempts: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const lastPutBody = JSON.parse(
      String(fetchMock.mock.calls[5]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(lastPutBody.sha).toBe('sha_3');
  });

  it('fails cleanly after exhausting 2 conflict retries and never leaks PAT in error messages', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 's1' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 's2' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha: 's3' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }));

    const client = createGitHubSyncClient(fetchMock);
    let caught: unknown;
    try {
      await client.writeJsonFile(
        SAMPLE_CONFIG,
        'logs/2026-12-26.dev_abc123.json',
        { ok: true },
        'sync',
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GitHubSyncError);
    expect((caught as GitHubSyncError).status).toBe(409);
    expect((caught as GitHubSyncError).message).not.toContain(
      SAMPLE_CONFIG.token,
    );
  });

  it('treats 404 on ai/plan.json as normal not_found state instead of an error', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }));

    const client = createGitHubSyncClient(fetchMock);
    const result = await client.readAiPlan(SAMPLE_CONFIG);

    expect(result).toEqual({ status: 'not_found', plan: null });
    expect(fetchMock.mock.calls[0]?.[0]).toContain(
      `/contents/${AI_PLAN_PATH}?ref=main`,
    );
  });

  it('excludes GitHub PAT and Gemini API key from synced daily logs and profile snapshots', () => {
    const storage = createMemoryStorage();
    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    const deviceId = getOrCreateDeviceId(storage);

    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();
    store.getState().updateSettings({ geminiApiKey: 'AIzaSecretLocalOnlyKey' });
    store.getState().logF45Session({
      dateISO: '2026-12-26',
      classTitle: 'HIIT 인터벌',
      rpe: 8,
      lowerBodyImpact: 'medium',
      note: '하체 피로 약간 있음',
    });
    store.getState().toggleMealDone('2026-12-26', 'm1');

    const dailyPayload = buildDailySyncLogPayload(
      store.getState(),
      '2026-12-26',
      deviceId,
      '2026-12-26T06:00:00.000Z',
    );
    const profilePayload = buildProfileSnapshotPayload(
      store.getState(),
      deviceId,
      '2026-12-26T06:00:00.000Z',
    );

    expect(DailySyncLogFileSchema.safeParse(dailyPayload).success).toBe(true);
    expect(ProfileSnapshotFileSchema.safeParse(profilePayload).success).toBe(
      true,
    );

    const serializedDaily = JSON.stringify(dailyPayload);
    const serializedProfile = JSON.stringify(profilePayload);

    expect(serializedDaily).not.toContain(SAMPLE_CONFIG.token);
    expect(serializedDaily).not.toContain('AIzaSecretLocalOnlyKey');
    expect(serializedProfile).not.toContain(SAMPLE_CONFIG.token);
    expect(serializedProfile).not.toContain('AIzaSecretLocalOnlyKey');
    expect(serializedProfile).not.toContain('geminiApiKey');
    expect(serializedProfile).not.toContain('githubSync');
    expect(buildDailyLogPath('2026-12-26', deviceId)).toBe(
      `logs/2026-12-26.${deviceId}.json`,
    );
    expect(buildProfileSnapshotPath(deviceId)).toBe(
      `state/profile.${deviceId}.json`,
    );
  });

  it('persists local-only config and deviceId separately and clears PAT on disconnect', () => {
    const storage = createMemoryStorage();
    const id1 = getOrCreateDeviceId(storage);
    const id2 = getOrCreateDeviceId(storage);
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^dev_[a-z0-9]{12}$/);

    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    expect(loadGitHubSyncConfig(storage)).toEqual(SAMPLE_CONFIG);

    clearGitHubSyncConfig(storage);
    expect(loadGitHubSyncConfig(storage)).toEqual({
      owner: '',
      repo: '',
      branch: 'main',
      token: '',
    });
    // Disconnecting keeps the deviceId intact
    expect(getOrCreateDeviceId(storage)).toBe(id1);
  });

  it('respects pull cooldown, keeps pending queue on push failure, and clears queue on retry', async () => {
    const storage = createMemoryStorage();
    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let currentMs = Date.UTC(2026, 11, 26, 6, 0, 0);
    const readAiPlan = vi.fn().mockResolvedValue({
      status: 'not_found' as const,
      plan: null,
    });
    const writeJsonFile = vi
      .fn()
      .mockRejectedValueOnce(new GitHubSyncError('임시 네트워크 오류', 503))
      .mockResolvedValue({ sha: 'sha_ok', attempts: 1 });

    const manager = createSyncManager({
      store,
      storage,
      pullCooldownMs: 60_000,
      nowMs: () => currentMs,
      isOnline: () => true,
      onSyncingChange: () => {},
      client: {
        testConnection: vi.fn(),
        readJsonFile: vi.fn(),
        writeJsonFile,
        readAiPlan,
      },
    });

    // First auto pull runs
    const pull1 = await manager.pullAiPlan();
    expect(pull1).toEqual({ ok: true, status: 'not_found' });
    expect(readAiPlan).toHaveBeenCalledTimes(1);
    expect(store.getState().syncMeta.lastAiPlanStatus).toBe('not_found');

    // Within cooldown -> skipped
    currentMs += 30_000;
    const pull2 = await manager.pullAiPlan();
    expect(pull2).toEqual({ ok: true, skipped: true });
    expect(readAiPlan).toHaveBeenCalledTimes(1);

    // Forced pull bypasses cooldown
    const pull3 = await manager.pullAiPlan({ force: true });
    expect(pull3).toEqual({ ok: true, status: 'not_found' });
    expect(readAiPlan).toHaveBeenCalledTimes(2);

    // Mark dirty by logging recovery check
    store.getState().toggleRecoveryCheckItem('2026-12-26', 'sleep_7h');
    expect(store.getState().syncMeta.pendingLogDates).toEqual(['2026-12-26']);

    // Push fails -> pending stays queued and error recorded quietly
    const failedPush = await manager.pushPendingChanges();
    expect(failedPush.ok).toBe(false);
    expect(store.getState().syncMeta.pendingLogDates).toEqual(['2026-12-26']);
    expect(store.getState().syncMeta.lastError).toBe('임시 네트워크 오류');

    // Retry succeeds -> pending cleared and lastPushAt recorded
    const retryPush = await manager.pushPendingChanges();
    expect(retryPush.ok).toBe(true);
    expect(retryPush.pushedDates).toEqual(['2026-12-26']);
    expect(store.getState().syncMeta.pendingLogDates).toEqual([]);
    expect(store.getState().syncMeta.lastError).toBeNull();
    expect(store.getState().syncMeta.lastPushAt).not.toBeNull();
  });
});

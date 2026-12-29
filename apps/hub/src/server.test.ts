import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AiChatPipeline } from './ai/chat-pipeline';
import { AiPipeline } from './ai/pipeline';
import { AiRunQueue } from './ai/queue';
import { MemoryCredentialsStore } from './credentials';
import { HubDatabase } from './db';
import { createHubDaemon } from './index';
import { RelayBridge } from './relay-bridge';
import { HUB_HOST, HubHttpServer } from './server';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftlog-hub-http-test-'));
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

describe('HubHttpServer and launchd installer', () => {
  it('enforces 127.0.0.1 loopback binding and rejects non-loopback hosts', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({ db, credentials });
    const pipeline = new AiPipeline({ db, relayBridge });
    const aiQueue = new AiRunQueue({ db, pipeline });

    expect(
      () =>
        new HubHttpServer({
          db,
          relayBridge,
          aiQueue,
          host: '0.0.0.0',
          port: 0,
        }),
    ).toThrow(/127\.0\.0\.1/);

    aiQueue.stop();
    relayBridge.stop();
    db.close();
  });

  it('enforces localhost-only CORS and serves status, overview, config, run, runs, pairing, devices, and static SPA', async () => {
    const dir = makeTempDir();
    const staticDir = path.join(dir, 'dist');
    fs.mkdirSync(staticDir, { recursive: true });
    fs.writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>LiftLog Desktop UI</body></html>',
      'utf8',
    );

    const fakeCli = path.join(dir, 'fake-cli.mjs');
    fs.writeFileSync(
      fakeCli,
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify({
  aiPlan: {
    schemaVersion: 1,
    revision: 'plan-http-1',
    generatedAt: '2026-04-14T12:00:00.000Z',
    basedOnLogDate: '2026-04-14',
    summary: '정상 진행해요',
    sessionOverrides: []
  },
  aiCoach: {
    schemaVersion: 1,
    revision: 'coach-http-1',
    generatedAt: '2026-04-14T12:00:00.000Z',
    basedOnLogDate: '2026-04-14',
    headline: '안정적인 페이스예요',
    sections: {
      training: '훈련 볼륨이 적정해요',
      recovery: '수면과 회복이 양호해요',
      nextFocus: '다음 세션 집중도를 높여요'
    },
    actionItems: ['충분한 수분 섭취'],
    handledRequestIds: [],
    replyToRequests: []
  }
}));
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'hub_http_device_token_123456',
    });

    const relayFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/pair/create' && method === 'POST') {
        return new Response(
          JSON.stringify({
            code: 'KL78MN',
            expiresAt: '2026-04-14T12:05:00.000Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/devices' && method === 'GET') {
        return new Response(
          JSON.stringify({
            devices: [
              {
                deviceId: 'hub-primary',
                role: 'hub',
                label: 'Mac Hub',
                createdAt: '2026-04-01T00:00:00.000Z',
                lastSeenAt: '2026-04-14T11:59:00.000Z',
                revokedAt: null,
              },
              {
                deviceId: 'android-1',
                role: 'client',
                label: 'Galaxy',
                createdAt: '2026-04-02T00:00:00.000Z',
                lastSeenAt: '2026-04-14T11:50:00.000Z',
                revokedAt: null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/devices/revoke' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          deviceId: string;
        };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            revokedAt: '2026-04-14T12:01:00.000Z',
            closedSockets: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/pull' && method === 'GET') {
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/push' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          events: Array<{ eventId: string }>;
        };
        const acks = body.events.map((ev, idx) => ({
          eventId: ev.eventId,
          serverSeq: idx + 1,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: acks.length,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: 'Not found', code: 'not_found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const relayBridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      fetchImpl: relayFetch,
    });
    const pipeline = new AiPipeline({
      db,
      relayBridge,
      now: () => new Date('2026-04-14T12:00:00.000Z'),
    });
    const aiQueue = new AiRunQueue({ db, pipeline });
    const server = new HubHttpServer({
      db,
      relayBridge,
      aiQueue,
      port: 0,
      staticDir,
    });

    const addr = await server.listen();
    expect(addr.host).toBe(HUB_HOST);

    try {
      // Allowed localhost origin
      const healthRes = await fetch(`${addr.url}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('access-control-allow-origin')).toBe(
        'http://localhost:5173',
      );
      expect(healthRes.headers.get('vary')).toBe('Origin');

      // Disallowed external origin
      const evilRes = await fetch(`${addr.url}/api/status`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(evilRes.status).toBe(403);
      expect(evilRes.headers.get('access-control-allow-origin')).toBeNull();
      expect(evilRes.headers.get('vary')).toBe('Origin');

      // Disallowed spoofed localhost origin
      const spoofRes = await fetch(`${addr.url}/api/status`, {
        headers: { Origin: 'http://127.0.0.1.evil.example' },
      });
      expect(spoofRes.status).toBe(403);

      // Update AI config -> reject claude, accept custom
      const badConfigRes = await fetch(`${addr.url}/api/ai/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'claude' }),
      });
      expect(badConfigRes.status).toBe(400);

      const updateConfigRes = await fetch(`${addr.url}/api/ai/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom',
          customCommand: [process.execPath, fakeCli],
          autoAiEnabled: true,
        }),
      });
      expect(updateConfigRes.status).toBe(200);
      const configBody = (await updateConfigRes.json()) as {
        config: { provider: string; customCommand: string[] };
        availableProviders: Array<{ id: string }>;
      };
      expect(configBody.config.provider).toBe('custom');
      expect(configBody.availableProviders.map((p) => p.id)).not.toContain(
        'claude',
      );

      // Trigger manual AI coaching run
      const runRes = await fetch(`${addr.url}/api/ai/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(runRes.status).toBe(200);
      const runBody = (await runRes.json()) as {
        ok: boolean;
        run: { status: string; producedPlanRevision: string };
      };
      expect(runBody.ok).toBe(true);
      expect(runBody.run.status).toBe('succeeded');
      expect(runBody.run.producedPlanRevision).toBe('plan-http-1');

      // List AI runs
      const runsRes = await fetch(`${addr.url}/api/ai/runs`);
      expect(runsRes.status).toBe(200);
      const runsBody = (await runsRes.json()) as { runs: unknown[] };
      expect(runsBody.runs).toHaveLength(1);

      // Overview returns materialized AI snapshots
      const overviewRes = await fetch(`${addr.url}/api/overview`);
      expect(overviewRes.status).toBe(200);
      const overviewBody = (await overviewRes.json()) as {
        aiPlan: { revision: string } | null;
        aiCoach: { revision: string } | null;
      };
      expect(overviewBody.aiPlan?.revision).toBe('plan-http-1');
      expect(overviewBody.aiCoach?.revision).toBe('coach-http-1');

      // Pairing proxy
      const pairRes = await fetch(`${addr.url}/api/pairing/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Pixel 9' }),
      });
      expect(pairRes.status).toBe(201);
      const pairBody = (await pairRes.json()) as {
        code: string;
        expiresAt: string;
        relayUrl: string;
      };
      expect(pairBody.code).toBe('KL78MN');
      expect(pairBody.relayUrl).toBe('https://relay.example.test');

      // Devices list and revoke proxy
      const devicesRes = await fetch(`${addr.url}/api/devices`);
      expect(devicesRes.status).toBe(200);
      const devicesBody = (await devicesRes.json()) as { devices: unknown[] };
      expect(devicesBody.devices).toHaveLength(2);

      const revokeRes = await fetch(`${addr.url}/api/devices/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: 'android-1' }),
      });
      expect(revokeRes.status).toBe(200);
      const revokeBody = (await revokeRes.json()) as {
        deviceId: string;
        closedSockets: number;
      };
      expect(revokeBody.deviceId).toBe('android-1');
      expect(revokeBody.closedSockets).toBe(1);

      // Status endpoint exposes all required fields without secrets
      const statusRes = await fetch(`${addr.url}/api/status`);
      expect(statusRes.status).toBe(200);
      const statusText = await statusRes.text();
      expect(statusText).not.toContain('hub_http_device_token_123456');
      const statusBody = JSON.parse(statusText) as {
        hubDeviceId: string;
        pendingOutboundCount: number;
        totalSyncEvents: number;
        lastAiRun: { status: string } | null;
      };
      expect(statusBody.hubDeviceId).toBe('hub-primary');
      expect(statusBody.pendingOutboundCount).toBe(0);
      expect(statusBody.totalSyncEvents).toBeGreaterThanOrEqual(2);
      expect(statusBody.lastAiRun?.status).toBe('succeeded');

      // Static SPA fallback
      const spaRes = await fetch(`${addr.url}/coach/history`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('LiftLog Desktop UI');

      // M2: Reject leading-hyphen model and control chars in customCommand
      const hyphenModelRes = await fetch(`${addr.url}/api/ai/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: '--yolo' }),
      });
      expect(hyphenModelRes.status).toBe(400);

      const ctrlCmdRes = await fetch(`${addr.url}/api/ai/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom',
          customCommand: ['node', 'bad\u0000arg'],
        }),
      });
      expect(ctrlCmdRes.status).toBe(400);

      // L1: Block spoofed Host header (DNS rebinding protection)
      const spoofHostStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: HUB_HOST,
            port: addr.port,
            path: '/api/health',
            method: 'GET',
            headers: { Host: 'evil.rebind.example' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(spoofHostStatus).toBe(403);

      // L1: Block encoded path traversal (/%2e%2e/) and symlink escape
      const secretOutside = path.join(dir, 'outside-secret.txt');
      fs.writeFileSync(secretOutside, 'TOP_SECRET', 'utf8');
      fs.symlinkSync(secretOutside, path.join(staticDir, 'escape-link.txt'));

      const traversalStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: HUB_HOST,
            port: addr.port,
            path: '/%2e%2e/outside-secret.txt',
            method: 'GET',
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(traversalStatus).toBe(403);

      const symlinkRes = await fetch(`${addr.url}/escape-link.txt`);
      expect(symlinkRes.status).toBe(403);

      // L1: Enforce 64 KiB JSON body limit with 413 and Connection: close
      const oversizedPayload = JSON.stringify({
        trigger: 'a'.repeat(70 * 1024),
      });
      const oversizedResult = await new Promise<{
        status: number;
        connection: string | undefined;
      }>((resolve, reject) => {
        const req = http.request(
          {
            host: HUB_HOST,
            port: addr.port,
            path: '/api/ai/run',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': String(Buffer.byteLength(oversizedPayload)),
            },
          },
          (res) => {
            res.resume();
            resolve({
              status: res.statusCode ?? 0,
              connection: res.headers.connection,
            });
          },
        );
        req.on('error', reject);
        req.end(oversizedPayload);
      });
      expect(oversizedResult.status).toBe(413);
      expect(oversizedResult.connection?.toLowerCase()).toBe('close');
    } finally {
      await server.close();
      aiQueue.stop();
      relayBridge.stop();
      db.close();
    }
  });

  it('generates valid launchd plist XML with --dry-run without creating files', () => {
    const dir = makeTempDir();
    const fakeHome = path.join(dir, 'home');
    const fakePlistPath = path.join(
      fakeHome,
      'Library',
      'LaunchAgents',
      'dev.gihwan.liftlog-hub.plist',
    );
    const scriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      'scripts',
      'install-launchd.mjs',
    );

    const xml = execFileSync(
      process.execPath,
      [
        scriptPath,
        '--dry-run',
        '--home-dir',
        fakeHome,
        '--plist-path',
        fakePlistPath,
      ],
      { encoding: 'utf8' },
    );

    expect(fs.existsSync(fakePlistPath)).toBe(false);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<string>dev.gihwan.liftlog-hub</string>');
    expect(xml).toContain(`<string>${process.execPath}</string>`);
    expect(xml).toContain('liftlog-hub.stdout.log');
    expect(xml).toContain('liftlog-hub.stderr.log');
    expect(xml).toContain(path.join(fakeHome, '.local', 'bin'));

    // Validate XML plist syntax with macOS plutil when running on Darwin
    if (process.platform === 'darwin') {
      const lintOut = execFileSync('plutil', ['-lint', '-'], {
        input: xml,
        encoding: 'utf8',
      });
      expect(lintOut).toContain('OK');
    }
  });

  it('serves v3 chat and state endpoints (/api/chat/send, /api/chat/messages, /api/v3/generate-today, /api/v3/state) with secret guards', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({ db, credentials });

    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const pipeline = new AiPipeline({ db, relayBridge });
    const chatPipeline = new AiChatPipeline({
      db,
      relayBridge,
      cliRunner: async (inv) => {
        const prompt = inv.stdinInput ?? '';
        if (prompt.includes('proposals 배열에 반드시 다음 kind를 포함해야 합니다')) {
          return {
            stdout: JSON.stringify({
              replyText: '오늘 운동과 식단 시간표를 준비했어요.',
              proposals: [
                {
                  kind: 'workout_plan',
                  proposalId: 'prop_http_wk_1',
                  summary: '오늘 상체 운동',
                  plan: {
                    dateISO: '2026-12-29',
                    revision: 1,
                    title: '상체 푸시 세션',
                    focusSummary: '가슴과 어깨 중심',
                    estimatedMinutes: 45,
                    safetyBadges: [],
                    generatedBy: 'ai',
                    generatedAt: '2026-12-29T12:00:00.000Z',
                    reason: '컨디션이 좋아 표준 볼륨으로 구성했어요',
                    exercises: [
                      {
                        exerciseId: 'incline_db',
                        name: '인클라인 덤벨 프레스',
                        muscleGroup: 'chest',
                        sets: 3,
                        repsRange: '8~10',
                        targetRir: 2,
                        suggestedWeightKg: 28,
                        restSeconds: 120,
                        alternatives: ['머신 체스트 프레스'],
                      },
                    ],
                  },
                },
                {
                  kind: 'meal_timeline',
                  proposalId: 'prop_http_meal_1',
                  summary: '오늘 3끼 시간표',
                  timeline: {
                    dateISO: '2026-12-29',
                    revision: 1,
                    targetCalories: 2300,
                    targetCarbsG: 260,
                    targetProteinG: 165,
                    targetFatG: 65,
                    slots: [
                      {
                        slotId: 'slot_lunch',
                        timeHHMM: '12:30',
                        label: '점심',
                        items: [
                          {
                            name: '닭가슴살 덮밥',
                            amountText: '1그릇',
                            calories: 700,
                            carbsG: 80,
                            proteinG: 50,
                            fatG: 15,
                          },
                        ],
                        status: 'upcoming',
                        adjustedBy: 'ai',
                      },
                    ],
                    updatedAt: '2026-12-29T12:00:00.000Z',
                  },
                },
              ],
            }),
            stderr: '',
            exitCode: 0,
            signal: null,
            timedOut: false,
            aborted: false,
            durationMs: 8,
          };
        }

        return {
          stdout: JSON.stringify({
            replyText: '오늘 컨디션에 맞춰 가볍게 진행하시면 좋아요.',
            proposals: [],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 8,
        };
      },
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });

    const aiQueue = new AiRunQueue({ db, pipeline, chatPipeline });
    const server = new HubHttpServer({
      db,
      relayBridge,
      aiQueue,
      port: 0,
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });

    const addr = await server.listen();
    try {
      // Secret payload in /api/chat/send is blocked with 400
      const secretRes = await fetch(`${addr.url}/api/chat/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '토큰 github_pat_1234567890abcdefghij 저장해줘',
        }),
      });
      expect(secretRes.status).toBe(400);

      // Default async /api/chat/send returns 202 and processes in background
      const sendRes = await fetch(`${addr.url}/api/chat/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '오늘 컨디션 체크 부탁해요',
          dateISO: '2026-12-29',
        }),
      });
      expect(sendRes.status).toBe(202);
      const sendBody = (await sendRes.json()) as {
        accepted: boolean;
        status: string;
        message: { messageId: string; role: string; status: string };
      };
      expect(sendBody.accepted).toBe(true);
      expect(sendBody.status).toBe('pending');
      expect(sendBody.message.role).toBe('user');

      await aiQueue.waitForIdle();

      // GET /api/chat/messages returns chronological user + assistant messages
      const msgsRes = await fetch(`${addr.url}/api/chat/messages?limit=50`);
      expect(msgsRes.status).toBe(200);
      const msgsBody = (await msgsRes.json()) as {
        messages: Array<{
          messageId: string;
          role: string;
          status?: string;
          inReplyToMessageId?: string;
        }>;
      };
      expect(msgsBody.messages).toHaveLength(2);
      expect(msgsBody.messages[0]?.role).toBe('user');
      expect(msgsBody.messages[0]?.status).toBe('completed');
      expect(msgsBody.messages[1]?.role).toBe('assistant');
      expect(msgsBody.messages[1]?.inReplyToMessageId).toBe(
        sendBody.message.messageId,
      );

      // POST /api/v3/generate-today returns 202 and materializes workout + meal plans
      const genRes = await fetch(`${addr.url}/api/v3/generate-today`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateISO: '2026-12-29', scope: 'both' }),
      });
      expect(genRes.status).toBe(202);
      const genBody = (await genRes.json()) as {
        accepted: boolean;
        dateISO: string;
        scope: string;
      };
      expect(genBody.accepted).toBe(true);
      expect(genBody.dateISO).toBe('2026-12-29');
      expect(genBody.scope).toBe('both');

      await aiQueue.waitForIdle();

      // Seed diet_profile, a2ui_surface, dynamic_form_schema, dynamic_record and verify /api/v3/state
      db.recordLocalEvent({
        eventId: 'evt_state_diet_1',
        entityType: 'diet_profile',
        entityKey: 'current',
        payload: {
          goalSummary: '유지 식단',
          dailyCalories: 2300,
          carbsG: 260,
          proteinG: 165,
          fatG: 65,
          preferredFoods: ['현미밥'],
          avoidedFoods: [],
          mealTimes: ['08:00', '12:30', '19:00'],
          updatedAt: '2026-12-29T11:00:00.000Z',
        },
        clientUpdatedAt: '2026-12-29T11:00:00.000Z',
      });

      const stateRes = await fetch(`${addr.url}/api/v3/state`);
      expect(stateRes.status).toBe(200);
      const stateBody = (await stateRes.json()) as {
        dailyWorkoutPlans: Record<string, { title: string }>;
        dailyMealTimelines: Record<string, { targetCalories: number }>;
        dietProfile: { goalSummary: string } | null;
        a2uiSurfaces: Record<string, unknown>;
        dynamicFormSchemas: Record<string, unknown>;
        recentDynamicRecords: unknown[];
      };
      expect(stateBody.dailyWorkoutPlans['2026-12-29']?.title).toBe(
        '상체 푸시 세션',
      );
      expect(
        stateBody.dailyMealTimelines['2026-12-29']?.targetCalories,
      ).toBe(2300);
      expect(stateBody.dietProfile?.goalSummary).toBe('유지 식단');
      expect(Array.isArray(stateBody.recentDynamicRecords)).toBe(true);

      // [M-1] Sync POST /api/chat/send returns updated message.status === 'completed'
      const syncSendRes = await fetch(`${addr.url}/api/chat/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '동기 응답 상태 확인해요',
          dateISO: '2026-12-29',
          async: false,
        }),
      });
      expect(syncSendRes.status).toBe(200);
      const syncSendBody = (await syncSendRes.json()) as {
        ok: boolean;
        message: { messageId: string; status: string };
        assistantMessage: { messageId: string } | null;
      };
      expect(syncSendBody.ok).toBe(true);
      expect(syncSendBody.message.status).toBe('completed');
      expect(syncSendBody.assistantMessage).not.toBeNull();
      expect(
        db.getSnapshot('chat_message', syncSendBody.message.messageId)?.payload
          ?.status,
      ).toBe('completed');

      // [M-2] Multiple same-day dynamic_records with distinct recordId entityKeys all appear in /api/v3/state
      db.recordLocalEvent({
        eventId: 'evt_dyn_multi_am',
        entityType: 'dynamic_record',
        entityKey: 'dyn_shoulder_am',
        payload: {
          recordId: 'dyn_shoulder_am',
          schemaId: 'shoulder_pain',
          schemaVersion: 1,
          dateISO: '2026-12-29',
          recordedAt: '2026-12-29T08:00:00.000Z',
          values: { shoulderPainNrs: 7 },
        },
        clientUpdatedAt: '2026-12-29T08:00:00.000Z',
      });
      db.recordLocalEvent({
        eventId: 'evt_dyn_multi_pm',
        entityType: 'dynamic_record',
        entityKey: 'dyn_shoulder_pm',
        payload: {
          recordId: 'dyn_shoulder_pm',
          schemaId: 'shoulder_pain',
          schemaVersion: 1,
          dateISO: '2026-12-29',
          recordedAt: '2026-12-29T18:00:00.000Z',
          values: { shoulderPainNrs: 2 },
        },
        clientUpdatedAt: '2026-12-29T18:00:00.000Z',
      });

      const multiStateRes = await fetch(`${addr.url}/api/v3/state`);
      expect(multiStateRes.status).toBe(200);
      const multiStateBody = (await multiStateRes.json()) as {
        recentDynamicRecords: Array<{ recordId?: string; values: { shoulderPainNrs: number } }>;
      };
      const recordIds = multiStateBody.recentDynamicRecords.map(
        (rec) => rec.recordId,
      );
      expect(recordIds).toContain('dyn_shoulder_am');
      expect(recordIds).toContain('dyn_shoulder_pm');
    } finally {
      await server.close();
      await aiQueue.stopAndWait();
      relayBridge.stop();
      db.close();
    }
  });

  it('rejects POST /api/chat/send with 503 without pre-saving to DB when chatPipeline is unavailable', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({ db, credentials });
    const pipeline = new AiPipeline({ db, relayBridge });
    const aiQueue = new AiRunQueue({ db, pipeline });
    const server = new HubHttpServer({
      db,
      relayBridge,
      aiQueue,
      port: 0,
    });

    const addr = await server.listen();
    try {
      const res = await fetch(`${addr.url}/api/chat/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '파이프라인 없을 때 저장되면 안 돼요' }),
      });
      expect(res.status).toBe(503);
      expect(db.listChatMessages(50)).toHaveLength(0);
      expect(db.countAllSyncEvents()).toBe(0);
    } finally {
      await server.close();
      await aiQueue.stopAndWait();
      relayBridge.stop();
      db.close();
    }
  });

  it('aborts an in-flight sync POST /api/chat/send cleanly during daemon.stop() without deadlock', async () => {
    let signalAborted = false;
    let markCliStarted!: () => void;
    const cliStartedPromise = new Promise<void>((resolve) => {
      markCliStarted = resolve;
    });

    const daemon = createHubDaemon({
      dbPath: ':memory:',
      credentials: new MemoryCredentialsStore(),
      port: 0,
      staticDir: null,
      autoConnectRelay: false,
      chatPipelineOptions: {
        cliRunner: async (_inv, options) => {
          markCliStarted();
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted) {
              signalAborted = true;
              resolve();
              return;
            }
            options?.signal?.addEventListener(
              'abort',
              () => {
                signalAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return {
            stdout: '',
            stderr: '',
            exitCode: null,
            signal: 'SIGTERM',
            timedOut: false,
            aborted: true,
            durationMs: 15,
          };
        },
      },
    });

    daemon.db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const addr = await daemon.start();

    const inFlightRequest = fetch(`${addr.url}/api/chat/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '종료 테스트용 동기 요청',
        async: false,
      }),
    });

    await cliStartedPromise;

    const stopStartMs = Date.now();
    await daemon.stop();
    const stopElapsedMs = Date.now() - stopStartMs;

    expect(signalAborted).toBe(true);
    expect(stopElapsedMs).toBeLessThan(3_000);

    const syncRes = await inFlightRequest;
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as {
      ok: boolean;
      message: { status: string };
    };
    expect(syncBody.ok).toBe(false);
    expect(syncBody.message.status).toBe('failed');

    await expect(daemon.aiQueue.runManual('after-stop')).rejects.toThrow(
      /stopped/i,
    );
    await expect(daemon.aiQueue.startManualAsync('after-stop')).rejects.toThrow(
      /stopped/i,
    );
  });

  it('persists and deletes v3 client entities via POST /api/v3/entities/upsert and /delete and rejects invalid or secret payloads', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({
      db,
      credentials,
    });
    const pipeline = new AiPipeline({ db, relayBridge });
    const aiQueue = new AiRunQueue({ db, pipeline });
    const server = new HubHttpServer({
      db,
      relayBridge,
      aiQueue,
      port: 0,
      now: () => new Date('2026-12-29T09:00:00.000Z'),
    });

    const addr = await server.listen();
    try {
      // 1. Upsert daily_meal_timeline
      const mealPayload = {
        dateISO: '2026-12-29',
        revision: 4,
        targetCalories: 2180,
        targetCarbsG: 225,
        targetProteinG: 160,
        targetFatG: 62,
        updatedAt: '2026-12-29T09:00:00.000Z',
        slots: [
          {
            slotId: 'dinner',
            timeHHMM: '21:00',
            label: '저녁',
            status: 'upcoming',
            items: [
              {
                name: '귀리 오트밀',
                amountText: '50g',
                calories: 190,
                carbsG: 34,
                proteinG: 7,
                fatG: 3,
              },
            ],
          },
        ],
      };

      const upMealRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-29',
          payload: mealPayload,
        }),
      });
      expect(upMealRes.status).toBe(200);

      // 2. Upsert diet_profile and active_cycle
      const upDietRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'diet_profile',
          entityKey: 'current',
          payload: {
            goalSummary: '체지방 감량 목표',
            dailyCalories: 2180,
            carbsG: 225,
            proteinG: 160,
            fatG: 62,
            preferredFoods: ['닭가슴살'],
            avoidedFoods: [],
            mealTimes: ['08:00', '12:30', '21:00'],
            updatedAt: '2026-12-29T09:00:00.000Z',
          },
        }),
      });
      expect(upDietRes.status).toBe(200);

      const upCycleRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'active_cycle',
          entityKey: 'current',
          payload: {
            id: 'cycle_hub_1',
            phase: 'cut_retention',
            startDateISO: '2026-12-29',
            plannedWeeks: 4,
            startedBy: 'ai_proposal',
            proposalId: 'prop_cycle_1',
            reason: '감량 근보존 시작',
          },
        }),
      });
      expect(upCycleRes.status).toBe(200);

      // Verify GET /api/v3/state and GET /api/overview reflect persisted entities immediately
      const v3Res = await fetch(`${addr.url}/api/v3/state`);
      const v3Body = (await v3Res.json()) as {
        dailyMealTimelines: Record<
          string,
          { revision: number; targetCalories: number }
        >;
        dietProfile: { dailyCalories: number } | null;
      };
      expect(v3Body.dailyMealTimelines['2026-12-29']?.revision).toBe(4);
      expect(v3Body.dailyMealTimelines['2026-12-29']?.targetCalories).toBe(2180);
      expect(v3Body.dietProfile?.dailyCalories).toBe(2180);

      const overviewRes = await fetch(`${addr.url}/api/overview`);
      const overviewBody = (await overviewRes.json()) as {
        activeCycle: { id: string; phase: string } | null;
      };
      expect(overviewBody.activeCycle?.id).toBe('cycle_hub_1');

      // 3. Reject mismatched entityKey and forbidden secret payload
      const mismatchRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-30',
          payload: mealPayload,
        }),
      });
      expect(mismatchRes.status).toBe(400);

      const secretRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'diet_profile',
          entityKey: 'current',
          payload: {
            goalSummary: 'api_key=' + 'sk' + '-1234567890abcdefghij123456',
            dailyCalories: 2100,
            carbsG: 200,
            proteinG: 150,
            fatG: 60,
            preferredFoods: [],
            avoidedFoods: [],
            mealTimes: [],
            updatedAt: '2026-12-29T09:00:00.000Z',
          },
        }),
      });
      expect(secretRes.status).toBe(400);

      // 4. Delete entity via POST /api/v3/entities/delete
      const delRes = await fetch(`${addr.url}/api/v3/entities/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-29',
          deletedAt: '2026-12-29T09:05:00.000Z',
        }),
      });
      expect(delRes.status).toBe(200);

      const v3AfterDelRes = await fetch(`${addr.url}/api/v3/state`);
      const v3AfterDelBody = (await v3AfterDelRes.json()) as {
        dailyMealTimelines: Record<string, unknown>;
      };
      expect(v3AfterDelBody.dailyMealTimelines['2026-12-29']).toBeUndefined();

      // 5. H1 LWW guard: stale upsert after newer delete is ignored and does not resurrect or append sync_events
      const countBeforeStale = db.countAllSyncEvents();
      const staleUpsertRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-29',
          payload: mealPayload, // updatedAt 09:00 < deletedAt 09:05
        }),
      });
      expect(staleUpsertRes.status).toBe(200);
      const staleUpsertBody = (await staleUpsertRes.json()) as {
        ok: boolean;
        ignored: boolean;
        reason?: string;
      };
      expect(staleUpsertBody.ignored).toBe(true);
      expect(staleUpsertBody.reason).toBe('stale_write');
      expect(db.countAllSyncEvents()).toBe(countBeforeStale);

      const v3AfterStaleRes = await fetch(`${addr.url}/api/v3/state`);
      const v3AfterStaleBody = (await v3AfterStaleRes.json()) as {
        dailyMealTimelines: Record<string, unknown>;
      };
      expect(v3AfterStaleBody.dailyMealTimelines['2026-12-29']).toBeUndefined();

      // Same-timestamp lower revision upsert is also ignored by LWW guard
      const newerMealPayload = {
        ...mealPayload,
        revision: 6,
        updatedAt: '2026-12-29T09:10:00.000Z',
      };
      const upNewerRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-29',
          payload: newerMealPayload,
        }),
      });
      expect(upNewerRes.status).toBe(200);

      const lowerRevSameTsRes = await fetch(
        `${addr.url}/api/v3/entities/upsert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityType: 'daily_meal_timeline',
            entityKey: '2026-12-29',
            payload: {
              ...newerMealPayload,
              revision: 5,
            },
          }),
        },
      );
      expect(lowerRevSameTsRes.status).toBe(200);
      expect(((await lowerRevSameTsRes.json()) as { ignored: boolean }).ignored).toBe(
        true,
      );

      // Stale delete with older deletedAt is also ignored
      const staleDeleteRes = await fetch(`${addr.url}/api/v3/entities/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: '2026-12-29',
          deletedAt: '2026-12-29T09:05:00.000Z',
        }),
      });
      expect(staleDeleteRes.status).toBe(200);
      expect(((await staleDeleteRes.json()) as { ignored: boolean }).ignored).toBe(
        true,
      );

      // 6. M2 validation: dynamic_record key mismatch & /delete key format + secret guard
      const badDynRecRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'dynamic_record',
          entityKey: 'wrong_key',
          payload: {
            recordId: 'rec_123',
            schemaId: 'wrist_checkin',
            schemaVersion: 1,
            dateISO: '2026-12-29',
            recordedAt: '2026-12-29T09:10:00.000Z',
            values: { wristPain: 2 },
          },
        }),
      });
      expect(badDynRecRes.status).toBe(400);

      const badDelKeyRes = await fetch(`${addr.url}/api/v3/entities/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'daily_meal_timeline',
          entityKey: 'not-a-date',
        }),
      });
      expect(badDelKeyRes.status).toBe(400);

      const badSurfaceDelRes = await fetch(`${addr.url}/api/v3/entities/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'a2ui_surface',
          entityKey: 'unknown_surface',
        }),
      });
      expect(badSurfaceDelRes.status).toBe(400);

      const secretDelRes = await fetch(`${addr.url}/api/v3/entities/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'dynamic_record',
          entityKey: 'sk' + '-1234567890abcdefghij123456',
        }),
      });
      expect(secretDelRes.status).toBe(400);

      // 7. workout_session upsert, /api/v3/state + /api/overview visibility, LWW guard, and delete tombstone
      const ptSessionPayload = {
        id: 'pt_workout_20261229_a1',
        dateISO: '2026-12-29',
        dayKey: 'tue',
        cycleWeek: 2,
        title: '등 PT 완료 기록',
        sessionKind: 'pt',
        durationMinutes: 60,
        note: '견갑 하강 집중',
        updatedAt: '2026-12-29T11:00:00.000Z',
        exercises: [
          {
            exerciseId: 'straight_arm_pulldown',
            exerciseName: '스트레이트 암 풀다운',
            role: 'accessory',
            muscleGroup: 'back',
            note: '팔 진행 방향 발 같이 누르기',
            usedAlternative: false,
            sets: [
              {
                setNumber: 1,
                weightKg: 20,
                actualReps: 20,
                rir: null,
                completed: true,
              },
              {
                setNumber: 2,
                weightKg: 35,
                actualReps: 10,
                rir: 2,
                completed: true,
              },
            ],
          },
        ],
      };

      const upWorkoutRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'workout_session',
          entityKey: ptSessionPayload.id,
          payload: ptSessionPayload,
          clientUpdatedAt: ptSessionPayload.updatedAt,
        }),
      });
      expect(upWorkoutRes.status).toBe(200);
      expect(
        ((await upWorkoutRes.json()) as { ignored: boolean }).ignored,
      ).toBe(false);

      const v3WithWorkout = (await (
        await fetch(`${addr.url}/api/v3/state`)
      ).json()) as {
        workoutSessions: Array<{ id: string; title: string }>;
        deletedWorkoutSessions: Array<{ sessionId: string; deletedAt: string }>;
      };
      expect(
        v3WithWorkout.workoutSessions.some(
          (w) => w.id === 'pt_workout_20261229_a1' && w.title === '등 PT 완료 기록',
        ),
      ).toBe(true);

      const overviewWithWorkout = (await (
        await fetch(`${addr.url}/api/overview`)
      ).json()) as {
        workouts: Array<{ id: string; title: string }>;
      };
      expect(
        overviewWithWorkout.workouts.some(
          (w) => w.id === 'pt_workout_20261229_a1',
        ),
      ).toBe(true);

      // Stale workout_session upsert is ignored by LWW
      const staleWorkoutRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'workout_session',
          entityKey: ptSessionPayload.id,
          payload: {
            ...ptSessionPayload,
            title: '오래된 제목',
            updatedAt: '2026-12-29T10:00:00.000Z',
          },
          clientUpdatedAt: '2026-12-29T10:00:00.000Z',
        }),
      });
      expect(staleWorkoutRes.status).toBe(200);
      expect(
        ((await staleWorkoutRes.json()) as { ignored: boolean }).ignored,
      ).toBe(true);

      // Mismatched entityKey/id or invalid key format or secret rejected (400)
      const mismatchWorkoutRes = await fetch(
        `${addr.url}/api/v3/entities/upsert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityType: 'workout_session',
            entityKey: 'different_session_id',
            payload: ptSessionPayload,
          }),
        },
      );
      expect(mismatchWorkoutRes.status).toBe(400);

      const secretWorkoutRes = await fetch(`${addr.url}/api/v3/entities/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'workout_session',
          entityKey: ptSessionPayload.id,
          payload: {
            ...ptSessionPayload,
            note: '키 ' + 'sk' + '-1234567890abcdefghij123456',
          },
        }),
      });
      expect(secretWorkoutRes.status).toBe(400);

      // Stale delete ignored, newer delete creates tombstone exposed in /api/v3/state
      const staleWorkoutDelRes = await fetch(
        `${addr.url}/api/v3/entities/delete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityType: 'workout_session',
            entityKey: ptSessionPayload.id,
            deletedAt: '2026-12-29T10:30:00.000Z',
          }),
        },
      );
      expect(staleWorkoutDelRes.status).toBe(200);
      expect(
        ((await staleWorkoutDelRes.json()) as { ignored: boolean }).ignored,
      ).toBe(true);

      const newerWorkoutDelRes = await fetch(
        `${addr.url}/api/v3/entities/delete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityType: 'workout_session',
            entityKey: ptSessionPayload.id,
            deletedAt: '2026-12-29T11:05:00.000Z',
          }),
        },
      );
      expect(newerWorkoutDelRes.status).toBe(200);
      expect(
        ((await newerWorkoutDelRes.json()) as { ignored: boolean }).ignored,
      ).toBe(false);

      const v3AfterWorkoutDel = (await (
        await fetch(`${addr.url}/api/v3/state`)
      ).json()) as {
        workoutSessions: Array<{ id: string }>;
        deletedWorkoutSessions: Array<{ sessionId: string; deletedAt: string }>;
      };
      expect(
        v3AfterWorkoutDel.workoutSessions.some(
          (w) => w.id === 'pt_workout_20261229_a1',
        ),
      ).toBe(false);
      expect(
        v3AfterWorkoutDel.deletedWorkoutSessions.some(
          (d) =>
            d.sessionId === 'pt_workout_20261229_a1' &&
            d.deletedAt === '2026-12-29T11:05:00.000Z',
        ),
      ).toBe(true);
    } finally {
      await server.close();
      await aiQueue.stopAndWait();
      relayBridge.stop();
      db.close();
    }
  });
});

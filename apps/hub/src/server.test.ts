import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AiPipeline } from './ai/pipeline';
import { AiRunQueue } from './ai/queue';
import { MemoryCredentialsStore } from './credentials';
import { HubDatabase } from './db';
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
});

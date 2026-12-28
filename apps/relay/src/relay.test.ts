import {
  DeviceListResponseSchema,
  DeviceRevokeResponseSchema,
  HealthResponseSchema,
  HubBootstrapResponseSchema,
  PAIRING_CODE_REGEX,
  PairClaimResponseSchema,
  PairCreateResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  WsServerMessageSchema,
  WsTicketResponseSchema,
} from '@liftlog/sync-protocol';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from './crypto';
import {
  MAX_SYNC_PUSH_BODY_BYTES,
  PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES,
  PAIR_CLAIM_RATE_LIMIT_WINDOW_MS,
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_CODE_TOKEN_ROTATED,
} from './hub-do';
import relayWorker from './index';
import {
  MockWebSocket,
  createRelayTestHarness,
  type RelayTestHarness,
} from './test-helpers/mock-do';

const BASE_URL = 'https://relay.example.com';

async function sendRequest(
  harness: RelayTestHarness,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const req = new Request(`${BASE_URL}${path}`, init);
  return relayWorker.fetch!(req, harness.env, {} as ExecutionContext);
}

async function bootstrapHub(
  harness: RelayTestHarness,
  options?: { secret?: string; deviceId?: string; label?: string },
) {
  const res = await sendRequest(harness, '/hub/bootstrap', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(options?.secret !== undefined
        ? { 'X-Bootstrap-Secret': options.secret }
        : { 'X-Bootstrap-Secret': 'test-bootstrap-secret-value-2026' }),
    },
    body: JSON.stringify({
      deviceId: options?.deviceId ?? 'hub-mac',
      label: options?.label ?? 'Mac Hub',
    }),
  });
  return res;
}

async function pairClient(
  harness: RelayTestHarness,
  hubToken: string,
  deviceId: string,
  label: string,
) {
  const createRes = await sendRequest(harness, '/pair/create', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${hubToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ label, ttlSeconds: 300 }),
  });
  expect(createRes.status).toBe(201);
  const created = PairCreateResponseSchema.parse(await createRes.json());

  const claimRes = await sendRequest(harness, '/pair/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: created.code,
      deviceId,
      label,
    }),
  });
  expect(claimRes.status).toBe(200);
  return PairClaimResponseSchema.parse(await claimRes.json());
}

async function connectWebSocket(harness: RelayTestHarness, token: string) {
  const ticketRes = await sendRequest(harness, '/ws/ticket', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(ticketRes.status).toBe(200);
  const ticketData = WsTicketResponseSchema.parse(await ticketRes.json());

  const upgradeRes = await sendRequest(
    harness,
    `/ws?ticket=${encodeURIComponent(ticketData.ticket)}`,
    {
      method: 'GET',
      headers: { Upgrade: 'websocket' },
    },
  );
  expect(upgradeRes.status).toBe(101);
  return {
    ticket: ticketData.ticket,
    socket: harness.lastAcceptedSocket(),
  };
}

describe('health and CORS handling', () => {
  it('serves GET /health and rejects unsupported methods', async () => {
    const harness = createRelayTestHarness();
    const res = await sendRequest(harness, '/health', { method: 'GET' });
    expect(res.status).toBe(200);
    const body = HealthResponseSchema.parse(await res.json());
    expect(body.ok).toBe(true);

    const postRes = await sendRequest(harness, '/health', { method: 'POST' });
    expect(postRes.status).toBe(405);

    const notFound = await sendRequest(harness, '/unknown', { method: 'GET' });
    expect(notFound.status).toBe(404);
    expect(res.headers.get('Vary')).toContain('Origin');

    const preflightNoOrigin = await sendRequest(harness, '/sync/pull', {
      method: 'OPTIONS',
    });
    expect(preflightNoOrigin.status).toBe(204);
    expect(preflightNoOrigin.headers.get('Vary')).toContain('Origin');
  });

  it('handles CORS preflight and response headers for allowed vs disallowed origins', async () => {
    const harness = createRelayTestHarness({
      allowedOrigins: 'https://custom.liftlog.app',
    });

    const allowedOrigins = [
      'https://localhost',
      'capacitor://localhost',
      'http://localhost:5173',
      'http://127.0.0.1:4173',
      'https://gihwan-dev.github.io',
      'https://custom.liftlog.app',
    ];

    for (const origin of allowedOrigins) {
      const preflight = await sendRequest(harness, '/sync/pull', {
        method: 'OPTIONS',
        headers: { Origin: origin },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect(preflight.headers.get('Vary')).toContain('Origin');

      const health = await sendRequest(harness, '/health', {
        method: 'GET',
        headers: { Origin: origin },
      });
      expect(health.status).toBe(200);
      expect(health.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    }

    const disallowedOrigins = [
      'https://evil.example',
      'http://localhost.evil.com',
      'https://gihwan-dev.github.io.attacker.test',
    ];

    for (const origin of disallowedOrigins) {
      const preflight = await sendRequest(harness, '/sync/pull', {
        method: 'OPTIONS',
        headers: { Origin: origin },
      });
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

      const health = await sendRequest(harness, '/health', {
        method: 'GET',
        headers: { Origin: origin },
      });
      expect(health.status).toBe(200);
      expect(health.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(health.headers.get('Vary')).toContain('Origin');
    }
  });
});

describe('hub bootstrap', () => {
  it('rejects missing or wrong bootstrap secret and accepts valid secret', async () => {
    const unconfigured = createRelayTestHarness({ bootstrapSecret: undefined });
    const unconfiguredRes = await bootstrapHub(unconfigured);
    expect(unconfiguredRes.status).toBe(503);

    const harness = createRelayTestHarness();
    const missingHeader = await sendRequest(harness, '/hub/bootstrap', {
      method: 'POST',
    });
    expect(missingHeader.status).toBe(401);

    const wrongSecret = await bootstrapHub(harness, { secret: 'wrong-secret' });
    expect(wrongSecret.status).toBe(401);

    const okRes = await bootstrapHub(harness, {
      deviceId: 'hub-mac',
      label: 'Mac Hub',
    });
    expect(okRes.status).toBe(200);
    const data = HubBootstrapResponseSchema.parse(await okRes.json());
    expect(data.hubId).toBe('primary');
    expect(data.deviceId).toBe('hub-mac');

    // SQLite must store only the SHA-256 hash, never the plaintext token.
    const row = harness.db
      .prepare('SELECT token_hash FROM devices WHERE device_id = ?')
      .get('hub-mac') as { token_hash: string };
    expect(row.token_hash).toBe(await sha256Hex(data.deviceToken));
    expect(row.token_hash).not.toBe(data.deviceToken);
  });

  it('rotates hub token on re-bootstrap, closes old hub WebSockets, and invalidates unused WS tickets', async () => {
    const harness = createRelayTestHarness();
    const first = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );

    const { socket: oldHubSocket } = await connectWebSocket(
      harness,
      first.deviceToken,
    );

    const preRotationTicketRes = await sendRequest(harness, '/ws/ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${first.deviceToken}` },
    });
    expect(preRotationTicketRes.status).toBe(200);
    const preRotationTicket = WsTicketResponseSchema.parse(
      await preRotationTicketRes.json(),
    );

    const second = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    expect(second.deviceToken).not.toBe(first.deviceToken);
    expect(oldHubSocket.closed).toBe(true);
    expect(oldHubSocket.closeCode).toBe(WS_CLOSE_CODE_TOKEN_ROTATED);

    const staleTicketUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(preRotationTicket.ticket)}`,
      {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      },
    );
    expect(staleTicketUpgrade.status).toBe(401);

    const oldTokenCheck = await sendRequest(harness, '/devices', {
      method: 'GET',
      headers: { Authorization: `Bearer ${first.deviceToken}` },
    });
    expect(oldTokenCheck.status).toBe(401);

    const newTokenCheck = await sendRequest(harness, '/devices', {
      method: 'GET',
      headers: { Authorization: `Bearer ${second.deviceToken}` },
    });
    expect(newTokenCheck.status).toBe(200);
  });
});

describe('pairing flow and brute-force protection', () => {
  it('creates hashed pairing code, claims once, rejects reuse and expiration', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );

    const createRes = await sendRequest(harness, '/pair/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ label: 'Phone', ttlSeconds: 120 }),
    });
    expect(createRes.status).toBe(201);
    const created = PairCreateResponseSchema.parse(await createRes.json());
    expect(created.code).toMatch(PAIRING_CODE_REGEX);

    // Ensure pairing code is stored hashed in SQLite.
    const hashed = await sha256Hex(created.code);
    const codeRows = harness.db
      .prepare('SELECT code_hash FROM pairing_codes')
      .all() as Array<{ code_hash: string }>;
    expect(codeRows).toHaveLength(1);
    expect(codeRows[0]!.code_hash).toBe(hashed);
    expect(codeRows[0]!.code_hash).not.toBe(created.code);

    // Claim works with normalized lowercase + hyphen input.
    const claimRes = await sendRequest(harness, '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: `${created.code.slice(0, 3).toLowerCase()}-${created.code.slice(3).toLowerCase()}`,
        deviceId: 'android-1',
        label: 'Android Phone',
      }),
    });
    expect(claimRes.status).toBe(200);
    const claimed = PairClaimResponseSchema.parse(await claimRes.json());
    expect(claimed.role).toBe('client');
    expect(claimed.deviceId).toBe('android-1');
    expect(claimed.latestSeq).toBe(0);

    // Client cannot create pairing codes.
    const clientCreateRes = await sendRequest(harness, '/pair/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${claimed.deviceToken}` },
    });
    expect(clientCreateRes.status).toBe(403);

    // Reusing claimed pairing code returns 409.
    const reuseRes = await sendRequest(harness, '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: created.code,
        deviceId: 'android-2',
        label: 'Second Phone',
      }),
    });
    expect(reuseRes.status).toBe(409);

    // Expired pairing code returns 401.
    const expiringRes = await sendRequest(harness, '/pair/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttlSeconds: 60 }),
    });
    const expiring = PairCreateResponseSchema.parse(await expiringRes.json());
    harness.advanceMs(61_000);

    const expiredClaim = await sendRequest(harness, '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: expiring.code,
        deviceId: 'android-3',
        label: 'Late Phone',
      }),
    });
    expect(expiredClaim.status).toBe(401);
  });

  it('rate-limits /pair/claim with 429 after 10 failures in 10 minutes and resets after window', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );

    const createRes = await sendRequest(harness, '/pair/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttlSeconds: 600 }),
    });
    const valid = PairCreateResponseSchema.parse(await createRes.json());

    for (let i = 0; i < PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES; i += 1) {
      const wrongCode = valid.code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
      const attempt = await sendRequest(harness, '/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: wrongCode,
          deviceId: `attacker-${i}`,
          label: 'Attacker',
        }),
      });
      expect(attempt.status).toBe(401);
    }

    // 11th attempt must be rate-limited even with a valid code.
    const blocked = await sendRequest(harness, '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: valid.code,
        deviceId: 'legit-phone',
        label: 'Legit Phone',
      }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Advance past the 10-minute rate-limit window, create a fresh code, and claim.
    harness.advanceMs(PAIR_CLAIM_RATE_LIMIT_WINDOW_MS + 1_000);
    const freshRes = await sendRequest(harness, '/pair/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttlSeconds: 300 }),
    });
    const fresh = PairCreateResponseSchema.parse(await freshRes.json());

    const unblocked = await sendRequest(harness, '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: fresh.code,
        deviceId: 'legit-phone',
        label: 'Legit Phone',
      }),
    });
    expect(unblocked.status).toBe(200);
  });

  it('enforces the 10-failure rate limit atomically under a concurrent burst of 20 /pair/claim requests', async () => {
    const harness = createRelayTestHarness();
    await bootstrapHub(harness);

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        sendRequest(harness, '/pair/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: 'AAAAAA',
            deviceId: `burst-attacker-${i}`,
            label: 'Burst Attacker',
          }),
        }),
      ),
    );

    const statuses = responses.map((res) => res.status);
    const unauthorizedCount = statuses.filter((s) => s === 401).length;
    const rateLimitedCount = statuses.filter((s) => s === 429).length;

    expect(unauthorizedCount).toBeLessThanOrEqual(
      PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES,
    );
    expect(unauthorizedCount).toBe(PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES);
    expect(rateLimitedCount).toBe(20 - PAIR_CLAIM_RATE_LIMIT_MAX_FAILURES);
    for (const res of responses) {
      if (res.status === 429) {
        expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
      }
    }
  });

  it('invalidates unused WS tickets and closes old sockets when re-pairing an existing client deviceId', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    const firstClient = await pairClient(
      harness,
      hub.deviceToken,
      'phone-re-pair',
      'Old Phone Label',
    );

    const { socket: oldClientSocket } = await connectWebSocket(
      harness,
      firstClient.deviceToken,
    );
    const preRepairTicketRes = await sendRequest(harness, '/ws/ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstClient.deviceToken}` },
    });
    expect(preRepairTicketRes.status).toBe(200);
    const preRepairTicket = WsTicketResponseSchema.parse(
      await preRepairTicketRes.json(),
    );

    const secondClient = await pairClient(
      harness,
      hub.deviceToken,
      'phone-re-pair',
      'New Phone Label',
    );
    expect(secondClient.deviceToken).not.toBe(firstClient.deviceToken);
    expect(oldClientSocket.closed).toBe(true);
    expect(oldClientSocket.closeCode).toBe(WS_CLOSE_CODE_TOKEN_ROTATED);

    const staleTicketUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(preRepairTicket.ticket)}`,
      {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      },
    );
    expect(staleTicketUpgrade.status).toBe(401);
  });
});

describe('device management and revocation', () => {
  it('lists devices without exposing token fields and immediately revokes tokens and WebSockets', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    const client = await pairClient(
      harness,
      hub.deviceToken,
      'phone-1',
      'Pixel Phone',
    );

    // Connect WebSocket for client and also mint an unused second ticket.
    const { socket: clientSocket } = await connectWebSocket(
      harness,
      client.deviceToken,
    );
    const pendingTicketRes = await sendRequest(harness, '/ws/ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.deviceToken}` },
    });
    const pendingTicket = WsTicketResponseSchema.parse(
      await pendingTicketRes.json(),
    );

    // Hub lists devices; strict schema proves no token/hash leaked.
    const listRes = await sendRequest(harness, '/devices', {
      method: 'GET',
      headers: { Authorization: `Bearer ${hub.deviceToken}` },
    });
    expect(listRes.status).toBe(200);
    const rawList = await listRes.json();
    const parsedList = DeviceListResponseSchema.parse(rawList);
    expect(parsedList.devices).toHaveLength(2);
    expect(JSON.stringify(rawList)).not.toContain(hub.deviceToken);
    expect(JSON.stringify(rawList)).not.toContain(client.deviceToken);

    // Hub cannot revoke itself.
    const selfRevoke = await sendRequest(harness, '/devices/revoke', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deviceId: hub.deviceId }),
    });
    expect(selfRevoke.status).toBe(400);

    // Revoke client device.
    const revokeRes = await sendRequest(harness, '/devices/revoke', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deviceId: 'phone-1' }),
    });
    expect(revokeRes.status).toBe(200);
    const revoked = DeviceRevokeResponseSchema.parse(await revokeRes.json());
    expect(revoked.closedSockets).toBe(1);
    expect(clientSocket.closed).toBe(true);
    expect(clientSocket.closeCode).toBe(WS_CLOSE_CODE_REVOKED);
    expect(clientSocket.closeReason).toBe('revoked');

    // Revoked client fails push, pull, ticket issuance, and pre-issued WS ticket.
    const pushAfterRevoke = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-revoked-0001',
            entityType: 'workout_session',
            entityKey: '2026-12-28:upper',
            payload: { ok: true },
            clientUpdatedAt: '2026-12-28T09:10:00.000Z',
          },
        ],
      }),
    });
    expect(pushAfterRevoke.status).toBe(401);

    const pullAfterRevoke = await sendRequest(harness, '/sync/pull?after=0', {
      method: 'GET',
      headers: { Authorization: `Bearer ${client.deviceToken}` },
    });
    expect(pullAfterRevoke.status).toBe(401);

    const wsWithOldTicket = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(pendingTicket.ticket)}`,
      {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      },
    );
    expect(wsWithOldTicket.status).toBe(401);
  });
});

describe('sync push, pull, ownership, idempotency, and limits', () => {
  it('enforces entity ownership, idempotent duplicates, pagination, and deletes', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    const client = await pairClient(
      harness,
      hub.deviceToken,
      'phone-1',
      'Android Phone',
    );

    // Client cannot write ai_plan or ai_coach (even in a mixed batch: atomic 403).
    const forbiddenPlanPush = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-mixed-valid-1',
            entityType: 'workout_session',
            entityKey: '2026-12-28:upper',
            payload: { sets: 10 },
            clientUpdatedAt: '2026-12-28T09:00:00.000Z',
          },
          {
            eventId: 'evt-mixed-bad-2',
            entityType: 'ai_plan',
            entityKey: 'current',
            payload: { revision: '1' },
            clientUpdatedAt: '2026-12-28T09:00:01.000Z',
          },
        ],
      }),
    });
    expect(forbiddenPlanPush.status).toBe(403);

    const forbiddenCoachPush = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-coach-bad-01',
            entityType: 'ai_coach',
            entityKey: 'current',
            payload: { headline: 'unauthorized' },
            clientUpdatedAt: '2026-12-28T09:00:02.000Z',
          },
        ],
      }),
    });
    expect(forbiddenCoachPush.status).toBe(403);

    // Client cannot access hub-only /devices or /devices/revoke endpoints.
    expect(
      (
        await sendRequest(harness, '/devices', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendRequest(harness, '/devices/revoke', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${client.deviceToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deviceId: hub.deviceId }),
        })
      ).status,
    ).toBe(403);

    // Invalid pull query parameters return 400.
    expect(
      (
        await sendRequest(harness, '/sync/pull?after=-1', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sendRequest(harness, '/sync/pull?limit=0', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).status,
    ).toBe(400);

    // Ensure mixed batch wrote 0 events.
    const emptyPull = SyncPullResponseSchema.parse(
      await (
        await sendRequest(harness, '/sync/pull?after=0', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).json(),
    );
    expect(emptyPull.events).toHaveLength(0);
    expect(emptyPull.latestSeq).toBe(0);

    // Client pushes 2 valid events + an in-batch duplicate.
    const clientPushRes = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-client-0001',
            entityType: 'workout_session',
            entityKey: '2026-12-28:upper_a',
            payload: { totalSets: 16 },
            clientUpdatedAt: '2026-12-28T09:01:00.000Z',
          },
          {
            eventId: 'evt-client-0002',
            entityType: 'body_checkin',
            entityKey: '2026-12-28',
            payload: { weightKg: 78.4 },
            clientUpdatedAt: '2026-12-28T09:02:00.000Z',
          },
          {
            eventId: 'evt-client-0001',
            entityType: 'workout_session',
            entityKey: '2026-12-28:upper_a',
            payload: { totalSets: 16 },
            clientUpdatedAt: '2026-12-28T09:01:00.000Z',
          },
        ],
      }),
    });
    expect(clientPushRes.status).toBe(200);
    const clientPush = SyncPushResponseSchema.parse(await clientPushRes.json());
    expect(clientPush.acceptedCount).toBe(2);
    expect(clientPush.duplicateCount).toBe(1);
    expect(clientPush.latestSeq).toBe(2);
    expect(clientPush.events).toEqual([
      { eventId: 'evt-client-0001', serverSeq: 1, duplicate: false },
      { eventId: 'evt-client-0002', serverSeq: 2, duplicate: false },
      { eventId: 'evt-client-0001', serverSeq: 1, duplicate: true },
    ]);

    // Re-pushing existing eventId across requests is idempotent.
    const dupRes = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-client-0002',
            entityType: 'body_checkin',
            entityKey: '2026-12-28',
            payload: { weightKg: 78.4 },
            clientUpdatedAt: '2026-12-28T09:02:00.000Z',
          },
        ],
      }),
    });
    expect(dupRes.status).toBe(200);
    const dupPush = SyncPushResponseSchema.parse(await dupRes.json());
    expect(dupPush.acceptedCount).toBe(0);
    expect(dupPush.duplicateCount).toBe(1);
    expect(dupPush.events[0]).toEqual({
      eventId: 'evt-client-0002',
      serverSeq: 2,
      duplicate: true,
    });

    // Hub CAN write ai_plan, ai_coach, and tombstones (deleted: true, payload: null).
    const hubPushRes = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-hub-plan-0003',
            entityType: 'ai_plan',
            entityKey: 'current',
            payload: { revision: 'rev-1', summary: 'Hold top set weight' },
            clientUpdatedAt: '2026-12-28T09:03:00.000Z',
          },
          {
            eventId: 'evt-hub-coach-0004',
            entityType: 'ai_coach',
            entityKey: 'current',
            payload: { revision: 'rev-1', headline: 'Recovery looks great' },
            clientUpdatedAt: '2026-12-28T09:04:00.000Z',
          },
          {
            eventId: 'evt-hub-del-0005',
            entityType: 'diet_log',
            entityKey: '2026-12-27',
            payload: null,
            deleted: true,
            clientUpdatedAt: '2026-12-28T09:05:00.000Z',
          },
        ],
      }),
    });
    expect(hubPushRes.status).toBe(200);
    const hubPush = SyncPushResponseSchema.parse(await hubPushRes.json());
    expect(hubPush.acceptedCount).toBe(3);
    expect(hubPush.latestSeq).toBe(5);

    // Cursor pagination: pull 2 at a time from client.
    const page1 = SyncPullResponseSchema.parse(
      await (
        await sendRequest(harness, '/sync/pull?after=0&limit=2', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).json(),
    );
    expect(page1.events.map((e) => e.serverSeq)).toEqual([1, 2]);
    expect(page1.hasMore).toBe(true);
    expect(page1.latestSeq).toBe(5);

    const page2 = SyncPullResponseSchema.parse(
      await (
        await sendRequest(harness, '/sync/pull?after=2&limit=2', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).json(),
    );
    expect(page2.events.map((e) => e.serverSeq)).toEqual([3, 4]);
    expect(page2.events.map((e) => e.entityType)).toEqual([
      'ai_plan',
      'ai_coach',
    ]);
    expect(page2.hasMore).toBe(true);

    const page3 = SyncPullResponseSchema.parse(
      await (
        await sendRequest(harness, '/sync/pull?after=4&limit=2', {
          method: 'GET',
          headers: { Authorization: `Bearer ${client.deviceToken}` },
        })
      ).json(),
    );
    expect(page3.events.map((e) => e.serverSeq)).toEqual([5]);
    expect(page3.events[0]!.deleted).toBe(true);
    expect(page3.events[0]!.payload).toBeNull();
    expect(page3.hasMore).toBe(false);
    expect(page3.latestSeq).toBe(5);
  });

  it('rejects secret payloads and bodies larger than 1 MiB', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );

    const secretPush = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-secret-0001',
            entityType: 'profile_snapshot',
            entityKey: 'profile',
            payload: { note: 'github_pat_11SECRETVALUE12345' },
            clientUpdatedAt: '2026-12-28T09:00:00.000Z',
          },
        ],
      }),
    });
    expect(secretPush.status).toBe(400);

    const hugeString = 'x'.repeat(MAX_SYNC_PUSH_BODY_BYTES + 1024);
    const oversizedPush = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-oversized-01',
            entityType: 'workout_session',
            entityKey: 'big',
            payload: { blob: hugeString },
            clientUpdatedAt: '2026-12-28T09:00:00.000Z',
          },
        ],
      }),
    });
    expect(oversizedPush.status).toBe(413);
  });

  it('rejects /sync/push with 401 when the device is revoked mid-request body stream', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    const client = await pairClient(
      harness,
      hub.deviceToken,
      'phone-race',
      'Race Phone',
    );
    const { socket: hubWs } = await connectWebSocket(harness, hub.deviceToken);

    const payloadBytes = new TextEncoder().encode(
      JSON.stringify({
        events: [
          {
            eventId: 'evt-midstream-01',
            entityType: 'workout_session',
            entityKey: '2026-12-28:upper',
            payload: { sets: 8 },
            clientUpdatedAt: '2026-12-28T09:20:00.000Z',
          },
        ],
      }),
    );

    const splitIndex = Math.floor(payloadBytes.length / 2);
    let step = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (step === 0) {
          step = 1;
          controller.enqueue(payloadBytes.slice(0, splitIndex));
          return;
        }
        if (step === 1) {
          step = 2;
          const revokeRes = await sendRequest(harness, '/devices/revoke', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${hub.deviceToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ deviceId: 'phone-race' }),
          });
          expect(revokeRes.status).toBe(200);
          controller.enqueue(payloadBytes.slice(splitIndex));
          controller.close();
        }
      },
    });

    const pushRequest = new Request(`${BASE_URL}/sync/push`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${client.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: stream,
      // @ts-expect-error Node/Undici requires duplex: 'half' for ReadableStream request bodies.
      duplex: 'half',
    });

    const pushRes = await relayWorker.fetch!(
      pushRequest,
      harness.env,
      {} as ExecutionContext,
    );
    expect(pushRes.status).toBe(401);

    const pullRes = SyncPullResponseSchema.parse(
      await (
        await sendRequest(harness, '/sync/pull?after=0', {
          method: 'GET',
          headers: { Authorization: `Bearer ${hub.deviceToken}` },
        })
      ).json(),
    );
    expect(pullRes.events).toHaveLength(0);
    expect(hubWs.sentMessages).toHaveLength(0);
  });
});

describe('WebSocket tickets, hibernation ping/pong, and sync_available broadcast', () => {
  it('enforces one-time consumption, 30s expiration, origin check, and hashed storage', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );

    // Issue ticket and verify only SHA-256 hash is stored in SQLite.
    const ticketRes = await sendRequest(harness, '/ws/ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${hub.deviceToken}` },
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = WsTicketResponseSchema.parse(await ticketRes.json());

    const storedTickets = harness.db
      .prepare('SELECT ticket_hash FROM ws_tickets')
      .all() as Array<{ ticket_hash: string }>;
    expect(storedTickets).toHaveLength(1);
    expect(storedTickets[0]!.ticket_hash).toBe(await sha256Hex(ticket));
    expect(storedTickets[0]!.ticket_hash).not.toBe(ticket);

    // Missing Upgrade header -> 426.
    const noUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(ticket)}`,
      { method: 'GET' },
    );
    expect(noUpgrade.status).toBe(426);

    // Disallowed Origin -> 403 (ticket remains unconsumed).
    const badOrigin = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(ticket)}`,
      {
        method: 'GET',
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://evil.example',
        },
      },
    );
    expect(badOrigin.status).toBe(403);

    // Valid upgrade consumes the ticket.
    const okUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(ticket)}`,
      {
        method: 'GET',
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://gihwan-dev.github.io',
        },
      },
    );
    expect(okUpgrade.status).toBe(101);

    // Reusing the same ticket fails with 401.
    const reuseUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(ticket)}`,
      {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      },
    );
    expect(reuseUpgrade.status).toBe(401);

    // Expired ticket (> 30s) fails with 401.
    const expiringRes = await sendRequest(harness, '/ws/ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${hub.deviceToken}` },
    });
    const expiring = WsTicketResponseSchema.parse(await expiringRes.json());
    harness.advanceMs(31_000);

    const expiredUpgrade = await sendRequest(
      harness,
      `/ws?ticket=${encodeURIComponent(expiring.ticket)}`,
      {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      },
    );
    expect(expiredUpgrade.status).toBe(401);
  });

  it('responds to ping with pong and broadcasts sync_available only to other connected devices', async () => {
    const harness = createRelayTestHarness();
    const hub = HubBootstrapResponseSchema.parse(
      await (await bootstrapHub(harness)).json(),
    );
    const clientA = await pairClient(
      harness,
      hub.deviceToken,
      'phone-a',
      'Phone A',
    );
    const clientB = await pairClient(
      harness,
      hub.deviceToken,
      'phone-b',
      'Phone B',
    );

    const { socket: hubWs } = await connectWebSocket(harness, hub.deviceToken);
    const { socket: wsA } = await connectWebSocket(
      harness,
      clientA.deviceToken,
    );
    const { socket: wsB } = await connectWebSocket(
      harness,
      clientB.deviceToken,
    );

    // Hibernation ping -> pong.
    harness.hub.webSocketMessage(
      wsA as unknown as WebSocket,
      JSON.stringify({ type: 'ping', ts: 123456789 }),
    );
    expect(wsA.sentMessages).toHaveLength(1);
    expect(WsServerMessageSchema.parse(JSON.parse(wsA.sentMessages[0]!))).toEqual({
      type: 'pong',
      ts: 123456789,
    });

    // Malformed messages are ignored safely.
    harness.hub.webSocketMessage(wsA as unknown as WebSocket, 'not-json');
    harness.hub.webSocketMessage(
      wsA as unknown as WebSocket,
      JSON.stringify({ type: 'unknown' }),
    );
    expect(wsA.sentMessages).toHaveLength(1);

    // Client A pushes a new event -> hub and client B receive sync_available, client A does not.
    const pushRes = await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clientA.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-broadcast-01',
            entityType: 'workout_session',
            entityKey: '2026-12-28:lower_a',
            payload: { sets: 12 },
            clientUpdatedAt: '2026-12-28T09:15:00.000Z',
          },
        ],
      }),
    });
    expect(pushRes.status).toBe(200);

    expect(wsA.sentMessages).toHaveLength(1); // Only its earlier pong
    expect(hubWs.sentMessages).toHaveLength(1);
    expect(wsB.sentMessages).toHaveLength(1);

    const expectedBroadcast = {
      type: 'sync_available',
      latestSeq: 1,
      originDeviceId: 'phone-a',
    };
    expect(
      WsServerMessageSchema.parse(JSON.parse(hubWs.sentMessages[0]!)),
    ).toEqual(expectedBroadcast);
    expect(
      WsServerMessageSchema.parse(JSON.parse(wsB.sentMessages[0]!)),
    ).toEqual(expectedBroadcast);

    // Duplicate push (acceptedCount === 0) must NOT trigger another broadcast.
    await sendRequest(harness, '/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clientA.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        events: [
          {
            eventId: 'evt-broadcast-01',
            entityType: 'workout_session',
            entityKey: '2026-12-28:lower_a',
            payload: { sets: 12 },
            clientUpdatedAt: '2026-12-28T09:15:00.000Z',
          },
        ],
      }),
    });
    expect(hubWs.sentMessages).toHaveLength(1);
    expect(wsB.sentMessages).toHaveLength(1);
  });

  it('guards non-sendable RFC 6455 close codes in webSocketClose', () => {
    const harness = createRelayTestHarness();

    for (const forbiddenCode of [1005, 1006, 1015]) {
      const ws = new MockWebSocket();
      harness.hub.webSocketClose(
        ws as unknown as WebSocket,
        forbiddenCode,
        'internal',
        false,
      );
      expect(ws.closed).toBe(true);
      expect(ws.closeCode).toBe(1000);
    }

    const customWs = new MockWebSocket();
    harness.hub.webSocketClose(
      customWs as unknown as WebSocket,
      4001,
      'revoked',
      true,
    );
    expect(customWs.closed).toBe(true);
    expect(customWs.closeCode).toBe(4001);
    expect(customWs.closeReason).toBe('revoked');
  });
});

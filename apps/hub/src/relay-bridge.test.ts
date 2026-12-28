import type { StoredSyncEvent } from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryCredentialsStore } from './credentials';
import { HubDatabase } from './db';
import {
  RelayBridge,
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_CODE_TOKEN_ROTATED,
  type WebSocketCloseEventLike,
  type WebSocketLike,
  type WebSocketMessageEventLike,
} from './relay-bridge';

class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  readonly url: string;
  readonly sent: string[] = [];
  closed = false;

  private listeners: {
    open: Set<() => void>;
    message: Set<(e: WebSocketMessageEventLike) => void>;
    close: Set<(e?: WebSocketCloseEventLike) => void>;
    error: Set<(e: unknown) => void>;
  } = {
    open: new Set(),
    message: new Set(),
    close: new Set(),
    error: new Set(),
  };

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (e: WebSocketMessageEventLike) => void,
  ): void;
  addEventListener(
    type: 'close',
    listener: (e?: WebSocketCloseEventLike) => void,
  ): void;
  addEventListener(type: 'error', listener: (e: unknown) => void): void;
  addEventListener(type: keyof FakeWebSocket['listeners'], listener: never): void {
    (this.listeners[type] as Set<unknown>).add(listener);
  }

  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(
    type: 'message',
    listener: (e: WebSocketMessageEventLike) => void,
  ): void;
  removeEventListener(
    type: 'close',
    listener: (e?: WebSocketCloseEventLike) => void,
  ): void;
  removeEventListener(type: 'error', listener: (e: unknown) => void): void;
  removeEventListener(
    type: keyof FakeWebSocket['listeners'],
    listener: never,
  ): void {
    (this.listeners[type] as Set<unknown>).delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.readyState = 3;
    for (const fn of [...this.listeners.close]) fn({ code, reason });
  }

  emitOpen(): void {
    this.readyState = 1;
    for (const fn of [...this.listeners.open]) fn();
  }

  emitMessage(data: unknown): void {
    const serialized = typeof data === 'string' ? data : JSON.stringify(data);
    for (const fn of [...this.listeners.message]) fn({ data: serialized });
  }

  emitServerClose(code: number = 1006, reason: string = ''): void {
    this.readyState = 3;
    for (const fn of [...this.listeners.close]) fn({ code, reason });
  }

  emitError(err: unknown = new Error('socket_err')): void {
    for (const fn of [...this.listeners.error]) fn(err);
  }
}

function createFakeRelayFetch(initialEvents: StoredSyncEvent[] = []) {
  const remoteEvents: StoredSyncEvent[] = [...initialEvents];
  let nextSeq =
    remoteEvents.reduce((max, ev) => Math.max(max, ev.serverSeq), 0) + 1;
  let ticketCounter = 0;
  const pullCalls: string[] = [];
  const pushCalls: Array<{ events: unknown[] }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/sync/pull' && method === 'GET') {
      pullCalls.push(`${url.pathname}${url.search}`);
      const after = Number(url.searchParams.get('after') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '200');
      const matching = remoteEvents.filter((ev) => ev.serverSeq > after);
      const page = matching.slice(0, limit);
      const hasMore = matching.length > limit;
      const latestSeq = remoteEvents.reduce(
        (max, ev) => Math.max(max, ev.serverSeq),
        0,
      );
      return new Response(
        JSON.stringify({ events: page, latestSeq, hasMore }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname === '/sync/push' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        events: Array<{
          eventId: string;
          entityType: StoredSyncEvent['entityType'];
          entityKey: string;
          payload: Record<string, unknown> | null;
          clientUpdatedAt: string;
          deleted?: boolean;
        }>;
      };
      pushCalls.push(body);
      const acks = body.events.map((ev) => {
        const existing = remoteEvents.find((r) => r.eventId === ev.eventId);
        if (existing) {
          return {
            eventId: ev.eventId,
            serverSeq: existing.serverSeq,
            duplicate: true,
          };
        }
        const serverSeq = nextSeq++;
        remoteEvents.push({
          serverSeq,
          eventId: ev.eventId,
          deviceId: 'hub-primary',
          entityType: ev.entityType,
          entityKey: ev.entityKey,
          payload: ev.payload,
          deleted: Boolean(ev.deleted),
          clientUpdatedAt: ev.clientUpdatedAt,
          receivedAt: new Date().toISOString(),
        });
        return { eventId: ev.eventId, serverSeq, duplicate: false };
      });
      const latestSeq = remoteEvents.reduce(
        (max, ev) => Math.max(max, ev.serverSeq),
        0,
      );
      return new Response(
        JSON.stringify({
          acceptedCount: acks.filter((a) => !a.duplicate).length,
          duplicateCount: acks.filter((a) => a.duplicate).length,
          latestSeq,
          events: acks,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname === '/ws/ticket' && method === 'POST') {
      ticketCounter += 1;
      return new Response(
        JSON.stringify({
          ticket: `ticket_token_value_${String(ticketCounter).padStart(4, '0')}`,
          expiresAt: new Date(Date.now() + 30_000).toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname === '/pair/create' && method === 'POST') {
      return new Response(
        JSON.stringify({
          code: 'AB23CD',
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ error: 'Not found', code: 'not_found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return {
    fetchImpl,
    remoteEvents,
    pullCalls,
    pushCalls,
    addRemoteEvent(
      partial: Omit<StoredSyncEvent, 'serverSeq' | 'receivedAt'>,
    ): StoredSyncEvent {
      const ev: StoredSyncEvent = {
        ...partial,
        serverSeq: nextSeq++,
        receivedAt: new Date().toISOString(),
      };
      remoteEvents.push(ev);
      return ev;
    },
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number = 2_000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => {
  FakeWebSocket.instances = [];
  vi.restoreAllMocks();
});

describe('RelayBridge', () => {
  it('paginates /sync/pull until hasMore is false and pushes queued offline hub events', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'hub_device_token_1234567890',
    });

    const relay = createFakeRelayFetch([
      {
        serverSeq: 1,
        eventId: 'evt_pull_0001',
        deviceId: 'mobile-1',
        entityType: 'workout_session',
        entityKey: '2026-04-01:mon',
        payload: { dateISO: '2026-04-01', title: 'W1' },
        deleted: false,
        clientUpdatedAt: '2026-04-01T08:00:00.000Z',
        receivedAt: '2026-04-01T08:00:01.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_pull_0002',
        deviceId: 'mobile-1',
        entityType: 'body_checkin',
        entityKey: '2026-04-02',
        payload: { dateISO: '2026-04-02', jointPain: [] },
        deleted: false,
        clientUpdatedAt: '2026-04-02T08:00:00.000Z',
        receivedAt: '2026-04-02T08:00:01.000Z',
      },
      {
        serverSeq: 3,
        eventId: 'evt_pull_0003',
        deviceId: 'mobile-1',
        entityType: 'coach_request',
        entityKey: 'req-1',
        payload: { id: 'req-1', dateISO: '2026-04-03', note: '어깨 뻐근' },
        deleted: false,
        clientUpdatedAt: '2026-04-03T08:00:00.000Z',
        receivedAt: '2026-04-03T08:00:01.000Z',
      },
    ]);

    // Queue an offline local hub event before syncing
    db.recordLocalEvent({
      eventId: 'evt_hub_offline_plan',
      entityType: 'ai_plan',
      entityKey: 'current',
      payload: { schemaVersion: 1, revision: 'rev-offline' },
      clientUpdatedAt: '2026-04-03T09:00:00.000Z',
    });
    expect(db.countPendingOutbound()).toBe(1);

    const newEventsCallback = vi.fn();
    const bridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      pullLimit: 2,
      fetchImpl: relay.fetchImpl,
      WebSocketImpl: FakeWebSocket,
      onNewEvents: newEventsCallback,
    });

    const result = await bridge.syncNow();
    expect(relay.pullCalls).toEqual([
      '/sync/pull?after=0&limit=2',
      '/sync/pull?after=2&limit=2',
    ]);
    expect(result.pulledCount).toBe(3);
    expect(result.pushedCount).toBe(1);
    expect(db.getLastPulledSeq()).toBe(3);
    expect(db.countPendingOutbound()).toBe(0);
    expect(db.getSnapshot('ai_plan', 'current')?.latestServerSeq).toBe(4);
    expect(newEventsCallback).toHaveBeenCalledTimes(1);
    expect(newEventsCallback.mock.calls[0]?.[0]).toHaveLength(3);

    bridge.stop();
    db.close();
  });

  it('connects WebSocket via /ws/ticket, pulls immediately on sync_available, reconnects on drop, and cleans up on stop', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'hub_device_token_1234567890',
    });
    const relay = createFakeRelayFetch();
    const receivedBatches: StoredSyncEvent[][] = [];

    const bridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      pingIntervalMs: 60,
      reconnectDelaysMs: [30, 60],
      fetchImpl: relay.fetchImpl,
      WebSocketImpl: FakeWebSocket,
      onNewEvents: (evs) => receivedBatches.push(evs),
    });

    bridge.start();
    await waitForCondition(() => FakeWebSocket.instances.length === 1);

    const firstWs = FakeWebSocket.instances[0]!;
    expect(firstWs.url).toMatch(
      /^wss:\/\/relay\.example\.test\/ws\?ticket=ticket_token_value_0001$/,
    );

    firstWs.emitOpen();
    expect(bridge.getStatus().connected).toBe(true);

    // Ping should be sent periodically
    await waitForCondition(() => firstWs.sent.length >= 1);
    const firstPing = JSON.parse(firstWs.sent[0]!) as { type: string; ts: number };
    expect(firstPing.type).toBe('ping');
    expect(typeof firstPing.ts).toBe('number');

    // Remote device pushes new event and relay broadcasts sync_available
    relay.addRemoteEvent({
      eventId: 'evt_mobile_live_001',
      deviceId: 'mobile-live',
      entityType: 'workout_session',
      entityKey: '2026-04-12:sat',
      payload: { dateISO: '2026-04-12', title: '하체 볼륨' },
      deleted: false,
      clientUpdatedAt: '2026-04-12T11:00:00.000Z',
    });
    firstWs.emitMessage({
      type: 'sync_available',
      latestSeq: 1,
      originDeviceId: 'mobile-live',
    });

    await waitForCondition(() => db.getLastPulledSeq() === 1);
    expect(receivedBatches).toHaveLength(1);
    expect(db.getOverviewSnapshot().workouts[0]?.title).toBe('하체 볼륨');

    // Simulate network drop -> reconnect with fresh WS ticket
    firstWs.emitServerClose();
    expect(bridge.getStatus().connected).toBe(false);

    await waitForCondition(() => FakeWebSocket.instances.length === 2);
    const secondWs = FakeWebSocket.instances[1]!;
    expect(secondWs.url).toContain('ticket_token_value_0002');
    secondWs.emitOpen();
    expect(bridge.getStatus().connected).toBe(true);

    // stop() closes socket and prevents any further reconnects
    bridge.stop();
    expect(secondWs.closed).toBe(true);
    expect(bridge.getStatus().connected).toBe(false);

    await new Promise((r) => setTimeout(r, 120));
    expect(FakeWebSocket.instances.length).toBe(2);

    db.close();
  });

  it('halts reconnect loop on HTTP 401/403 and WS close codes 4001/4002 until re-bootstrapped (H3)', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'revoked_device_token_123456',
      bootstrapSecret: 'valid_bootstrap_secret_1234',
    });

    let pullAttempts = 0;
    let tokenValid = false;
    const authFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/hub/bootstrap' && method === 'POST') {
        tokenValid = true;
        return new Response(
          JSON.stringify({
            hubId: 'primary',
            deviceId: 'hub-primary',
            deviceToken: 'fresh_hub_token_9876543210',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (!tokenValid) {
        pullAttempts += 1;
        return new Response(
          JSON.stringify({ error: 'Device token revoked', code: 'unauthorized' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/pull') {
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/ws/ticket') {
        return new Response(
          JSON.stringify({
            ticket: 'ws_ticket_after_bootstrap_0001',
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: 'Not found', code: 'not_found' }), {
        status: 404,
      });
    };

    const bridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      reconnectDelaysMs: [20, 20],
      fetchImpl: authFetch,
      WebSocketImpl: FakeWebSocket,
    });

    bridge.start();
    await waitForCondition(() => bridge.getStatus().state === 'auth_error');
    expect(bridge.getStatus().authError).toContain('revoked');

    // Wait past multiple reconnect intervals; no retry should occur
    await new Promise((r) => setTimeout(r, 90));
    expect(pullAttempts).toBe(1);
    expect(FakeWebSocket.instances.length).toBe(0);

    // Re-bootstrap clears auth error and resets connectionState to disconnected before start()
    await bridge.bootstrapHub();
    expect(bridge.getStatus().authError).toBeNull();
    expect(bridge.getStatus().state).toBe('disconnected');
    bridge.start();
    await waitForCondition(() => FakeWebSocket.instances.length === 1);
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.emitOpen();
    expect(bridge.getStatus().connected).toBe(true);

    // WS close code 4001 (revoked) must halt reconnects
    ws1.emitServerClose(WS_CLOSE_CODE_REVOKED, 'revoked');
    expect(bridge.getStatus().state).toBe('auth_error');
    expect(bridge.getStatus().authError).toContain('4001');
    await new Promise((r) => setTimeout(r, 90));
    expect(FakeWebSocket.instances.length).toBe(1);

    // Explicit restart + WS close code 4002 (token_rotated) must also halt reconnects
    bridge.start();
    await waitForCondition(() => FakeWebSocket.instances.length === 2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.emitOpen();
    ws2.emitServerClose(WS_CLOSE_CODE_TOKEN_ROTATED, 'token_rotated');
    expect(bridge.getStatus().state).toBe('auth_error');
    expect(bridge.getStatus().authError).toContain('4002');
    await new Promise((r) => setTimeout(r, 90));
    expect(FakeWebSocket.instances.length).toBe(2);

    bridge.stop();
    db.close();
  });

  it('guards connectCycle races with generation counter, closes socket on error, and aborts hung fetches (M4)', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'hub_device_token_1234567890',
    });

    // 1. Fetch timeout aborts hung HTTP requests
    let abortedBySignal = false;
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          abortedBySignal = true;
          reject(new Error('Aborted'));
        });
      });

    const timeoutBridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      fetchTimeoutMs: 60,
      fetchImpl: hangingFetch,
      WebSocketImpl: FakeWebSocket,
    });

    await expect(timeoutBridge.syncNow()).rejects.toThrow(/Aborted/);
    expect(abortedBySignal).toBe(true);
    timeoutBridge.stop();

    // 2. Stale connectCycle cannot overwrite a newer socket, and onError closes the socket
    let releaseFirstTicket: (() => void) | null = null;
    let ticketCallCount = 0;
    const raceFetch: typeof fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/sync/pull') {
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/ws/ticket') {
        ticketCallCount += 1;
        const callId = ticketCallCount;
        if (callId === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstTicket = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            ticket: `ticket_race_token_000${callId}`,
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const raceBridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      reconnectDelaysMs: [500],
      fetchImpl: raceFetch,
      WebSocketImpl: FakeWebSocket,
    });

    raceBridge.start();
    await waitForCondition(() => releaseFirstTicket !== null);

    // Stop and restart before first cycle finishes /ws/ticket
    raceBridge.stop();
    raceBridge.start();
    await waitForCondition(() => FakeWebSocket.instances.length === 1);
    const activeWs = FakeWebSocket.instances[0]!;
    expect(activeWs.url).toContain('ticket_race_token_0002');
    activeWs.emitOpen();

    // Now release the stale first cycle; it must NOT create another WebSocket
    releaseFirstTicket!();
    await new Promise((r) => setTimeout(r, 40));
    expect(FakeWebSocket.instances.length).toBe(1);
    expect(raceBridge.getStatus().connected).toBe(true);

    // onError must explicitly close the socket via detachSocket(true)
    activeWs.emitError(new Error('network_drop'));
    expect(activeWs.closed).toBe(true);
    expect(raceBridge.getStatus().connected).toBe(false);

    raceBridge.stop();
    db.close();
  });
});

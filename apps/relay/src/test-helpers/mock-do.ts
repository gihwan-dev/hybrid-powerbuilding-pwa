import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { HubRuntimeOptions, RelayEnv } from '../env';
import { LiftlogHubDO } from '../hub-do';

export class MockWebSocket {
  readonly sentMessages: string[] = [];
  closed = false;
  closeCode: number | null = null;
  closeReason: string | null = null;
  private attachment: unknown = null;

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.closed) {
      throw new Error('WebSocket is closed');
    }
    if (typeof data === 'string') {
      this.sentMessages.push(data);
    } else if (data instanceof ArrayBuffer) {
      this.sentMessages.push(new TextDecoder().decode(new Uint8Array(data)));
    } else {
      this.sentMessages.push(
        new TextDecoder().decode(
          new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        ),
      );
    }
  }

  close(code: number = 1000, reason: string = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }

  serializeAttachment(value: unknown): void {
    this.attachment =
      value === undefined ? null : JSON.parse(JSON.stringify(value));
  }

  deserializeAttachment(): unknown {
    return this.attachment === null
      ? null
      : JSON.parse(JSON.stringify(this.attachment));
  }
}

class NodeSqlCursor<T extends Record<string, SqlStorageValue>> {
  private readonly rows: T[];
  readonly rowsRead: number;
  readonly rowsWritten: number;

  constructor(rows: T[], rowsRead: number, rowsWritten: number) {
    this.rows = rows;
    this.rowsRead = rowsRead;
    this.rowsWritten = rowsWritten;
  }

  toArray(): T[] {
    return this.rows.slice();
  }

  one(): T {
    if (this.rows.length !== 1) {
      throw new Error(`Expected exactly 1 row, got ${this.rows.length}`);
    }
    return this.rows[0]!;
  }

  [Symbol.iterator](): Iterator<T> {
    return this.rows[Symbol.iterator]();
  }
}

function createNodeSqlStorage(db: DatabaseSync): SqlStorage {
  return {
    exec<T extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: unknown[]
    ): SqlStorageCursor<T> {
      const trimmed = query.trim();
      const sqlParams = bindings as SQLInputValue[];

      // Handle multi-statement DDL scripts (used by schema initialization).
      const withoutTrailingSemicolon = trimmed.replace(/;\s*$/, '');
      if (sqlParams.length === 0 && withoutTrailingSemicolon.includes(';')) {
        db.exec(trimmed);
        return new NodeSqlCursor<T>([], 0, 0) as unknown as SqlStorageCursor<T>;
      }

      const stmt = db.prepare(trimmed);
      const upper = trimmed.toUpperCase();
      const returnsRows =
        upper.startsWith('SELECT') ||
        upper.startsWith('PRAGMA') ||
        upper.includes('RETURNING');

      if (returnsRows) {
        const rawRows = stmt.all(...sqlParams) as Array<Record<string, unknown>>;
        const plainRows = rawRows.map((row) => ({ ...row }) as T);
        const rowsWritten = upper.includes('RETURNING') ? plainRows.length : 0;
        return new NodeSqlCursor<T>(
          plainRows,
          plainRows.length,
          rowsWritten,
        ) as unknown as SqlStorageCursor<T>;
      }

      const info = stmt.run(...sqlParams);
      return new NodeSqlCursor<T>(
        [],
        0,
        Number(info.changes),
      ) as unknown as SqlStorageCursor<T>;
    },
  } as unknown as SqlStorage;
}

export interface RelayTestHarness {
  env: RelayEnv;
  hub: LiftlogHubDO;
  db: DatabaseSync;
  sockets: MockWebSocket[];
  nowMs: () => number;
  advanceMs: (deltaMs: number) => void;
  setNowMs: (nextMs: number) => void;
  lastAcceptedSocket: () => MockWebSocket;
}

export function createRelayTestHarness(config?: {
  bootstrapSecret?: string;
  allowedOrigins?: string;
  hubId?: string;
  initialNowMs?: number;
}): RelayTestHarness {
  const db = new DatabaseSync(':memory:');
  const sql = createNodeSqlStorage(db);
  let currentNowMs = config?.initialNowMs ?? Date.parse('2026-12-28T09:00:00.000Z');
  let txDepth = 0;

  const acceptedSockets: Array<{ socket: MockWebSocket; tags: string[] }> = [];
  const allSockets: MockWebSocket[] = [];

  const ctx = {
    id: { toString: () => config?.hubId ?? 'primary' },
    storage: {
      sql,
      transactionSync<T>(closure: () => T): T {
        const savepoint = `sp_${txDepth}`;
        if (txDepth === 0) {
          db.exec('BEGIN');
        } else {
          db.exec(`SAVEPOINT ${savepoint}`);
        }
        txDepth += 1;
        try {
          const result = closure();
          txDepth -= 1;
          if (txDepth === 0) {
            db.exec('COMMIT');
          } else {
            db.exec(`RELEASE SAVEPOINT ${savepoint}`);
          }
          return result;
        } catch (error) {
          txDepth -= 1;
          if (txDepth === 0) {
            db.exec('ROLLBACK');
          } else {
            db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          }
          throw error;
        }
      },
    },
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
      return callback();
    },
    acceptWebSocket(ws: WebSocket, tags?: string[]): void {
      const mockWs = ws as unknown as MockWebSocket;
      acceptedSockets.push({ socket: mockWs, tags: tags ?? [] });
    },
    getWebSockets(tag?: string): WebSocket[] {
      return acceptedSockets
        .filter((entry) => {
          if (entry.socket.closed) return false;
          if (!tag) return true;
          return entry.tags.includes(tag);
        })
        .map((entry) => entry.socket as unknown as WebSocket);
    },
  } as unknown as DurableObjectState;

  const runtimeOptions: HubRuntimeOptions = {
    now: () => currentNowMs,
    createWebSocketUpgrade: () => {
      const server = new MockWebSocket();
      allSockets.push(server);
      // Node's global Response forbids status 101, so test harness creates a
      // lightweight Response-like 101 object carrying the mock socket.
      const fakeResponse = {
        status: 101,
        statusText: 'Switching Protocols',
        ok: true,
        headers: new Headers(),
        webSocket: server,
      } as unknown as Response;
      return {
        server: server as unknown as WebSocket,
        response: fakeResponse,
      };
    },
  };

  let hubInstance: LiftlogHubDO | null = null;

  const env: RelayEnv = {
    RELAY_BOOTSTRAP_SECRET:
      config && 'bootstrapSecret' in config
        ? config.bootstrapSecret
        : 'test-bootstrap-secret-value-2026',
    ALLOWED_ORIGINS: config?.allowedOrigins,
    HUB_ID: config?.hubId ?? 'primary',
    LIFTLOG_HUB: {
      idFromName(name: string) {
        return { toString: () => name } as unknown as DurableObjectId;
      },
      get(_id: DurableObjectId) {
        if (!hubInstance) {
          hubInstance = new LiftlogHubDO(ctx, env, runtimeOptions);
        }
        return {
          fetch: (input: RequestInfo | URL, init?: RequestInit) => {
            const req =
              input instanceof Request ? input : new Request(input, init);
            return hubInstance!.fetch(req);
          },
        } as unknown as DurableObjectStub;
      },
    } as unknown as DurableObjectNamespace,
  };

  hubInstance = new LiftlogHubDO(ctx, env, runtimeOptions);

  return {
    env,
    hub: hubInstance,
    db,
    sockets: allSockets,
    nowMs: () => currentNowMs,
    advanceMs: (deltaMs: number) => {
      currentNowMs += deltaMs;
    },
    setNowMs: (nextMs: number) => {
      currentNowMs = nextMs;
    },
    lastAcceptedSocket: () => {
      const last = allSockets[allSockets.length - 1];
      if (!last) {
        throw new Error('No WebSocket has been upgraded yet');
      }
      return last;
    },
  };
}

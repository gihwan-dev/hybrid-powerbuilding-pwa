import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface HubCredentials {
  deviceToken?: string;
  bootstrapSecret?: string;
}

export interface CredentialsStore {
  getDeviceToken(): string | null;
  setDeviceToken(token: string | null): void;
  getBootstrapSecret(): string | null;
  setBootstrapSecret(secret: string | null): void;
  getFilePath(): string | null;
}

export interface FileCredentialsStoreOptions {
  filePath: string;
  allowEnvOverride?: boolean;
  env?: NodeJS.ProcessEnv;
}

function normalizeSecret(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Stores relay secrets in a dedicated 0600 file (or reads from env vars),
 * completely isolated from the SQLite database.
 */
export class FileCredentialsStore implements CredentialsStore {
  private readonly filePath: string;
  private readonly allowEnvOverride: boolean;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: FileCredentialsStoreOptions) {
    this.filePath = path.resolve(options.filePath);
    this.allowEnvOverride = options.allowEnvOverride ?? true;
    this.env = options.env ?? process.env;
  }

  getFilePath(): string {
    return this.filePath;
  }

  private readFromDisk(): HubCredentials {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const deviceToken = normalizeSecret(parsed.deviceToken);
      const bootstrapSecret = normalizeSecret(parsed.bootstrapSecret);
      return {
        ...(deviceToken ? { deviceToken } : {}),
        ...(bootstrapSecret ? { bootstrapSecret } : {}),
      };
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return {};
      }
      throw new Error('Failed to read hub credentials file');
    }
  }

  private writeToDisk(next: HubCredentials): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Ignore chmod failures on filesystems that do not support POSIX modes
    }

    const sanitized: HubCredentials = {};
    const deviceToken = normalizeSecret(next.deviceToken);
    const bootstrapSecret = normalizeSecret(next.bootstrapSecret);
    if (deviceToken) sanitized.deviceToken = deviceToken;
    if (bootstrapSecret) sanitized.bootstrapSecret = bootstrapSecret;

    const tmpName = `.credentials.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    const serialized = `${JSON.stringify(sanitized, null, 2)}\n`;

    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.filePath);
    fs.chmodSync(this.filePath, 0o600);
  }

  getDeviceToken(): string | null {
    if (this.allowEnvOverride) {
      const fromEnv = normalizeSecret(this.env.LIFTLOG_RELAY_DEVICE_TOKEN);
      if (fromEnv) return fromEnv;
    }
    return this.readFromDisk().deviceToken ?? null;
  }

  setDeviceToken(token: string | null): void {
    const current = this.readFromDisk();
    const normalized = normalizeSecret(token);
    if (normalized) {
      current.deviceToken = normalized;
    } else {
      delete current.deviceToken;
    }
    this.writeToDisk(current);
  }

  getBootstrapSecret(): string | null {
    if (this.allowEnvOverride) {
      const fromEnv = normalizeSecret(this.env.LIFTLOG_RELAY_BOOTSTRAP_SECRET);
      if (fromEnv) return fromEnv;
    }
    return this.readFromDisk().bootstrapSecret ?? null;
  }

  setBootstrapSecret(secret: string | null): void {
    const current = this.readFromDisk();
    const normalized = normalizeSecret(secret);
    if (normalized) {
      current.bootstrapSecret = normalized;
    } else {
      delete current.bootstrapSecret;
    }
    this.writeToDisk(current);
  }
}

export class MemoryCredentialsStore implements CredentialsStore {
  private deviceToken: string | null;
  private bootstrapSecret: string | null;

  constructor(initial?: HubCredentials) {
    this.deviceToken = normalizeSecret(initial?.deviceToken);
    this.bootstrapSecret = normalizeSecret(initial?.bootstrapSecret);
  }

  getFilePath(): string | null {
    return null;
  }

  getDeviceToken(): string | null {
    return this.deviceToken;
  }

  setDeviceToken(token: string | null): void {
    this.deviceToken = normalizeSecret(token);
  }

  getBootstrapSecret(): string | null {
    return this.bootstrapSecret;
  }

  setBootstrapSecret(secret: string | null): void {
    this.bootstrapSecret = normalizeSecret(secret);
  }
}

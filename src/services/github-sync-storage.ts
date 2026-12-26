export const GITHUB_SYNC_CONFIG_KEY = 'liftlog_github_sync_config_v1';
export const DEVICE_ID_STORAGE_KEY = 'liftlog_device_id_v1';

export interface GitHubSyncConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}

export const DEFAULT_GITHUB_SYNC_CONFIG: GitHubSyncConfig = {
  owner: '',
  repo: '',
  branch: 'main',
  token: '',
};

const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{3,31}$/;

function resolveStorage(customStorage?: Storage | null): Storage | null {
  if (customStorage !== undefined) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeGitHubSyncConfig(
  input: Partial<GitHubSyncConfig> | null | undefined,
): GitHubSyncConfig {
  const owner = typeof input?.owner === 'string' ? input.owner.trim() : '';
  const repo = typeof input?.repo === 'string' ? input.repo.trim() : '';
  const rawBranch = typeof input?.branch === 'string' ? input.branch.trim() : '';
  const branch = rawBranch || 'main';
  const token = typeof input?.token === 'string' ? input.token.trim() : '';
  return { owner, repo, branch, token };
}

export function isGitHubSyncConfigured(config: GitHubSyncConfig): boolean {
  return Boolean(
    config.owner.trim() &&
      config.repo.trim() &&
      config.branch.trim() &&
      config.token.trim(),
  );
}

export function loadGitHubSyncConfig(
  customStorage?: Storage | null,
): GitHubSyncConfig {
  const storage = resolveStorage(customStorage);
  if (!storage) return { ...DEFAULT_GITHUB_SYNC_CONFIG };

  try {
    const raw = storage.getItem(GITHUB_SYNC_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_GITHUB_SYNC_CONFIG };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_GITHUB_SYNC_CONFIG };
    }
    return sanitizeGitHubSyncConfig(parsed as Partial<GitHubSyncConfig>);
  } catch {
    return { ...DEFAULT_GITHUB_SYNC_CONFIG };
  }
}

export function saveGitHubSyncConfig(
  config: GitHubSyncConfig,
  customStorage?: Storage | null,
): GitHubSyncConfig {
  const sanitized = sanitizeGitHubSyncConfig(config);
  const storage = resolveStorage(customStorage);
  if (storage) {
    try {
      storage.setItem(GITHUB_SYNC_CONFIG_KEY, JSON.stringify(sanitized));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return sanitized;
}

export function clearGitHubSyncConfig(customStorage?: Storage | null): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(GITHUB_SYNC_CONFIG_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function generateRandomDeviceId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(12);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let suffix = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    suffix += alphabet[byte % alphabet.length];
  }
  return `dev_${suffix}`;
}

export function getOrCreateDeviceId(customStorage?: Storage | null): string {
  const storage = resolveStorage(customStorage);
  if (storage) {
    try {
      const existing = storage.getItem(DEVICE_ID_STORAGE_KEY)?.trim();
      if (existing && DEVICE_ID_PATTERN.test(existing)) {
        return existing;
      }
    } catch {
      // Fall through to generation
    }
  }

  const created = generateRandomDeviceId();
  if (storage) {
    try {
      storage.setItem(DEVICE_ID_STORAGE_KEY, created);
    } catch {
      // Ignore storage write errors
    }
  }
  return created;
}

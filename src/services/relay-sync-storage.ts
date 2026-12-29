import {
  normalizePairingCode,
  type SyncEventInput,
} from '@liftlog/sync-protocol';

export const RELAY_SYNC_CONFIG_KEY = 'liftlog-relay-sync-config-v1';
export const RELAY_SYNC_META_KEY = 'liftlog-relay-sync-meta-v1';
export const RELAY_PENDING_EVENTS_KEY = 'liftlog-relay-pending-events-v1';
export const DEVICE_ID_STORAGE_KEY = 'liftlog_device_id_v1';

const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{3,31}$/;
const LEGACY_GITHUB_SYNC_KEY_PREFIXES = [
  'liftlog_github_sync_config',
  'liftlog-github-sync-config',
] as const;

export interface RelaySyncConfig {
  relayUrl: string;
  deviceId: string;
  deviceToken: string;
  deviceName: string;
  pairedAt: string | null;
  enabled: boolean;
}

export interface RelaySyncMeta {
  lastServerSeq: number;
  lastSyncAt: string | null;
  lastError: string | null;
  needsRepairing: boolean;
  initialPullCompleted: boolean;
  entityUpdatedAt: Record<string, string>;
  syncedHashes: Record<string, string>;
}

export interface PairingLinkPrefill {
  relayUrl?: string;
  code?: string;
  fromExternalLink?: boolean;
}

export const DEFAULT_RELAY_SYNC_CONFIG: RelaySyncConfig = {
  relayUrl: '',
  deviceId: '',
  deviceToken: '',
  deviceName: '',
  pairedAt: null,
  enabled: false,
};

export const DEFAULT_RELAY_SYNC_META: RelaySyncMeta = {
  lastServerSeq: 0,
  lastSyncAt: null,
  lastError: null,
  needsRepairing: false,
  initialPullCompleted: false,
  entityUpdatedAt: {},
  syncedHashes: {},
};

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

/**
 * Safely removes legacy GitHub PAT config entries from localStorage without
 * touching any user workout, diet, or Relay data.
 */
export function cleanupLegacyGitHubSyncStorage(
  customStorage?: Storage | null,
): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (
        key &&
        LEGACY_GITHUB_SYNC_KEY_PREFIXES.some((prefix) =>
          key.startsWith(prefix),
        )
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage enumeration errors
  }
}

export type RelayUrlValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

/**
 * Validates that a Relay URL uses https:// or local loopback http://127.0.0.1 / http://localhost.
 */
export function validateRelayUrl(rawUrl: string): RelayUrlValidation {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Relay 주소를 입력해 주세요.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: '올바른 Relay 주소 형식이 아니에요. https://로 시작하는 주소를 입력해 주세요.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Relay 주소에는 인증 정보를 포함할 수 없어요.',
    };
  }

  if (
    parsed.search ||
    parsed.hash ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return {
      ok: false,
      error: 'Relay 주소에는 쿼리스트링(?)이나 해시(#)를 포함할 수 없어요.',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  if (protocol === 'https:') {
    if (!hostname) {
      return { ok: false, error: '올바른 Relay 호스트 주소를 입력해 주세요.' };
    }
    return { ok: true, url: parsed.toString().replace(/\/+$/, '') };
  }

  if (
    protocol === 'http:' &&
    (hostname === '127.0.0.1' || hostname === 'localhost')
  ) {
    return { ok: true, url: parsed.toString().replace(/\/+$/, '') };
  }

  return {
    ok: false,
    error:
      '보안을 위해 https:// 주소 또는 로컬 개발용 http://127.0.0.1, http://localhost 주소만 사용할 수 있어요.',
  };
}

export function inferDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') {
    return '모바일 기기';
  }
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) {
    const modelMatch = /Android [^;]+;\s*([^)]+)\)/i.exec(ua);
    const rawModel = modelMatch?.[1]?.split('Build/')[0]?.trim();
    if (rawModel && rawModel.length >= 2 && rawModel.length <= 40) {
      return rawModel;
    }
    return 'Android 기기';
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac 브라우저';
  if (/Windows/i.test(ua)) return 'Windows 브라우저';
  return '내 기기';
}

export function sanitizeRelaySyncConfig(
  input: Partial<RelaySyncConfig> | null | undefined,
  customStorage?: Storage | null,
): RelaySyncConfig {
  const rawUrl = typeof input?.relayUrl === 'string' ? input.relayUrl.trim() : '';
  const urlValidation = rawUrl ? validateRelayUrl(rawUrl) : null;
  const relayUrl = urlValidation?.ok ? urlValidation.url : rawUrl.replace(/\/+$/, '');
  const deviceId =
    typeof input?.deviceId === 'string' && input.deviceId.trim().length > 0
      ? input.deviceId.trim()
      : getOrCreateDeviceId(customStorage);
  const deviceToken =
    typeof input?.deviceToken === 'string' ? input.deviceToken.trim() : '';
  const deviceName =
    typeof input?.deviceName === 'string' && input.deviceName.trim().length > 0
      ? input.deviceName.trim().slice(0, 80)
      : inferDefaultDeviceName();
  const pairedAt =
    typeof input?.pairedAt === 'string' && input.pairedAt.trim().length > 0
      ? input.pairedAt.trim()
      : null;
  const enabled = Boolean(input?.enabled);

  return {
    relayUrl,
    deviceId,
    deviceToken,
    deviceName,
    pairedAt,
    enabled,
  };
}

export function isRelaySyncConfigured(
  config: RelaySyncConfig | null | undefined,
): boolean {
  if (!config) return false;
  if (!config.enabled) return false;
  if (!config.deviceId.trim() || !config.deviceToken.trim()) return false;
  return validateRelayUrl(config.relayUrl).ok;
}

export function loadRelaySyncConfig(
  customStorage?: Storage | null,
): RelaySyncConfig {
  const storage = resolveStorage(customStorage);
  if (!storage) {
    return {
      ...DEFAULT_RELAY_SYNC_CONFIG,
      deviceId: getOrCreateDeviceId(customStorage),
      deviceName: inferDefaultDeviceName(),
    };
  }

  try {
    const raw = storage.getItem(RELAY_SYNC_CONFIG_KEY);
    if (!raw) {
      return {
        ...DEFAULT_RELAY_SYNC_CONFIG,
        deviceId: getOrCreateDeviceId(customStorage),
        deviceName: inferDefaultDeviceName(),
      };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return {
        ...DEFAULT_RELAY_SYNC_CONFIG,
        deviceId: getOrCreateDeviceId(customStorage),
        deviceName: inferDefaultDeviceName(),
      };
    }
    return sanitizeRelaySyncConfig(
      parsed as Partial<RelaySyncConfig>,
      customStorage,
    );
  } catch {
    return {
      ...DEFAULT_RELAY_SYNC_CONFIG,
      deviceId: getOrCreateDeviceId(customStorage),
      deviceName: inferDefaultDeviceName(),
    };
  }
}

export function saveRelaySyncConfig(
  config: RelaySyncConfig,
  customStorage?: Storage | null,
): RelaySyncConfig {
  const sanitized = sanitizeRelaySyncConfig(config, customStorage);
  const storage = resolveStorage(customStorage);
  if (storage) {
    try {
      storage.setItem(RELAY_SYNC_CONFIG_KEY, JSON.stringify(sanitized));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return sanitized;
}

export function clearRelaySyncConfig(customStorage?: Storage | null): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(RELAY_SYNC_CONFIG_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function disableRelaySyncForReauth(
  customStorage?: Storage | null,
): RelaySyncConfig {
  const current = loadRelaySyncConfig(customStorage);
  const next: RelaySyncConfig = {
    ...current,
    deviceToken: '',
    enabled: false,
  };
  return saveRelaySyncConfig(next, customStorage);
}

export function loadRelaySyncMeta(
  customStorage?: Storage | null,
): RelaySyncMeta {
  const storage = resolveStorage(customStorage);
  if (!storage) return { ...DEFAULT_RELAY_SYNC_META, entityUpdatedAt: {}, syncedHashes: {} };

  try {
    const raw = storage.getItem(RELAY_SYNC_META_KEY);
    if (!raw) {
      return {
        ...DEFAULT_RELAY_SYNC_META,
        entityUpdatedAt: {},
        syncedHashes: {},
      };
    }
    const parsed = JSON.parse(raw) as Partial<RelaySyncMeta> | null;
    if (!parsed || typeof parsed !== 'object') {
      return {
        ...DEFAULT_RELAY_SYNC_META,
        entityUpdatedAt: {},
        syncedHashes: {},
      };
    }

    const lastServerSeq =
      typeof parsed.lastServerSeq === 'number' &&
      Number.isSafeInteger(parsed.lastServerSeq) &&
      parsed.lastServerSeq >= 0
        ? parsed.lastServerSeq
        : 0;

    const entityUpdatedAt: Record<string, string> = {};
    if (parsed.entityUpdatedAt && typeof parsed.entityUpdatedAt === 'object') {
      for (const [k, v] of Object.entries(parsed.entityUpdatedAt)) {
        if (typeof v === 'string') entityUpdatedAt[k] = v;
      }
    }

    const syncedHashes: Record<string, string> = {};
    if (parsed.syncedHashes && typeof parsed.syncedHashes === 'object') {
      for (const [k, v] of Object.entries(parsed.syncedHashes)) {
        if (typeof v === 'string') syncedHashes[k] = v;
      }
    }

    const lastSyncAt =
      typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null;
    const initialPullCompleted =
      typeof parsed.initialPullCompleted === 'boolean'
        ? parsed.initialPullCompleted
        : Boolean(
            lastSyncAt !== null ||
              lastServerSeq > 0 ||
              Object.keys(syncedHashes).length > 0,
          );

    return {
      lastServerSeq,
      lastSyncAt,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      needsRepairing: Boolean(parsed.needsRepairing),
      initialPullCompleted,
      entityUpdatedAt,
      syncedHashes,
    };
  } catch {
    return {
      ...DEFAULT_RELAY_SYNC_META,
      entityUpdatedAt: {},
      syncedHashes: {},
    };
  }
}

export function saveRelaySyncMeta(
  meta: RelaySyncMeta,
  customStorage?: Storage | null,
): RelaySyncMeta {
  const storage = resolveStorage(customStorage);
  if (storage) {
    try {
      storage.setItem(RELAY_SYNC_META_KEY, JSON.stringify(meta));
    } catch {
      // Ignore storage write errors
    }
  }
  return meta;
}

export function clearRelaySyncMeta(customStorage?: Storage | null): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(RELAY_SYNC_META_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function loadPendingRelayEvents(
  customStorage?: Storage | null,
): SyncEventInput[] {
  const storage = resolveStorage(customStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(RELAY_PENDING_EVENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SyncEventInput =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SyncEventInput).eventId === 'string' &&
        typeof (item as SyncEventInput).entityType === 'string' &&
        typeof (item as SyncEventInput).entityKey === 'string' &&
        typeof (item as SyncEventInput).clientUpdatedAt === 'string',
    );
  } catch {
    return [];
  }
}

export function savePendingRelayEvents(
  events: readonly SyncEventInput[],
  customStorage?: Storage | null,
): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.setItem(RELAY_PENDING_EVENTS_KEY, JSON.stringify(events));
  } catch {
    // Ignore storage write errors
  }
}

export function clearPendingRelayEvents(customStorage?: Storage | null): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(RELAY_PENDING_EVENTS_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

/**
 * Detects whether the URL contains any pairing hash or query parameters,
 * regardless of whether those parameters are valid.
 */
export function hasPairingLinkParams(locationLike: {
  hash?: string;
  search?: string;
}): boolean {
  const rawHash = locationLike.hash ?? '';
  if (rawHash.startsWith('#pair')) {
    return true;
  }
  const rawSearch = locationLike.search ?? '';
  if (rawSearch) {
    const searchParams = new URLSearchParams(rawSearch);
    if (
      searchParams.has('pair') ||
      searchParams.has('relay') ||
      searchParams.has('code')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Parses pairing link parameters from either:
 * - Hash format: #pair?relay=https://...&code=AB23CD
 * - Query format: ?pair=1&relay=https://...&code=AB23CD
 */
export function parsePairingLinkParams(locationLike: {
  hash?: string;
  search?: string;
}): PairingLinkPrefill | null {
  let params: URLSearchParams | null = null;

  const rawHash = locationLike.hash ?? '';
  if (rawHash.startsWith('#pair')) {
    const queryIndex = rawHash.indexOf('?');
    if (queryIndex !== -1) {
      params = new URLSearchParams(rawHash.slice(queryIndex + 1));
    }
  }

  if (!params) {
    const rawSearch = locationLike.search ?? '';
    if (rawSearch) {
      const searchParams = new URLSearchParams(rawSearch);
      if (
        searchParams.get('pair') === '1' ||
        searchParams.has('code') ||
        searchParams.has('relay')
      ) {
        if (searchParams.get('pair') === '1' || (searchParams.has('relay') && searchParams.has('code'))) {
          params = searchParams;
        }
      }
    }
  }

  if (!params) return null;

  const rawRelay = params.get('relay')?.trim() ?? '';
  const rawCode = params.get('code')?.trim() ?? '';

  const prefill: PairingLinkPrefill = {};
  if (rawRelay) {
    const validated = validateRelayUrl(rawRelay);
    if (validated.ok) {
      prefill.relayUrl = validated.url;
    }
  }

  if (rawCode) {
    const normalized = normalizePairingCode(rawCode).slice(0, 6);
    if (normalized.length > 0) {
      prefill.code = normalized;
    }
  }

  if (!prefill.relayUrl && !prefill.code) {
    return null;
  }

  return prefill;
}

/**
 * Removes pairing query/hash parameters from the browser address bar without reloading.
 */
export function stripPairingParamsFromCurrentUrl(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return;
  }
  try {
    const current = new URL(window.location.href);
    let changed = false;

    for (const key of ['pair', 'relay', 'code']) {
      if (current.searchParams.has(key)) {
        current.searchParams.delete(key);
        changed = true;
      }
    }

    if (current.hash.startsWith('#pair')) {
      current.hash = '';
      changed = true;
    }

    if (changed) {
      const cleanUrl = `${current.pathname}${current.search}${current.hash}`;
      window.history.replaceState(window.history.state, '', cleanUrl || '/');
    }
  } catch {
    // Ignore history API errors in restricted environments
  }
}

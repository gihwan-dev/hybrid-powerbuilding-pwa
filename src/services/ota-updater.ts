import { Capacitor } from '@capacitor/core';
import {
  CapacitorUpdater,
  type AppReadyResult,
  type BundleId,
  type BundleInfo,
  type BundleListResult,
  type BundleStatus,
  type CurrentBundleResult,
  type DownloadOptions,
  type ListOptions,
  type UpdateFailedEvent,
} from '@capgo/capacitor-updater';
import { z } from 'zod';
import { create, type StoreApi } from 'zustand';
import packageJson from '../../package.json';
import { useWorkoutStore } from '../store/workout-store';

export const DEFAULT_OTA_MANIFEST_URL =
  'https://raw.githubusercontent.com/gihwan-dev/hybrid-powerbuilding-pwa/ota-manifest/latest.json';

export const DEFAULT_OTA_RELEASE_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest';

export const DEFAULT_OTA_CHECK_COOLDOWN_MS = 30 * 60 * 1000;

export const FALLBACK_PACKAGE_VERSION = packageJson.version;

export const FAILED_OTA_VERSIONS_STORAGE_KEY = 'liftlog_ota_failed_versions_v1';

const OTA_MANIFEST_ORIGIN = 'https://raw.githubusercontent.com';
const OTA_MANIFEST_PATH_PREFIX =
  '/gihwan-dev/hybrid-powerbuilding-pwa/ota-manifest/';
const OTA_GITHUB_ORIGIN = 'https://github.com';
const OTA_BUNDLE_PATH_PREFIX =
  '/gihwan-dev/hybrid-powerbuilding-pwa/releases/download/';
const OTA_RELEASE_PATH_PREFIX =
  '/gihwan-dev/hybrid-powerbuilding-pwa/releases/';
const MAX_STORED_FAILED_VERSIONS = 20;

const NUMERIC_VERSION_REGEX = /^\d+(?:\.\d+)*$/;
const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

function hasUnsafePath(rawUrl: string, parsed: URL): boolean {
  const normalizedInput = rawUrl.trim();
  const afterScheme = normalizedInput.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const pathStart = afterScheme.indexOf('/');
  const rawPath =
    pathStart >= 0
      ? (afterScheme.slice(pathStart).split(/[?#]/, 1)[0] ?? '')
      : '';

  if (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    parsed.pathname.includes('..') ||
    parsed.pathname.includes('\\')
  ) {
    return true;
  }

  try {
    const decodedRaw = decodeURIComponent(rawPath);
    const decodedParsed = decodeURIComponent(parsed.pathname);
    if (
      decodedRaw.includes('..') ||
      decodedRaw.includes('\\') ||
      decodedParsed.includes('..') ||
      decodedParsed.includes('\\')
    ) {
      return true;
    }
  } catch {
    return true;
  }

  return false;
}

function isTrustedHttpsPrefixUrl(
  rawUrl: string,
  expectedOrigin: string,
  expectedPathPrefix: string,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.origin !== expectedOrigin) return false;
    if (hasUnsafePath(rawUrl, parsed)) return false;

    return (
      parsed.pathname.startsWith(expectedPathPrefix) &&
      parsed.pathname.length > expectedPathPrefix.length
    );
  } catch {
    return false;
  }
}

export function isTrustedOtaManifestUrl(rawUrl: string): boolean {
  return isTrustedHttpsPrefixUrl(
    rawUrl,
    OTA_MANIFEST_ORIGIN,
    OTA_MANIFEST_PATH_PREFIX,
  );
}

export function isTrustedOtaBundleUrl(rawUrl: string): boolean {
  return isTrustedHttpsPrefixUrl(
    rawUrl,
    OTA_GITHUB_ORIGIN,
    OTA_BUNDLE_PATH_PREFIX,
  );
}

export function isTrustedOtaReleaseUrl(rawUrl: string): boolean {
  return isTrustedHttpsPrefixUrl(
    rawUrl,
    OTA_GITHUB_ORIGIN,
    OTA_RELEASE_PATH_PREFIX,
  );
}

export function isTrustedOtaUrl(rawUrl: string): boolean {
  return (
    isTrustedOtaManifestUrl(rawUrl) ||
    isTrustedOtaBundleUrl(rawUrl) ||
    isTrustedOtaReleaseUrl(rawUrl)
  );
}

export const OtaManifestSchema = z.object({
  schemaVersion: z.literal(1),
  version: z
    .string()
    .regex(NUMERIC_VERSION_REGEX, '숫자 점 표기 버전 형식이어야 해요'),
  minNativeVersion: z
    .string()
    .regex(NUMERIC_VERSION_REGEX, '숫자 점 표기 버전 형식이어야 해요'),
  bundleUrl: z
    .string()
    .url('유효한 URL 형식이어야 해요')
    .refine(isTrustedOtaBundleUrl, {
      message: '신뢰된 OTA 번들 HTTPS 경로만 허용돼요',
    }),
  checksum: z
    .string()
    .regex(SHA256_HEX_REGEX, 'SHA-256 64자리 16진수 체크섬이어야 해요')
    .transform((value) => value.toLowerCase()),
  publishedAt: z.string().min(1),
  releaseUrl: z
    .string()
    .url('유효한 URL 형식이어야 해요')
    .refine(isTrustedOtaReleaseUrl, {
      message: '신뢰된 릴리스 HTTPS 경로만 허용돼요',
    })
    .optional(),
  notes: z.string().optional(),
});

export type OtaManifest = z.infer<typeof OtaManifestSchema>;

export function parseAppVersion(raw: string | null | undefined): number[] | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replace(/^v/i, '');
  if (!NUMERIC_VERSION_REGEX.test(normalized)) return null;

  const parts = normalized.split('.').map((segment) => Number(segment));
  if (parts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    return null;
  }
  return parts;
}

export function compareAppVersions(
  left: string,
  right: string,
): -1 | 0 | 1 | null {
  const leftParts = parseAppVersion(left);
  const rightParts = parseAppVersion(right);
  if (!leftParts || !rightParts) return null;

  const maxLength = Math.max(leftParts.length, rightParts.length);
  for (let i = 0; i < maxLength; i += 1) {
    const a = leftParts[i] ?? 0;
    const b = rightParts[i] ?? 0;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
}

export type OtaStatus =
  | 'web'
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'up_to_date'
  | 'ready'
  | 'native_update_required'
  | 'error';

export interface ReadyOtaBundle {
  id: string;
  version: string;
  checksum: string;
  publishedAt: string;
  notes?: string;
}

export interface OtaUiSnapshot {
  isNative: boolean;
  status: OtaStatus;
  nativeVersion: string | null;
  nativeVersionError: boolean;
  bundleVersion: string;
  latestVersion: string | null;
  minNativeVersion: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
  readyBundle: ReadyOtaBundle | null;
  bannerDismissedVersion: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface OtaUiState extends OtaUiSnapshot {
  setSnapshot: (patch: Partial<OtaUiSnapshot>) => void;
  dismissBannerForVersion: (version: string) => void;
  reset: (initial?: Partial<OtaUiSnapshot>) => void;
}

function resolveEnvAppVersion(): { version: string; isExplicit: boolean } {
  const envVersion = import.meta.env.VITE_APP_VERSION?.trim();
  if (envVersion && parseAppVersion(envVersion)) {
    return { version: envVersion, isExplicit: true };
  }
  return { version: FALLBACK_PACKAGE_VERSION, isExplicit: false };
}

function createInitialOtaSnapshot(
  isNative: boolean = Capacitor.isNativePlatform(),
  bundleVersion: string = resolveEnvAppVersion().version,
): OtaUiSnapshot {
  return {
    isNative,
    status: isNative ? 'idle' : 'web',
    nativeVersion: null,
    nativeVersionError: false,
    bundleVersion,
    latestVersion: null,
    minNativeVersion: null,
    releaseUrl: null,
    releaseNotes: null,
    readyBundle: null,
    bannerDismissedVersion: null,
    lastCheckedAt: null,
    lastError: null,
  };
}

export function createOtaUiStore(initial?: Partial<OtaUiSnapshot>) {
  return create<OtaUiState>()((set) => ({
    ...createInitialOtaSnapshot(),
    ...initial,
    setSnapshot: (patch) => set((state) => ({ ...state, ...patch })),
    dismissBannerForVersion: (version) =>
      set({ bannerDismissedVersion: version }),
    reset: (override) =>
      set({
        ...createInitialOtaSnapshot(),
        ...override,
      }),
  }));
}

export const useOtaUiStore = createOtaUiStore();

export interface OtaPluginAdapter {
  notifyAppReady: () => Promise<AppReadyResult>;
  current: () => Promise<CurrentBundleResult>;
  list: (options?: ListOptions) => Promise<BundleListResult>;
  getFailedUpdate: () => Promise<UpdateFailedEvent | null>;
  download: (options: DownloadOptions) => Promise<BundleInfo>;
  set: (options: BundleId) => Promise<void>;
  delete?: (options: BundleId) => Promise<void>;
}

export interface OtaCheckResult {
  ok: boolean;
  status: OtaStatus;
  skipped?: boolean;
  manifest?: OtaManifest;
  readyBundle?: ReadyOtaBundle;
  error?: string;
}

export interface OtaApplyResult {
  ok: boolean;
  appliedVersion?: string;
  reason?: 'not_native' | 'no_ready_bundle' | 'active_workout' | 'apply_failed';
  error?: string;
}

export interface OtaBootResult {
  ok: boolean;
  skipped?: boolean;
  bundle?: BundleInfo;
  autoAppliedVersion?: string;
  restoredReadyBundle?: ReadyOtaBundle;
}

export interface OtaUpdaterOptions {
  updater?: OtaPluginAdapter;
  isNativePlatform?: () => boolean;
  fetchImpl?: typeof fetch;
  manifestUrl?: string;
  buildAppVersion?: string;
  hasExplicitBuildVersion?: boolean;
  cooldownMs?: number;
  nowMs?: () => number;
  isOnline?: () => boolean;
  hasActiveSession?: () => boolean;
  uiStore?: StoreApi<OtaUiState>;
  storage?: Storage | null;
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null;
}

function loadFailedVersions(storage: Storage | null): Set<string> {
  const result = new Set<string>();
  if (!storage) return result;
  try {
    const raw = storage.getItem(FAILED_OTA_VERSIONS_STORAGE_KEY);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string' && parseAppVersion(entry)) {
          result.add(entry.trim());
        }
      }
    }
  } catch {
    // Ignore corrupt local storage entries
  }
  return result;
}

function saveFailedVersions(
  storage: Storage | null,
  versions: Set<string>,
): void {
  if (!storage) return;
  try {
    const trimmed = Array.from(versions).slice(-MAX_STORED_FAILED_VERSIONS);
    storage.setItem(FAILED_OTA_VERSIONS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or security errors
  }
}

function buildCacheBustedUrl(baseUrl: string, timestampMs: number): string {
  const url = new URL(baseUrl);
  url.searchParams.set('t', String(timestampMs));
  return url.toString();
}

function isReusableLocalStatus(status: BundleStatus): boolean {
  return (
    status !== 'error' &&
    status !== 'deleted' &&
    status !== 'deleting' &&
    status !== 'downloading'
  );
}

function isReusableLocalBundle(
  bundle: BundleInfo,
  currentBundleId: string | null,
): boolean {
  if (!bundle.id || bundle.id === 'builtin') return false;
  if (currentBundleId && bundle.id === currentBundleId) return false;
  if (!parseAppVersion(bundle.version)) return false;
  return isReusableLocalStatus(bundle.status);
}

function findHighestPendingLocalBundle(
  bundles: readonly BundleInfo[],
  currentBundleId: string | null,
  currentBundleVersion: string,
  failedVersions: ReadonlySet<string>,
): BundleInfo | null {
  let best: BundleInfo | null = null;
  for (const bundle of bundles) {
    if (!isReusableLocalBundle(bundle, currentBundleId)) continue;
    if (failedVersions.has(bundle.version)) continue;

    const cmpCurrent = compareAppVersions(bundle.version, currentBundleVersion);
    if (cmpCurrent !== 1) continue;

    if (!best) {
      best = bundle;
      continue;
    }
    const cmpBest = compareAppVersions(bundle.version, best.version);
    if (cmpBest === 1) {
      best = bundle;
    }
  }
  return best;
}

function toReadyBundleFromLocal(
  bundle: BundleInfo,
  manifest?: OtaManifest,
): ReadyOtaBundle {
  return {
    id: bundle.id,
    version: manifest?.version ?? bundle.version,
    checksum: bundle.checksum || manifest?.checksum || '',
    publishedAt: manifest?.publishedAt ?? bundle.downloaded ?? '',
    ...(manifest?.notes ? { notes: manifest.notes } : {}),
  };
}

interface ResolvedVersionInfo {
  nativeVersion: string | null;
  bundleVersion: string;
  currentBundleId: string | null;
  currentOk: boolean;
}

function resolveVersionsFromCurrent(
  current: CurrentBundleResult | null,
  buildAppVersion: string,
  hasExplicitBuildVersion: boolean,
): ResolvedVersionInfo {
  const nativeRaw = current?.native?.trim() ?? '';
  const nativeVersion = parseAppVersion(nativeRaw) ? nativeRaw : null;

  const bundleId = current?.bundle?.id ?? null;
  const bundleRaw = current?.bundle?.version?.trim() ?? '';

  if (bundleId && bundleId !== 'builtin' && parseAppVersion(bundleRaw)) {
    return {
      nativeVersion,
      bundleVersion: bundleRaw,
      currentBundleId: bundleId,
      currentOk: nativeVersion !== null,
    };
  }

  if (hasExplicitBuildVersion && parseAppVersion(buildAppVersion)) {
    return {
      nativeVersion,
      bundleVersion: buildAppVersion,
      currentBundleId: bundleId,
      currentOk: nativeVersion !== null,
    };
  }

  if (nativeVersion) {
    return {
      nativeVersion,
      bundleVersion: nativeVersion,
      currentBundleId: bundleId,
      currentOk: true,
    };
  }

  return {
    nativeVersion: null,
    bundleVersion: buildAppVersion,
    currentBundleId: bundleId,
    currentOk: false,
  };
}

export function createOtaUpdater(options: OtaUpdaterOptions = {}) {
  const envVersionInfo = resolveEnvAppVersion();
  const updater: OtaPluginAdapter = options.updater ?? CapacitorUpdater;
  const checkNativePlatform =
    options.isNativePlatform ?? (() => Capacitor.isNativePlatform());
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const manifestUrl =
    options.manifestUrl ??
    import.meta.env.VITE_OTA_MANIFEST_URL?.trim() ??
    DEFAULT_OTA_MANIFEST_URL;
  const buildAppVersion = options.buildAppVersion ?? envVersionInfo.version;
  const hasExplicitBuildVersion =
    options.hasExplicitBuildVersion ??
    (options.buildAppVersion !== undefined ? true : envVersionInfo.isExplicit);
  const cooldownMs = options.cooldownMs ?? DEFAULT_OTA_CHECK_COOLDOWN_MS;
  const getNowMs = options.nowMs ?? (() => Date.now());
  const checkOnline = options.isOnline ?? defaultIsOnline;
  const hasActiveSession =
    options.hasActiveSession ??
    (() => useWorkoutStore.getState().activeSession !== null);
  const uiStore = options.uiStore ?? useOtaUiStore;
  const storage =
    options.storage !== undefined ? options.storage : getDefaultStorage();

  const failedVersions = loadFailedVersions(storage);
  let lastCheckAttemptMs: number | null = null;
  let activeCheckPromise: Promise<OtaCheckResult> | null = null;
  let activeCheckForce = false;
  let bootReconciled = false;
  let activeBootPromise: Promise<OtaBootResult> | null = null;

  function recordFailedVersion(version: string | null | undefined): void {
    if (!version || !parseAppVersion(version)) return;
    const trimmed = version.trim();
    if (!failedVersions.has(trimmed)) {
      failedVersions.add(trimmed);
      saveFailedVersions(storage, failedVersions);
    }
  }

  async function safeListBundles(): Promise<BundleInfo[]> {
    try {
      const result = await updater.list();
      return Array.isArray(result?.bundles) ? result.bundles : [];
    } catch {
      return [];
    }
  }

  async function syncFailedUpdates(bundles: readonly BundleInfo[]): Promise<void> {
    try {
      const failedEvent = await updater.getFailedUpdate();
      if (failedEvent?.bundle?.version) {
        recordFailedVersion(failedEvent.bundle.version);
      }
    } catch {
      // Ignore plugin errors when checking failed update history
    }

    for (const bundle of bundles) {
      if (bundle.status === 'error' && bundle.version) {
        recordFailedVersion(bundle.version);
      }
    }
  }

  async function refreshCurrentVersion(): Promise<ResolvedVersionInfo> {
    if (!checkNativePlatform()) {
      uiStore.getState().setSnapshot({
        isNative: false,
        status: 'web',
        nativeVersion: null,
        nativeVersionError: false,
        bundleVersion: buildAppVersion,
      });
      return {
        nativeVersion: null,
        bundleVersion: buildAppVersion,
        currentBundleId: null,
        currentOk: true,
      };
    }

    try {
      const current = await updater.current();
      const versions = resolveVersionsFromCurrent(
        current,
        buildAppVersion,
        hasExplicitBuildVersion,
      );
      uiStore.getState().setSnapshot({
        isNative: true,
        nativeVersion: versions.nativeVersion,
        nativeVersionError: versions.nativeVersion === null,
        bundleVersion: versions.bundleVersion,
      });
      return versions;
    } catch {
      const existingNative = uiStore.getState().nativeVersion;
      uiStore.getState().setSnapshot({
        isNative: true,
        nativeVersionError: existingNative === null,
        bundleVersion: uiStore.getState().bundleVersion || buildAppVersion,
      });
      return {
        nativeVersion: existingNative,
        bundleVersion: uiStore.getState().bundleVersion || buildAppVersion,
        currentBundleId: null,
        currentOk: false,
      };
    }
  }

  async function restorePendingLocalBundleIfAvailable(
    versions: ResolvedVersionInfo,
  ): Promise<ReadyOtaBundle | null> {
    const bundles = await safeListBundles();
    await syncFailedUpdates(bundles);

    const pending = findHighestPendingLocalBundle(
      bundles,
      versions.currentBundleId,
      versions.bundleVersion,
      failedVersions,
    );
    if (!pending) return null;

    const restored = toReadyBundleFromLocal(pending);
    uiStore.getState().setSnapshot({
      isNative: true,
      status: 'ready',
      readyBundle: restored,
      latestVersion: restored.version,
      lastError: null,
    });
    return restored;
  }

  async function runNotifyAppReady(): Promise<OtaBootResult> {
    if (!checkNativePlatform()) {
      uiStore.getState().setSnapshot({
        isNative: false,
        status: 'web',
        nativeVersion: null,
        nativeVersionError: false,
        bundleVersion: buildAppVersion,
      });
      return { ok: true, skipped: true };
    }

    let readyResult: AppReadyResult;
    try {
      readyResult = await updater.notifyAppReady();
    } catch {
      return { ok: false };
    }

    const versions = await refreshCurrentVersion();
    if (bootReconciled) {
      return { ok: true, bundle: readyResult.bundle };
    }
    bootReconciled = true;

    const bundles = await safeListBundles();
    await syncFailedUpdates(bundles);

    const pending = findHighestPendingLocalBundle(
      bundles,
      versions.currentBundleId,
      versions.bundleVersion,
      failedVersions,
    );

    if (!pending) {
      return { ok: true, bundle: readyResult.bundle };
    }

    const readyBundle = toReadyBundleFromLocal(pending);

    // Cold-start auto-apply when no workout session is in progress.
    if (!hasActiveSession()) {
      try {
        await updater.set({ id: pending.id });
        return {
          ok: true,
          bundle: readyResult.bundle,
          autoAppliedVersion: pending.version,
        };
      } catch {
        // Fall through and expose the local bundle for manual apply.
      }
    }

    uiStore.getState().setSnapshot({
      isNative: true,
      status: 'ready',
      readyBundle,
      latestVersion: readyBundle.version,
      lastError: null,
    });

    return {
      ok: true,
      bundle: readyResult.bundle,
      restoredReadyBundle: readyBundle,
    };
  }

  async function notifyAppReady(): Promise<OtaBootResult> {
    if (activeBootPromise) {
      return activeBootPromise;
    }
    const promise = runNotifyAppReady().finally(() => {
      activeBootPromise = null;
    });
    activeBootPromise = promise;
    return promise;
  }

  async function runCheck(): Promise<OtaCheckResult> {
    const prevState = uiStore.getState();
    if (activeBootPromise) {
      const bootResult = await activeBootPromise;
      if (bootResult.autoAppliedVersion) {
        return {
          ok: true,
          status: uiStore.getState().status,
          skipped: true,
        };
      }
    }

    const nowMs = getNowMs();
    const checkedIso = new Date(nowMs).toISOString();

    if (!checkOnline()) {
      const versions = await refreshCurrentVersion();
      const restored =
        prevState.readyBundle ??
        (await restorePendingLocalBundleIfAvailable(versions));

      if (activeCheckForce) {
        const error = '인터넷에 연결되어 있지 않아 업데이트를 확인하지 못했어요.';
        const status: OtaStatus = restored ? 'ready' : 'error';
        uiStore.getState().setSnapshot({
          isNative: true,
          lastCheckedAt: checkedIso,
          lastError: error,
          status,
          ...(restored ? { readyBundle: restored } : {}),
        });
        return {
          ok: false,
          status,
          ...(restored ? { readyBundle: restored } : {}),
          error,
        };
      }

      return {
        ok: true,
        status: restored ? 'ready' : prevState.status,
        skipped: true,
        ...(restored ? { readyBundle: restored } : {}),
      };
    }

    lastCheckAttemptMs = nowMs;
    uiStore.getState().setSnapshot({
      isNative: true,
      status: 'checking',
      lastError: null,
    });

    const versions = await refreshCurrentVersion();

    let manifest: OtaManifest;
    try {
      if (!isTrustedOtaManifestUrl(manifestUrl)) {
        throw new Error('신뢰된 업데이트 주소가 아니에요.');
      }
      const response = await fetchImpl(buildCacheBustedUrl(manifestUrl, nowMs), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        throw new Error(`매니페스트 응답 오류 (${response.status})`);
      }
      const rawJson: unknown = await response.json();
      const parsed = OtaManifestSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new Error('업데이트 매니페스트 형식이 올바르지 않아요.');
      }
      manifest = parsed.data;
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : '업데이트 정보를 불러오지 못했어요.';
      const restored =
        prevState.readyBundle ??
        (await restorePendingLocalBundleIfAvailable(versions));
      const fallbackStatus: OtaStatus = restored
        ? 'ready'
        : activeCheckForce
          ? 'error'
          : prevState.status === 'checking' || prevState.status === 'downloading'
            ? 'idle'
            : prevState.status;

      uiStore.getState().setSnapshot({
        isNative: true,
        status: fallbackStatus,
        lastCheckedAt: activeCheckForce ? checkedIso : prevState.lastCheckedAt,
        lastError: activeCheckForce ? message : null,
      });

      return {
        ok: false,
        status: fallbackStatus,
        ...(restored ? { readyBundle: restored } : {}),
        error: message,
      };
    }

    const resolvedReleaseUrl = manifest.releaseUrl ?? DEFAULT_OTA_RELEASE_URL;

    // 1. Distinguish unreadable native version from an actual old native APK.
    if (!versions.nativeVersion) {
      const error = '네이티브 앱 버전을 확인하지 못했어요.';
      const fallbackStatus: OtaStatus = prevState.readyBundle
        ? 'ready'
        : activeCheckForce
          ? 'error'
          : prevState.status === 'checking' || prevState.status === 'downloading'
            ? 'idle'
            : prevState.status;

      uiStore.getState().setSnapshot({
        isNative: true,
        nativeVersionError: true,
        status: fallbackStatus,
        lastCheckedAt: activeCheckForce ? checkedIso : prevState.lastCheckedAt,
        lastError: activeCheckForce ? error : null,
      });

      return {
        ok: false,
        status: fallbackStatus,
        manifest,
        error,
      };
    }

    // 2. Native compatibility guard: never download a JS bundle requiring a newer APK.
    const nativeComparison = compareAppVersions(
      versions.nativeVersion,
      manifest.minNativeVersion,
    );

    if (nativeComparison !== null && nativeComparison < 0) {
      uiStore.getState().setSnapshot({
        isNative: true,
        status: 'native_update_required',
        latestVersion: manifest.version,
        minNativeVersion: manifest.minNativeVersion,
        releaseUrl: resolvedReleaseUrl,
        releaseNotes: manifest.notes ?? null,
        lastCheckedAt: checkedIso,
        lastError: null,
      });
      return {
        ok: true,
        status: 'native_update_required',
        manifest,
      };
    }

    // 3. Compare current active JS bundle version against manifest version.
    const versionComparison = compareAppVersions(
      versions.bundleVersion,
      manifest.version,
    );
    if (versionComparison !== null && versionComparison >= 0) {
      uiStore.getState().setSnapshot({
        isNative: true,
        status: 'up_to_date',
        latestVersion: manifest.version,
        minNativeVersion: manifest.minNativeVersion,
        releaseUrl: resolvedReleaseUrl,
        releaseNotes: manifest.notes ?? null,
        readyBundle: null,
        lastCheckedAt: checkedIso,
        lastError: null,
      });
      return {
        ok: true,
        status: 'up_to_date',
        manifest,
      };
    }

    // 4. Inspect local bundles and rollback failure history BEFORE downloading.
    const localBundles = await safeListBundles();
    await syncFailedUpdates(localBundles);

    if (failedVersions.has(manifest.version)) {
      const error =
        '이전 적용에서 문제가 발생해 롤백된 버전이라 다시 받지 않았어요.';
      const currentReady = uiStore.getState().readyBundle;
      const keepReady =
        currentReady && currentReady.version !== manifest.version
          ? currentReady
          : null;
      const status: OtaStatus = keepReady
        ? 'ready'
        : activeCheckForce
          ? 'error'
          : 'up_to_date';

      uiStore.getState().setSnapshot({
        isNative: true,
        status,
        readyBundle: keepReady,
        latestVersion: manifest.version,
        minNativeVersion: manifest.minNativeVersion,
        releaseUrl: resolvedReleaseUrl,
        releaseNotes: manifest.notes ?? null,
        lastCheckedAt: checkedIso,
        lastError: activeCheckForce ? error : null,
      });
      return {
        ok: false,
        status,
        skipped: true,
        manifest,
        error,
      };
    }

    const matchingLocalBundle = localBundles.find(
      (bundle) =>
        bundle.version === manifest.version &&
        isReusableLocalBundle(bundle, versions.currentBundleId),
    );

    if (matchingLocalBundle) {
      const reusedReadyBundle = toReadyBundleFromLocal(
        matchingLocalBundle,
        manifest,
      );
      uiStore.getState().setSnapshot({
        isNative: true,
        status: 'ready',
        latestVersion: manifest.version,
        minNativeVersion: manifest.minNativeVersion,
        releaseUrl: resolvedReleaseUrl,
        releaseNotes: manifest.notes ?? null,
        readyBundle: reusedReadyBundle,
        lastCheckedAt: checkedIso,
        lastError: null,
      });
      return {
        ok: true,
        status: 'ready',
        manifest,
        readyBundle: reusedReadyBundle,
      };
    }

    // 5. Reuse already-staged bundle in memory for the same target version.
    const existingReady = uiStore.getState().readyBundle;
    if (existingReady && existingReady.version === manifest.version) {
      uiStore.getState().setSnapshot({
        isNative: true,
        status: 'ready',
        latestVersion: manifest.version,
        minNativeVersion: manifest.minNativeVersion,
        releaseUrl: resolvedReleaseUrl,
        releaseNotes: manifest.notes ?? null,
        lastCheckedAt: checkedIso,
        lastError: null,
      });
      return {
        ok: true,
        status: 'ready',
        manifest,
        readyBundle: existingReady,
      };
    }

    // 6. Download to local plugin storage only (no next(), no background reload).
    uiStore.getState().setSnapshot({
      isNative: true,
      status: 'downloading',
      latestVersion: manifest.version,
      minNativeVersion: manifest.minNativeVersion,
      releaseUrl: resolvedReleaseUrl,
      releaseNotes: manifest.notes ?? null,
      lastCheckedAt: checkedIso,
      lastError: null,
    });

    try {
      const downloaded = await updater.download({
        url: manifest.bundleUrl,
        version: manifest.version,
        checksum: manifest.checksum,
      });

      const readyBundle: ReadyOtaBundle = {
        id: downloaded.id,
        version: manifest.version,
        checksum: manifest.checksum,
        publishedAt: manifest.publishedAt,
        ...(manifest.notes ? { notes: manifest.notes } : {}),
      };

      uiStore.getState().setSnapshot({
        isNative: true,
        status: 'ready',
        readyBundle,
        lastCheckedAt: checkedIso,
        lastError: null,
      });

      return {
        ok: true,
        status: 'ready',
        manifest,
        readyBundle,
      };
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : '새 버전을 내려받지 못했어요.';
      const fallbackStatus: OtaStatus = prevState.readyBundle
        ? 'ready'
        : activeCheckForce
          ? 'error'
          : 'idle';

      uiStore.getState().setSnapshot({
        isNative: true,
        status: fallbackStatus,
        lastCheckedAt: checkedIso,
        lastError: activeCheckForce ? message : null,
      });

      return {
        ok: false,
        status: fallbackStatus,
        manifest,
        error: message,
      };
    }
  }

  async function checkForUpdates(params?: {
    force?: boolean;
  }): Promise<OtaCheckResult> {
    const force = Boolean(params?.force);

    if (!checkNativePlatform()) {
      uiStore.getState().setSnapshot({
        isNative: false,
        status: 'web',
        nativeVersion: null,
        nativeVersionError: false,
        bundleVersion: buildAppVersion,
      });
      return { ok: true, status: 'web', skipped: true };
    }

    if (activeCheckPromise) {
      if (force) {
        activeCheckForce = true;
      }
      return activeCheckPromise;
    }

    if (activeBootPromise) {
      const bootResult = await activeBootPromise;
      if (bootResult.autoAppliedVersion) {
        return {
          ok: true,
          status: uiStore.getState().status,
          skipped: true,
        };
      }
    }

    const nowMs = getNowMs();
    if (
      !force &&
      lastCheckAttemptMs !== null &&
      nowMs - lastCheckAttemptMs < cooldownMs
    ) {
      return {
        ok: true,
        status: uiStore.getState().status,
        skipped: true,
      };
    }

    activeCheckForce = force;
    const promise = runCheck().finally(() => {
      activeCheckPromise = null;
      activeCheckForce = false;
    });
    activeCheckPromise = promise;
    return promise;
  }

  async function applyReadyUpdate(): Promise<OtaApplyResult> {
    if (!checkNativePlatform()) {
      return { ok: false, reason: 'not_native' };
    }

    const readyBundle = uiStore.getState().readyBundle;
    if (!readyBundle) {
      return { ok: false, reason: 'no_ready_bundle' };
    }

    if (hasActiveSession()) {
      return {
        ok: false,
        reason: 'active_workout',
        error:
          '운동 진행 중에는 업데이트를 바로 적용할 수 없어요. 운동을 마친 뒤 적용해 주세요.',
      };
    }

    try {
      await updater.set({ id: readyBundle.id });
      return { ok: true, appliedVersion: readyBundle.version };
    } catch {
      return {
        ok: false,
        reason: 'apply_failed',
        error: '업데이트를 적용하지 못했어요. 앱을 다시 실행하면 자동으로 반영돼요.',
      };
    }
  }

  function resetCooldown(): void {
    lastCheckAttemptMs = null;
  }

  return {
    notifyAppReady,
    refreshCurrentVersion,
    checkForUpdates,
    applyReadyUpdate,
    resetCooldown,
    getFailedVersions: () => Array.from(failedVersions),
    getUiState: () => uiStore.getState(),
  };
}

export const otaUpdater = createOtaUpdater();

export function notifyOtaAppReady(): Promise<OtaBootResult> {
  return otaUpdater.notifyAppReady();
}

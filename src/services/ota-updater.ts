import { Capacitor } from '@capacitor/core';
import {
  CapacitorUpdater,
  type AppReadyResult,
  type BundleId,
  type BundleInfo,
  type CurrentBundleResult,
  type DownloadOptions,
  type MultiDelayConditions,
} from '@capgo/capacitor-updater';
import { z } from 'zod';
import { create, type StoreApi } from 'zustand';
import packageJson from '../../package.json';
import { useWorkoutStore } from '../store/workout-store';

export const DEFAULT_OTA_MANIFEST_URL =
  'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/latest.json';

export const DEFAULT_OTA_RELEASE_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest';

export const DEFAULT_OTA_CHECK_COOLDOWN_MS = 30 * 60 * 1000;

export const FALLBACK_PACKAGE_VERSION = packageJson.version;

const NUMERIC_VERSION_REGEX = /^\d+(?:\.\d+)*$/;
const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

export function isTrustedOtaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;

    if (parsed.origin === 'https://gihwan-dev.github.io') {
      return true;
    }

    if (
      parsed.origin === 'https://github.com' &&
      (parsed.pathname === '/gihwan-dev' ||
        parsed.pathname.startsWith('/gihwan-dev/'))
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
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
    .refine(isTrustedOtaUrl, {
      message: '신뢰된 HTTPS 출처의 번들 URL만 허용돼요',
    }),
  checksum: z
    .string()
    .regex(SHA256_HEX_REGEX, 'SHA-256 64자리 16진수 체크섬이어야 해요')
    .transform((value) => value.toLowerCase()),
  publishedAt: z.string().min(1),
  releaseUrl: z
    .string()
    .url('유효한 URL 형식이어야 해요')
    .refine(isTrustedOtaUrl, {
      message: '신뢰된 HTTPS 출처의 릴리스 URL만 허용돼요',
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
  download: (options: DownloadOptions) => Promise<BundleInfo>;
  next: (options: BundleId) => Promise<BundleInfo>;
  set: (options: BundleId) => Promise<void>;
  setMultiDelay?: (options: MultiDelayConditions) => Promise<void>;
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
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

function buildCacheBustedUrl(baseUrl: string, timestampMs: number): string {
  const url = new URL(baseUrl);
  url.searchParams.set('t', String(timestampMs));
  return url.toString();
}

function resolveVersionsFromCurrent(
  current: CurrentBundleResult | null,
  buildAppVersion: string,
  hasExplicitBuildVersion: boolean,
): { nativeVersion: string | null; bundleVersion: string } {
  const nativeRaw = current?.native?.trim() ?? '';
  const nativeVersion = parseAppVersion(nativeRaw) ? nativeRaw : null;

  const bundleId = current?.bundle?.id;
  const bundleRaw = current?.bundle?.version?.trim() ?? '';

  if (bundleId && bundleId !== 'builtin' && parseAppVersion(bundleRaw)) {
    return { nativeVersion, bundleVersion: bundleRaw };
  }

  if (hasExplicitBuildVersion && parseAppVersion(buildAppVersion)) {
    return { nativeVersion, bundleVersion: buildAppVersion };
  }

  if (nativeVersion) {
    return { nativeVersion, bundleVersion: nativeVersion };
  }

  return { nativeVersion, bundleVersion: buildAppVersion };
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

  let lastCheckAttemptMs: number | null = null;
  let activeCheckPromise: Promise<OtaCheckResult> | null = null;

  async function refreshCurrentVersion(): Promise<{
    nativeVersion: string | null;
    bundleVersion: string;
  }> {
    if (!checkNativePlatform()) {
      uiStore.getState().setSnapshot({
        isNative: false,
        status: 'web',
        nativeVersion: null,
        bundleVersion: buildAppVersion,
      });
      return { nativeVersion: null, bundleVersion: buildAppVersion };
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
        bundleVersion: versions.bundleVersion,
      });
      return versions;
    } catch {
      const fallback = {
        nativeVersion: uiStore.getState().nativeVersion,
        bundleVersion: buildAppVersion,
      };
      uiStore.getState().setSnapshot({
        isNative: true,
        bundleVersion: fallback.bundleVersion,
      });
      return fallback;
    }
  }

  async function notifyAppReady(): Promise<{
    ok: boolean;
    skipped?: boolean;
    bundle?: BundleInfo;
  }> {
    if (!checkNativePlatform()) {
      uiStore.getState().setSnapshot({
        isNative: false,
        status: 'web',
        nativeVersion: null,
        bundleVersion: buildAppVersion,
      });
      return { ok: true, skipped: true };
    }

    try {
      const result = await updater.notifyAppReady();
      void refreshCurrentVersion();
      return { ok: true, bundle: result.bundle };
    } catch {
      return { ok: false };
    }
  }

  async function runCheck(force: boolean): Promise<OtaCheckResult> {
    const prevState = uiStore.getState();
    const nowMs = getNowMs();
    const checkedIso = new Date(nowMs).toISOString();

    if (!checkOnline()) {
      if (force) {
        const error = '인터넷에 연결되어 있지 않아 업데이트를 확인하지 못했어요.';
        uiStore.getState().setSnapshot({
          isNative: true,
          lastCheckedAt: checkedIso,
          lastError: error,
          status: prevState.readyBundle ? 'ready' : 'error',
        });
        return {
          ok: false,
          status: prevState.readyBundle ? 'ready' : 'error',
          error,
        };
      }
      return {
        ok: true,
        status: prevState.status,
        skipped: true,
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
      if (!isTrustedOtaUrl(manifestUrl)) {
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
      const fallbackStatus: OtaStatus = prevState.readyBundle
        ? 'ready'
        : force
          ? 'error'
          : prevState.status === 'checking' || prevState.status === 'downloading'
            ? 'idle'
            : prevState.status;

      uiStore.getState().setSnapshot({
        isNative: true,
        status: fallbackStatus,
        lastCheckedAt: force ? checkedIso : prevState.lastCheckedAt,
        lastError: force ? message : null,
      });

      return {
        ok: false,
        status: fallbackStatus,
        error: message,
      };
    }

    const resolvedReleaseUrl = manifest.releaseUrl ?? DEFAULT_OTA_RELEASE_URL;

    // 1. Native compatibility guard: never download a JS bundle requiring a newer APK.
    const nativeComparison = versions.nativeVersion
      ? compareAppVersions(versions.nativeVersion, manifest.minNativeVersion)
      : null;

    if (nativeComparison === null || nativeComparison < 0) {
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

    // 2. Compare current active JS bundle version against manifest version.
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

    // 3. Reuse already-staged bundle for the same target version.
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

    // 4. Download in background and stage for next cold start (never auto-reload).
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

      await updater.next({ id: downloaded.id });

      // Keep the staged bundle deferred until cold start so backgrounding
      // during a workout never reloads the WebView unexpectedly.
      if (typeof updater.setMultiDelay === 'function') {
        try {
          await updater.setMultiDelay({
            delayConditions: [{ kind: 'kill' }],
          });
        } catch {
          // Non-fatal: bundle is already staged via next()
        }
      }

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
        : force
          ? 'error'
          : 'idle';

      uiStore.getState().setSnapshot({
        isNative: true,
        status: fallbackStatus,
        lastCheckedAt: checkedIso,
        lastError: force ? message : null,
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
        bundleVersion: buildAppVersion,
      });
      return { ok: true, status: 'web', skipped: true };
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

    if (activeCheckPromise) {
      return activeCheckPromise;
    }

    const promise = runCheck(force).finally(() => {
      activeCheckPromise = null;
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
    getUiState: () => uiStore.getState(),
  };
}

export const otaUpdater = createOtaUpdater();

export function notifyOtaAppReady(): Promise<{
  ok: boolean;
  skipped?: boolean;
  bundle?: BundleInfo;
}> {
  return otaUpdater.notifyAppReady();
}

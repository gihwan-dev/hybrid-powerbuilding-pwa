import { describe, expect, it, vi } from 'vitest';
import type {
  BundleInfo,
  CurrentBundleResult,
  UpdateFailedEvent,
} from '@capgo/capacitor-updater';
import {
  compareAppVersions,
  createOtaUiStore,
  createOtaUpdater,
  DEFAULT_OTA_CHECK_COOLDOWN_MS,
  DEFAULT_OTA_MANIFEST_URL,
  isTrustedOtaAssetUrl,
  isTrustedOtaReleaseUrl,
  OtaManifestSchema,
  parseAppVersion,
  type OtaPluginAdapter,
} from '../ota-updater';

const VALID_CHECKSUM = 'a'.repeat(64);

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    version: '1.1.0.17',
    minNativeVersion: '1.1.0.16',
    bundleUrl:
      'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.17.zip',
    checksum: VALID_CHECKSUM,
    publishedAt: '2026-12-28T06:00:00Z',
    releaseUrl:
      'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.17',
    notes: 'UI 개선 및 버그 수정',
    ...overrides,
  };
}

function makeBundle(overrides: Partial<BundleInfo> = {}): BundleInfo {
  return {
    id: 'bundle-id-17',
    version: '1.1.0.17',
    downloaded: '2026-12-28T06:01:00Z',
    checksum: VALID_CHECKSUM,
    status: 'success',
    ...overrides,
  };
}

function createMockUpdater(options: {
  currentResult?: CurrentBundleResult;
  bundles?: BundleInfo[];
  failedUpdate?: UpdateFailedEvent | null;
} = {}) {
  const currentResult = options.currentResult ?? {
    native: '1.1.0.16',
    bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
  };
  let failedOnce = options.failedUpdate ?? null;

  const adapter: OtaPluginAdapter & {
    notifyAppReady: ReturnType<typeof vi.fn>;
    current: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
    getFailedUpdate: ReturnType<typeof vi.fn>;
    download: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  } = {
    notifyAppReady: vi.fn().mockResolvedValue({ bundle: currentResult.bundle }),
    current: vi.fn().mockResolvedValue(currentResult),
    list: vi.fn().mockResolvedValue({ bundles: options.bundles ?? [] }),
    // Mirrors CapacitorUpdater's clear-on-read getFailedUpdate() behavior.
    getFailedUpdate: vi.fn().mockImplementation(async () => {
      const value = failedOnce;
      failedOnce = null;
      return value;
    }),
    download: vi.fn().mockResolvedValue(makeBundle()),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  return adapter;
}

function makeJsonFetch(body: unknown, status = 200): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response);
}

describe('parseAppVersion and compareAppVersions', () => {
  it('compares 4-part Liftlog versions numerically (1.1.0.9 < 1.1.0.10)', () => {
    expect(compareAppVersions('1.1.0.9', '1.1.0.10')).toBe(-1);
    expect(compareAppVersions('1.1.0.10', '1.1.0.9')).toBe(1);
    expect(compareAppVersions('1.1.0.16', '1.1.0.16')).toBe(0);
    expect(compareAppVersions('1.1.0', '1.1.0.0')).toBe(0);
    expect(compareAppVersions('1.1.0', '1.1.0.1')).toBe(-1);
    expect(compareAppVersions('v1.1.0.16', '1.1.0.16')).toBe(0);
  });

  it('safely returns null on invalid version strings', () => {
    expect(parseAppVersion('')).toBeNull();
    expect(parseAppVersion('builtin')).toBeNull();
    expect(parseAppVersion('1.1.0-beta')).toBeNull();
    expect(parseAppVersion('1..0')).toBeNull();
    expect(compareAppVersions('invalid', '1.1.0.16')).toBeNull();
    expect(compareAppVersions('1.1.0.16', '1.1.x')).toBeNull();
  });
});

describe('M2: strict OTA asset and release URL validation + OtaManifestSchema', () => {
  it('restricts OTA asset URLs to /hybrid-powerbuilding-pwa/ota/ on gihwan-dev.github.io', () => {
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(true);
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/latest.json',
      ),
    ).toBe(true);

    // Reject other repos, wrong paths, HTTP, spoofed subdomains, traversal, release host
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io/other-repo/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/index.html',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/../../other/bundle.zip',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaAssetUrl(
        'http://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaAssetUrl(
        'https://gihwan-dev.github.io.evil.com/hybrid-powerbuilding-pwa/ota/bundle.zip',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaAssetUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.16',
      ),
    ).toBe(false);
  });

  it('restricts releaseUrl to /gihwan-dev/hybrid-powerbuilding-pwa/releases/ on github.com', () => {
    expect(
      isTrustedOtaReleaseUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.16',
      ),
    ).toBe(true);
    expect(
      isTrustedOtaReleaseUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest',
      ),
    ).toBe(true);

    // Reject other repos under gihwan-dev, non-release paths, traversal, and github.io
    expect(
      isTrustedOtaReleaseUrl(
        'https://github.com/gihwan-dev/other-repo/releases/tag/v1.1.0.16',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaReleaseUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/issues/1',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaReleaseUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/../../other/releases/v1',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaReleaseUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(false);
  });

  it('validates manifest schema, checksum format, and rejects cross-repo URLs', () => {
    const upperChecksum = 'ABCDEF'.repeat(10) + '1234';
    const parsed = OtaManifestSchema.safeParse(
      makeManifest({ checksum: upperChecksum }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.checksum).toBe(upperChecksum.toLowerCase());
    }

    expect(
      OtaManifestSchema.safeParse(makeManifest({ schemaVersion: 2 })).success,
    ).toBe(false);
    expect(
      OtaManifestSchema.safeParse(makeManifest({ checksum: 'short' })).success,
    ).toBe(false);
    expect(
      OtaManifestSchema.safeParse(
        makeManifest({
          bundleUrl: 'https://gihwan-dev.github.io/other-repo/ota/bundle.zip',
        }),
      ).success,
    ).toBe(false);
    expect(
      OtaManifestSchema.safeParse(
        makeManifest({
          releaseUrl:
            'https://github.com/gihwan-dev/other-repo/releases/tag/v1.1.0.17',
        }),
      ).success,
    ).toBe(false);
  });
});

describe('createOtaUpdater (H1, H2, M1, L2)', () => {
  it('calls notifyAppReady on native boot and skips on web', async () => {
    const nativeAdapter = createMockUpdater();
    const nativeStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const nativeOta = createOtaUpdater({
      updater: nativeAdapter,
      isNativePlatform: () => true,
      buildAppVersion: '1.1.0.16',
      uiStore: nativeStore,
      storage: createMemoryStorage(),
    });

    const nativeRes = await nativeOta.notifyAppReady();
    expect(nativeRes.ok).toBe(true);
    expect(nativeAdapter.notifyAppReady).toHaveBeenCalledTimes(1);

    const webAdapter = createMockUpdater();
    const webStore = createOtaUiStore({ isNative: false, status: 'web' });
    const webOta = createOtaUpdater({
      updater: webAdapter,
      isNativePlatform: () => false,
      buildAppVersion: '1.1.0.16',
      uiStore: webStore,
      storage: createMemoryStorage(),
    });

    const webRes = await webOta.notifyAppReady();
    expect(webRes.skipped).toBe(true);
    expect(webAdapter.notifyAppReady).not.toHaveBeenCalled();
  });

  it('H2: auto-applies a newer local pending bundle on cold start when idle (!hasActiveSession)', async () => {
    const pendingBundle = makeBundle({
      id: 'local-pending-17',
      version: '1.1.0.17',
      status: 'success',
    });
    const adapter = createMockUpdater({
      bundles: [pendingBundle],
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => false,
      uiStore,
      storage: createMemoryStorage(),
    });

    const bootResult = await ota.notifyAppReady();
    expect(bootResult.ok).toBe(true);
    expect(bootResult.autoAppliedVersion).toBe('1.1.0.17');
    expect(adapter.notifyAppReady).toHaveBeenCalledTimes(1);
    expect(adapter.set).toHaveBeenCalledWith({ id: 'local-pending-17' });
  });

  it('H2: defers cold-start auto-apply when an active workout is restored and keeps readyBundle available offline', async () => {
    const pendingBundle = makeBundle({
      id: 'local-pending-17',
      version: '1.1.0.17',
      status: 'pending',
    });
    const adapter = createMockUpdater({
      bundles: [pendingBundle],
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      isOnline: () => false,
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => true,
      uiStore,
      storage: createMemoryStorage(),
    });

    const bootResult = await ota.notifyAppReady();
    expect(bootResult.ok).toBe(true);
    expect(bootResult.autoAppliedVersion).toBeUndefined();
    expect(bootResult.restoredReadyBundle?.id).toBe('local-pending-17');
    expect(adapter.set).not.toHaveBeenCalled();
    expect(uiStore.getState().status).toBe('ready');
    expect(uiStore.getState().readyBundle?.version).toBe('1.1.0.17');

    // Offline check preserves the locally restored ready bundle
    const offlineCheck = await ota.checkForUpdates({ force: false });
    expect(offlineCheck.status).toBe('ready');
    expect(uiStore.getState().readyBundle?.id).toBe('local-pending-17');
  });

  it('H1: reuses an already-downloaded local bundle from list() without re-downloading', async () => {
    const existingLocal = makeBundle({
      id: 'already-downloaded-17',
      version: '1.1.0.17',
      status: 'success',
    });
    const adapter = createMockUpdater({
      bundles: [existingLocal],
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const fetchImpl = makeJsonFetch(makeManifest({ version: '1.1.0.17' }));

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      uiStore,
      storage: createMemoryStorage(),
    });

    const result = await ota.checkForUpdates({ force: false });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('ready');
    expect(result.readyBundle?.id).toBe('already-downloaded-17');
    expect(adapter.list).toHaveBeenCalled();
    expect(adapter.download).not.toHaveBeenCalled();
    expect(adapter.set).not.toHaveBeenCalled();
  });

  it('H1: blocks re-downloading or auto-applying a version that previously failed/rolled back', async () => {
    const sharedStorage = createMemoryStorage();
    const failedBundle = makeBundle({
      id: 'failed-17',
      version: '1.1.0.17',
      status: 'error',
    });
    const adapter = createMockUpdater({
      bundles: [failedBundle],
      failedUpdate: { bundle: failedBundle },
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const fetchImpl = makeJsonFetch(makeManifest({ version: '1.1.0.17' }));

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => false,
      uiStore,
      storage: sharedStorage,
    });

    // Boot sees failed update and does not auto-apply it
    const bootRes = await ota.notifyAppReady();
    expect(bootRes.autoAppliedVersion).toBeUndefined();
    expect(adapter.set).not.toHaveBeenCalled();

    // Even on a second app instance (after Capgo's getFailedUpdate() cleared & autoDeleteFailed removed the bundle),
    // persisted failure history prevents infinite re-download of 1.1.0.17.
    const nextBootAdapter = createMockUpdater({
      bundles: [],
      failedUpdate: null,
    });
    const nextStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const nextBootOta = createOtaUpdater({
      updater: nextBootAdapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      uiStore: nextStore,
      storage: sharedStorage,
    });

    const checkRes = await nextBootOta.checkForUpdates({ force: true });
    expect(checkRes.ok).toBe(false);
    expect(checkRes.skipped).toBe(true);
    expect(nextBootAdapter.download).not.toHaveBeenCalled();
    expect(nextBootAdapter.set).not.toHaveBeenCalled();
    expect(nextStore.getState().readyBundle).toBeNull();
  });

  it('M1: does not misclassify updater.current() failure as native_update_required', async () => {
    const adapter = createMockUpdater();
    adapter.current.mockRejectedValue(new Error('plugin unavailable'));
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const fetchImpl = makeJsonFetch(
      makeManifest({ version: '1.1.0.17', minNativeVersion: '1.1.0.16' }),
    );

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      uiStore,
      storage: createMemoryStorage(),
    });

    const manualRes = await ota.checkForUpdates({ force: true });
    expect(manualRes.ok).toBe(false);
    expect(manualRes.status).toBe('error');
    expect(uiStore.getState().status).not.toBe('native_update_required');
    expect(uiStore.getState().nativeVersion).toBeNull();
    expect(uiStore.getState().nativeVersionError).toBe(true);
    expect(uiStore.getState().lastError).toBe(
      '네이티브 앱 버전을 확인하지 못했어요.',
    );
    expect(adapter.download).not.toHaveBeenCalled();
  });

  it('guards against incompatible native APK version (minNativeVersion) without downloading', async () => {
    const adapter = createMockUpdater({
      currentResult: {
        native: '1.1.0.15',
        bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
      },
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const manifest = makeManifest({
      version: '1.1.0.17',
      minNativeVersion: '1.1.0.16',
    });
    const fetchImpl = makeJsonFetch(manifest);

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.15',
      uiStore,
      storage: createMemoryStorage(),
    });

    const result = await ota.checkForUpdates({ force: true });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('native_update_required');
    expect(adapter.download).not.toHaveBeenCalled();
    expect(adapter.set).not.toHaveBeenCalled();
    expect(uiStore.getState().releaseUrl).toBe(manifest.releaseUrl);
    expect(uiStore.getState().minNativeVersion).toBe('1.1.0.16');
  });

  it('downloads without auto-reloading, and applies via set() only on explicit applyReadyUpdate() when idle', async () => {
    const adapter = createMockUpdater();
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const manifest = makeManifest({
      version: '1.1.0.17',
      minNativeVersion: '1.1.0.16',
    });
    const fetchImpl = makeJsonFetch(manifest);
    let workoutInProgress = true;

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => workoutInProgress,
      uiStore,
      storage: createMemoryStorage(),
    });

    const checkResult = await ota.checkForUpdates({ force: false });
    expect(checkResult.ok).toBe(true);
    expect(checkResult.status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining(DEFAULT_OTA_MANIFEST_URL),
      expect.objectContaining({ cache: 'no-store', method: 'GET' }),
    );
    expect(adapter.download).toHaveBeenCalledWith({
      url: manifest.bundleUrl,
      version: '1.1.0.17',
      checksum: VALID_CHECKSUM,
    });
    expect(adapter.set).not.toHaveBeenCalled();

    // Blocked while workout is active
    const blocked = await ota.applyReadyUpdate();
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toBe('active_workout');
    expect(adapter.set).not.toHaveBeenCalled();

    // Allowed after workout finishes
    workoutInProgress = false;
    const applied = await ota.applyReadyUpdate();
    expect(applied.ok).toBe(true);
    expect(applied.appliedVersion).toBe('1.1.0.17');
    expect(adapter.set).toHaveBeenCalledWith({ id: 'bundle-id-17' });
  });

  it('L2: promotes force flag when a manual check arrives during an in-flight auto check', async () => {
    const adapter = createMockUpdater();
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });

    let rejectFetch!: (reason?: unknown) => void;
    const deferredFetch = vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          rejectFetch = reject;
        }),
    ) as unknown as typeof fetch;

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl: deferredFetch,
      buildAppVersion: '1.1.0.16',
      uiStore,
      storage: createMemoryStorage(),
    });

    const autoPromise = ota.checkForUpdates({ force: false });
    const manualPromise = ota.checkForUpdates({ force: true });
    await vi.waitFor(() => {
      expect(deferredFetch).toHaveBeenCalledTimes(1);
    });

    rejectFetch(new Error('일시적인 네트워크 오류'));
    const [autoRes, manualRes] = await Promise.all([
      autoPromise,
      manualPromise,
    ]);

    expect(autoRes.ok).toBe(false);
    expect(manualRes.ok).toBe(false);
    expect(manualRes.status).toBe('error');
    expect(uiStore.getState().status).toBe('error');
    expect(uiStore.getState().lastError).toBe('일시적인 네트워크 오류');
  });

  it('enforces 30-minute cooldown for automatic checks while allowing forced manual checks', async () => {
    const adapter = createMockUpdater({
      currentResult: {
        native: '1.1.0.16',
        bundle: makeBundle({ id: 'b16', version: '1.1.0.16' }),
      },
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const fetchImpl = makeJsonFetch(makeManifest({ version: '1.1.0.16' }));
    let now = 1_700_000_000_000;

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      nowMs: () => now,
      uiStore,
      storage: createMemoryStorage(),
    });

    const first = await ota.checkForUpdates({ force: false });
    expect(first.status).toBe('up_to_date');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += 10 * 60 * 1000;
    const second = await ota.checkForUpdates({ force: false });
    expect(second.skipped).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const forced = await ota.checkForUpdates({ force: true });
    expect(forced.skipped).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    now += DEFAULT_OTA_CHECK_COOLDOWN_MS;
    const afterCooldown = await ota.checkForUpdates({ force: false });
    expect(afterCooldown.skipped).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('safely keeps the existing version when offline or manifest fetch fails', async () => {
    const adapter = createMockUpdater();
    const uiStore = createOtaUiStore({
      isNative: true,
      status: 'up_to_date',
      bundleVersion: '1.1.0.16',
    });
    const failingFetch = vi
      .fn()
      .mockRejectedValue(new Error('Network offline')) as unknown as typeof fetch;

    const offlineOta = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl: failingFetch,
      isOnline: () => false,
      buildAppVersion: '1.1.0.16',
      uiStore,
      storage: createMemoryStorage(),
    });

    const autoOffline = await offlineOta.checkForUpdates({ force: false });
    expect(autoOffline.ok).toBe(true);
    expect(autoOffline.skipped).toBe(true);
    expect(uiStore.getState().status).toBe('up_to_date');
    expect(uiStore.getState().lastError).toBeNull();

    const onlineFailingOta = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl: failingFetch,
      isOnline: () => true,
      buildAppVersion: '1.1.0.16',
      uiStore,
      storage: createMemoryStorage(),
    });

    const autoFail = await onlineFailingOta.checkForUpdates({ force: false });
    expect(autoFail.ok).toBe(false);
    expect(uiStore.getState().status).toBe('up_to_date');
    expect(uiStore.getState().lastError).toBeNull();
    expect(adapter.download).not.toHaveBeenCalled();

    const manualFail = await onlineFailingOta.checkForUpdates({ force: true });
    expect(manualFail.ok).toBe(false);
    expect(uiStore.getState().status).toBe('error');
    expect(uiStore.getState().lastError).toBeTruthy();
  });
});

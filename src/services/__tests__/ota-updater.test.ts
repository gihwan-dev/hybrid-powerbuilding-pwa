import { describe, expect, it, vi } from 'vitest';
import type { BundleInfo, CurrentBundleResult } from '@capgo/capacitor-updater';
import {
  compareAppVersions,
  createOtaUiStore,
  createOtaUpdater,
  DEFAULT_OTA_CHECK_COOLDOWN_MS,
  DEFAULT_OTA_MANIFEST_URL,
  isTrustedOtaUrl,
  OtaManifestSchema,
  parseAppVersion,
  type OtaPluginAdapter,
} from '../ota-updater';

const VALID_CHECKSUM = 'a'.repeat(64);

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

function createMockUpdater(
  currentResult: CurrentBundleResult = {
    native: '1.1.0.16',
    bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
  },
) {
  const adapter: OtaPluginAdapter & {
    notifyAppReady: ReturnType<typeof vi.fn>;
    current: ReturnType<typeof vi.fn>;
    download: ReturnType<typeof vi.fn>;
    next: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    setMultiDelay: ReturnType<typeof vi.fn>;
  } = {
    notifyAppReady: vi.fn().mockResolvedValue({ bundle: currentResult.bundle }),
    current: vi.fn().mockResolvedValue(currentResult),
    download: vi.fn().mockResolvedValue(makeBundle()),
    next: vi.fn().mockResolvedValue(makeBundle()),
    set: vi.fn().mockResolvedValue(undefined),
    setMultiDelay: vi.fn().mockResolvedValue(undefined),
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

describe('isTrustedOtaUrl and OtaManifestSchema', () => {
  it('accepts trusted HTTPS origins and rejects untrusted or spoofed URLs', () => {
    expect(
      isTrustedOtaUrl(
        'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(true);
    expect(
      isTrustedOtaUrl(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.16',
      ),
    ).toBe(true);

    expect(
      isTrustedOtaUrl(
        'http://gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle-1.1.0.16.zip',
      ),
    ).toBe(false);
    expect(
      isTrustedOtaUrl('https://gihwan-dev.github.io.evil.com/ota/bundle.zip'),
    ).toBe(false);
    expect(
      isTrustedOtaUrl('https://github.com/gihwan-dev-evil/repo/bundle.zip'),
    ).toBe(false);
    expect(
      isTrustedOtaUrl('https://github.com/gihwan-dev/../other/repo/bundle.zip'),
    ).toBe(false);
    expect(
      isTrustedOtaUrl(
        'https://user:pass@gihwan-dev.github.io/hybrid-powerbuilding-pwa/ota/bundle.zip',
      ),
    ).toBe(false);
    expect(isTrustedOtaUrl('https://evil.example.com/bundle.zip')).toBe(false);
  });

  it('validates manifest schema, checksum format, and normalizes checksum hex', () => {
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
      OtaManifestSchema.safeParse(makeManifest({ checksum: 'z'.repeat(64) }))
        .success,
    ).toBe(false);
    expect(
      OtaManifestSchema.safeParse(
        makeManifest({ bundleUrl: 'https://evil.example.com/bundle.zip' }),
      ).success,
    ).toBe(false);
    expect(
      OtaManifestSchema.safeParse(
        makeManifest({ releaseUrl: 'https://evil.example.com/release' }),
      ).success,
    ).toBe(false);
  });
});

describe('createOtaUpdater', () => {
  it('calls notifyAppReady on native boot and skips on web', async () => {
    const nativeAdapter = createMockUpdater();
    const nativeStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const nativeOta = createOtaUpdater({
      updater: nativeAdapter,
      isNativePlatform: () => true,
      buildAppVersion: '1.1.0.16',
      uiStore: nativeStore,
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
    });

    const webRes = await webOta.notifyAppReady();
    expect(webRes.skipped).toBe(true);
    expect(webAdapter.notifyAppReady).not.toHaveBeenCalled();
  });

  it('guards against incompatible native APK version (minNativeVersion) without downloading', async () => {
    const adapter = createMockUpdater({
      native: '1.1.0.15',
      bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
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
    });

    const result = await ota.checkForUpdates({ force: true });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('native_update_required');
    expect(adapter.download).not.toHaveBeenCalled();
    expect(adapter.next).not.toHaveBeenCalled();
    expect(adapter.set).not.toHaveBeenCalled();
    expect(uiStore.getState().releaseUrl).toBe(manifest.releaseUrl);
    expect(uiStore.getState().minNativeVersion).toBe('1.1.0.16');
  });

  it('downloads and stages via next() without auto-reloading, then applies via set() only on explicit applyReadyUpdate()', async () => {
    const adapter = createMockUpdater({
      native: '1.1.0.16',
      bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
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
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => false,
      uiStore,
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
    expect(adapter.next).toHaveBeenCalledWith({ id: 'bundle-id-17' });
    expect(adapter.setMultiDelay).toHaveBeenCalledWith({
      delayConditions: [{ kind: 'kill' }],
    });
    expect(adapter.set).not.toHaveBeenCalled();

    const applyResult = await ota.applyReadyUpdate();
    expect(applyResult.ok).toBe(true);
    expect(applyResult.appliedVersion).toBe('1.1.0.17');
    expect(adapter.set).toHaveBeenCalledWith({ id: 'bundle-id-17' });
  });

  it('blocks immediate reload when an active workout session exists', async () => {
    const adapter = createMockUpdater({
      native: '1.1.0.16',
      bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
    });
    const uiStore = createOtaUiStore({ isNative: true, status: 'idle' });
    const fetchImpl = makeJsonFetch(makeManifest({ version: '1.1.0.17' }));
    let workoutInProgress = true;

    const ota = createOtaUpdater({
      updater: adapter,
      isNativePlatform: () => true,
      fetchImpl,
      buildAppVersion: '1.1.0.16',
      hasActiveSession: () => workoutInProgress,
      uiStore,
    });

    const checkResult = await ota.checkForUpdates({ force: false });
    expect(checkResult.status).toBe('ready');
    expect(adapter.set).not.toHaveBeenCalled();

    const blockedApply = await ota.applyReadyUpdate();
    expect(blockedApply.ok).toBe(false);
    expect(blockedApply.reason).toBe('active_workout');
    expect(adapter.set).not.toHaveBeenCalled();

    workoutInProgress = false;
    const allowedApply = await ota.applyReadyUpdate();
    expect(allowedApply.ok).toBe(true);
    expect(adapter.set).toHaveBeenCalledWith({ id: 'bundle-id-17' });
  });

  it('enforces 30-minute cooldown for automatic checks while allowing forced manual checks', async () => {
    const adapter = createMockUpdater({
      native: '1.1.0.16',
      bundle: makeBundle({ id: 'b16', version: '1.1.0.16' }),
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
    });

    const first = await ota.checkForUpdates({ force: false });
    expect(first.status).toBe('up_to_date');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // 10 minutes later: auto check is skipped by 30-minute cooldown
    now += 10 * 60 * 1000;
    const second = await ota.checkForUpdates({ force: false });
    expect(second.skipped).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Manual forced check ignores cooldown
    const forced = await ota.checkForUpdates({ force: true });
    expect(forced.skipped).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // 30 minutes later: auto check runs again
    now += DEFAULT_OTA_CHECK_COOLDOWN_MS;
    const afterCooldown = await ota.checkForUpdates({ force: false });
    expect(afterCooldown.skipped).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('safely keeps the existing version when offline or manifest fetch fails', async () => {
    const adapter = createMockUpdater({
      native: '1.1.0.16',
      bundle: makeBundle({ id: 'builtin', version: 'builtin', checksum: '' }),
    });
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

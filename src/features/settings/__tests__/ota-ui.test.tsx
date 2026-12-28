import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '../../../components/ui';
import { otaUpdater, useOtaUiStore } from '../../../services/ota-updater';
import { useWorkoutStore } from '../../../store/workout-store';
import { OtaUpdateBanner } from '../OtaUpdateBanner';
import { SettingsDrawer } from '../SettingsDrawer';

function assertCleanCopyAndStyling(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('·');
  expect(text).not.toContain('—');
  expect(text).not.toContain('토스');
  expect(text.toLowerCase()).not.toContain('toss');
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);

  root.querySelectorAll('*').forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : (el.getAttribute('class') ?? '');
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

describe('OTA update SettingsDrawer section and OtaUpdateBanner UI', () => {
  beforeEach(() => {
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
    useOtaUiStore.getState().reset({
      isNative: false,
      status: 'web',
      nativeVersion: null,
      bundleVersion: '1.1.0.17',
      readyBundle: null,
      bannerDismissedVersion: null,
      lastCheckedAt: null,
      lastError: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('shows automatic web update guidance in SettingsDrawer on web', () => {
    const { container } = render(
      <SettingsDrawer open onClose={() => undefined} />,
    );

    const otaSection = screen.getByLabelText('앱 업데이트 설정');
    expect(within(otaSection).getByText('앱 업데이트')).toBeInTheDocument();
    expect(
      within(otaSection).getByText('웹 앱 자동 업데이트 중'),
    ).toBeInTheDocument();
    expect(within(otaSection).getByText('v1.1.0.17')).toBeInTheDocument();
    expect(
      within(otaSection).queryByRole('button', { name: '업데이트 확인' }),
    ).not.toBeInTheDocument();

    assertCleanCopyAndStyling(container);
  });

  it('shows native version details, triggers manual check, and applies ready update in SettingsDrawer', async () => {
    const checkSpy = vi
      .spyOn(otaUpdater, 'checkForUpdates')
      .mockResolvedValue({ ok: true, status: 'up_to_date' });
    const applySpy = vi
      .spyOn(otaUpdater, 'applyReadyUpdate')
      .mockResolvedValue({ ok: true, appliedVersion: '1.1.0.18' });

    useOtaUiStore.getState().reset({
      isNative: true,
      status: 'ready',
      nativeVersion: '1.1.0.17',
      bundleVersion: '1.1.0.17',
      latestVersion: '1.1.0.18',
      lastCheckedAt: '2026-12-28T06:00:00Z',
      readyBundle: {
        id: 'bundle-18',
        version: '1.1.0.18',
        checksum: 'a'.repeat(64),
        publishedAt: '2026-12-28T06:00:00Z',
      },
    });

    const { container } = render(
      <SettingsDrawer open onClose={() => undefined} />,
    );

    const otaSection = screen.getByLabelText('앱 업데이트 설정');
    expect(
      within(otaSection).getByText('업데이트 준비됨'),
    ).toBeInTheDocument();
    expect(within(otaSection).getAllByText('v1.1.0.17').length).toBeGreaterThanOrEqual(2);
    expect(within(otaSection).getByText('v1.1.0.18')).toBeInTheDocument();

    const checkBtn = within(otaSection).getByRole('button', {
      name: '업데이트 확인',
    });
    const applyBtn = within(otaSection).getByRole('button', {
      name: '지금 적용',
    });
    expect(checkBtn.className).toContain('min-w-0');
    expect(checkBtn.className).toContain('whitespace-nowrap');
    expect(applyBtn.className).toContain('min-w-0');
    expect(applyBtn.className).toContain('whitespace-nowrap');

    fireEvent.click(checkBtn);
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith({ force: true });
    });

    fireEvent.click(applyBtn);
    await waitFor(() => {
      expect(applySpy).toHaveBeenCalledTimes(1);
    });

    assertCleanCopyAndStyling(container);
  });

  it('M1: displays 확인 실패 instead of 확인 중 when native version cannot be read', () => {
    useOtaUiStore.getState().reset({
      isNative: true,
      status: 'error',
      nativeVersion: null,
      nativeVersionError: true,
      bundleVersion: '1.1.0.16',
      lastError: '네이티브 앱 버전을 확인하지 못했어요.',
    });

    const { container } = render(
      <SettingsDrawer open onClose={() => undefined} />,
    );

    const otaSection = screen.getByLabelText('앱 업데이트 설정');
    expect(within(otaSection).getAllByText('확인 실패').length).toBeGreaterThanOrEqual(2);
    expect(within(otaSection).queryByText('확인 중')).not.toBeInTheDocument();
    expect(
      within(otaSection).queryByText('APK 업데이트 필요'),
    ).not.toBeInTheDocument();

    assertCleanCopyAndStyling(container);
  });

  it('shows APK release page link when native update is required', () => {
    const releaseUrl =
      'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.18';
    useOtaUiStore.getState().reset({
      isNative: true,
      status: 'native_update_required',
      nativeVersion: '1.1.0.16',
      bundleVersion: '1.1.0.16',
      minNativeVersion: '1.1.0.17',
      releaseUrl,
      lastCheckedAt: '2026-12-28T06:00:00Z',
    });

    const { container } = render(
      <SettingsDrawer open onClose={() => undefined} />,
    );

    const otaSection = screen.getByLabelText('앱 업데이트 설정');
    expect(
      within(otaSection).getByText('APK 업데이트 필요'),
    ).toBeInTheDocument();
    expect(within(otaSection).getByText('v1.1.0.17 이상')).toBeInTheDocument();

    const releaseLink = within(otaSection).getByRole('link', {
      name: '릴리스 페이지에서 새 APK 받기',
    });
    expect(releaseLink).toHaveAttribute('href', releaseUrl);

    assertCleanCopyAndStyling(container);
  });

  it('renders OtaUpdateBanner when ready and idle, applies or dismisses on click, and hides during active workout', async () => {
    const applySpy = vi
      .spyOn(otaUpdater, 'applyReadyUpdate')
      .mockResolvedValue({ ok: true, appliedVersion: '1.1.0.17' });

    useOtaUiStore.getState().reset({
      isNative: true,
      status: 'ready',
      nativeVersion: '1.1.0.16',
      bundleVersion: '1.1.0.16',
      readyBundle: {
        id: 'bundle-17',
        version: '1.1.0.17',
        checksum: 'b'.repeat(64),
        publishedAt: '2026-12-28T06:00:00Z',
      },
    });

    const { container, rerender } = render(<OtaUpdateBanner />);
    expect(
      screen.getByText('새 버전(v1.1.0.17)이 준비됐어요'),
    ).toBeInTheDocument();
    assertCleanCopyAndStyling(container);

    fireEvent.click(screen.getByRole('button', { name: '지금 적용' }));
    await waitFor(() => {
      expect(applySpy).toHaveBeenCalledTimes(1);
    });

    // Hide banner while a workout session is active
    act(() => {
      useWorkoutStore.getState().startWorkout('tue', { dateISO: '2026-12-29' });
    });
    expect(useWorkoutStore.getState().activeSession).not.toBeNull();
    rerender(<OtaUpdateBanner />);
    expect(
      screen.queryByText('새 버전(v1.1.0.17)이 준비됐어요'),
    ).not.toBeInTheDocument();

    // Show again once workout ends, then dismiss with '나중에'
    act(() => {
      useWorkoutStore.getState().discardActiveWorkout();
    });
    expect(useWorkoutStore.getState().activeSession).toBeNull();
    rerender(<OtaUpdateBanner />);
    expect(
      screen.getByText('새 버전(v1.1.0.17)이 준비됐어요'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '나중에' }));
    expect(
      screen.queryByText('새 버전(v1.1.0.17)이 준비됐어요'),
    ).not.toBeInTheDocument();
  });
});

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
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import { useWorkoutStore } from '../../../store/workout-store';

function assertNoAiSlop(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('\u2014');
  expect(text).not.toContain('\u00B7');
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

describe('Liftlog v3 App tabs, Dashboard, and SettingsDrawer UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().loadDemoData();
  });

  afterEach(() => {
    cleanup();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('switches across 오늘 -> 식단 -> AI 코치 -> 대시보드 4 tabs cleanly', () => {
    const { container } = render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    expect(within(nav).getByRole('button', { name: '오늘' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    assertNoAiSlop(container);

    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));
    expect(
      screen.getByRole('heading', { name: '오늘 식단 시간표' }),
    ).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole('button', { name: 'AI 코치' }));
    expect(screen.getByRole('heading', { name: 'AI 코치' })).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));
    expect(
      screen.getByRole('heading', { name: '대시보드' }),
    ).toBeInTheDocument();
    expect(screen.getByText('신체 핵심 지표')).toBeInTheDocument();
    expect(screen.getByText('최근 체중 및 칼로리 준수 추세')).toBeInTheDocument();

    assertNoAiSlop(container);
  });

  it('manages settings toggles, weight unit switch, JSON export/import, and two-step live reset inside SettingsDrawer', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '설정 열기' }));
    const dialog = screen.getByRole('dialog', { name: '설정 및 데이터 관리' });

    // Weight unit toggle kg -> lb
    fireEvent.click(within(dialog).getByRole('button', { name: 'lb' }));
    expect(useWorkoutStore.getState().settings.weightUnit).toBe('lb');

    // Toggle switches
    const soundSwitch = within(dialog).getByRole('switch', {
      name: '휴식 종료 차임벨 소리 켜기',
    });
    expect(soundSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(soundSwitch);
    expect(soundSwitch).toHaveAttribute('aria-checked', 'false');

    // Export JSON backup
    const createObjectUrlSpy = vi.fn().mockReturnValue('blob:mock-backup');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectUrlSpy,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'JSON 백업 내보내기' }),
    );
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);

    // Import valid & invalid JSON backup
    const exportedSnapshot = useWorkoutStore.getState().exportBackupJson();
    const parsed = JSON.parse(exportedSnapshot) as { currentCycleWeek: number };
    parsed.currentCycleWeek = 2;

    const fileInput = within(dialog).getByLabelText('JSON 백업 파일 선택');
    const validFile = new File([JSON.stringify(parsed)], 'backup.json', {
      type: 'application/json',
    });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    await waitFor(() => {
      expect(
        within(dialog).getByText('백업 데이터를 성공적으로 불러왔어요.'),
      ).toBeInTheDocument();
    });
    expect(useWorkoutStore.getState().currentCycleWeek).toBe(2);

    const invalidFile = new File(['{not-valid'], 'bad.json', {
      type: 'application/json',
    });
    fireEvent.change(fileInput, { target: { files: [invalidFile] } });
    await waitFor(() => {
      expect(
        within(dialog).getByText('올바른 JSON 백업 파일 형식이 아니에요'),
      ).toBeInTheDocument();
    });

    // Reset from demo mode to live clean mode -> log live data -> 2-step reset confirm
    fireEvent.click(
      within(dialog).getByRole('button', { name: '내 실전 기록으로 초기화' }),
    );
    expect(useWorkoutStore.getState().isDemoMode).toBe(false);

    act(() => {
      useWorkoutStore.getState().logF45Session({
        dateISO: '2026-12-29',
        classTitle: 'HIIT 세션',
        rpe: 8,
        lowerBodyImpact: 'high',
      });
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: '내 실전 기록으로 초기화' }),
    );
    expect(
      within(dialog).getByText('정말 실전 기록을 비우고 1주차부터 시작할까요?'),
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole('button', { name: '기록 초기화하기' }),
    );
    expect(useWorkoutStore.getState().f45Logs).toHaveLength(0);

    assertNoAiSlop(document.body);
  });
});

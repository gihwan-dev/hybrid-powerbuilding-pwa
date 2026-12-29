import '@testing-library/jest-dom/vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import { useWorkoutStore } from '../../../store/workout-store';

function assertNoAiSlop(container: HTMLElement) {
  const text = container.textContent ?? '';
  expect(text).not.toContain('\u2014');
  expect(text).not.toContain('\u00B7');
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);

  container.querySelectorAll('*').forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : (el.getAttribute('class') ?? '');
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

describe('Liftlog v3 TodayView & Dynamic Workout Flow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders clean empty state on TodayView without hardcoded schedules and creates a manual dynamic workout', () => {
    const { container } = render(<App />);

    expect(
      screen.getByRole('heading', { name: '12월 29일 화요일' }),
    ).toBeInTheDocument();
    expect(screen.getByText('사이클 설정')).toBeInTheDocument();
    expect(
      screen.getByText('아직 오늘 운동이 준비되지 않았어요'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '직접 운동 추가' }));
    const dialog = screen.getByRole('dialog', { name: '직접 오늘 운동 추가' });
    fireEvent.click(
      within(dialog).getByRole('button', { name: '오늘 운동 저장하기' }),
    );

    expect(screen.getByText('오늘의 맞춤 운동')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '오늘 운동 시작하기' }),
    ).toBeInTheDocument();
    assertNoAiSlop(container);
  });

  it('runs dynamic workout session with +세트 추가, rest timer +30초/건너뛰기, and completes to feedback view', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan({
      dateISO: '2026-12-29',
      revision: 1,
      title: '상체 푸시 집중',
      focusSummary: '상체 위주 구성',
      estimatedMinutes: 45,
      safetyBadges: ['무릎 보호 적용'],
      generatedBy: 'ai',
      generatedAt: '2026-12-29T08:00:00.000Z',
      reason: '컨디션을 반영해 상체 푸시 위주로 구성했어요',
      exercises: [
        {
          exerciseId: 'db_press',
          name: '인클라인 덤벨 프레스',
          muscleGroup: 'chest',
          sets: 2,
          repsRange: '8~10회',
          targetRir: 2,
          suggestedWeightKg: 24,
          restSeconds: 75,
          alternatives: [],
        },
      ],
    });

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    fireEvent.click(within(session).getByRole('button', { name: '+ 세트 추가' }));
    expect(
      within(session).getByRole('button', {
        name: '인클라인 덤벨 프레스 3세트 완료',
      }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(session).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    );
    const timerRegion = within(session).getByRole('region', {
      name: '휴식 타이머',
    });
    expect(within(timerRegion).getByText('01:15')).toBeInTheDocument();
    fireEvent.click(within(timerRegion).getByRole('button', { name: '+30초' }));
    expect(within(timerRegion).getByText('01:45')).toBeInTheDocument();
    fireEvent.click(
      within(timerRegion).getByRole('button', { name: '건너뛰기' }),
    );
    expect(
      within(session).queryByRole('region', { name: '휴식 타이머' }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(session).getByRole('button', {
        name: '운동 완료하고 AI 피드백 받기',
      }),
    );
    expect(
      screen.getByRole('heading', { name: '오늘도 목표를 달성했어요' }),
    ).toBeInTheDocument();
    assertNoAiSlop(document.body);
  });
});

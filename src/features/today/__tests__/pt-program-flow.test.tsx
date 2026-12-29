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
}

describe('Dynamic custom exercise addition inside v3 workout session', () => {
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
  });

  it('adds a custom exercise mid-workout without relying on hardcoded weekly schedules', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan({
      dateISO: '2026-12-29',
      revision: 1,
      title: '자유 상체 세션',
      focusSummary: '어깨 부담을 줄인 상체 루틴',
      estimatedMinutes: 40,
      safetyBadges: [],
      generatedBy: 'user',
      generatedAt: '2026-12-29T08:00:00.000Z',
      reason: '사용자가 직접 구성한 오늘 운동이에요',
      exercises: [
        {
          exerciseId: 'ex_1',
          name: '랫 풀다운',
          muscleGroup: 'back',
          sets: 1,
          repsRange: '12회',
          targetRir: 2,
          suggestedWeightKg: 45,
          restSeconds: 60,
          alternatives: [],
        },
      ],
    });

    const { container } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    fireEvent.click(within(session).getByRole('button', { name: '종목 직접 추가' }));
    fireEvent.change(within(session).getByLabelText('새 종목 이름'), {
      target: { value: '페이스 풀' },
    });
    fireEvent.click(within(session).getByRole('button', { name: '추가하기' }));

    expect(within(session).getByText('페이스 풀')).toBeInTheDocument();
    assertNoAiSlop(container);
  });
});

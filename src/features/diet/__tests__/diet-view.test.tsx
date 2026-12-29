import type { DailyMealTimeline } from '@liftlog/sync-protocol';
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

const TODAY_ISO = '2026-12-29';

const SAMPLE_TIMELINE: DailyMealTimeline = {
  dateISO: TODAY_ISO,
  revision: 1,
  targetCalories: 2100,
  targetCarbsG: 220,
  targetProteinG: 150,
  targetFatG: 60,
  updatedAt: '2026-12-29T07:00:00.000Z',
  slots: [
    {
      slotId: 'm1',
      timeHHMM: '08:00',
      label: '아침',
      status: 'upcoming',
      items: [
        {
          name: '그릭요거트와 바나나',
          amountText: '1그릇',
          calories: 400,
          carbsG: 45,
          proteinG: 30,
          fatG: 8,
        },
      ],
    },
    {
      slotId: 'm2',
      timeHHMM: '12:30',
      label: '점심',
      status: 'upcoming',
      items: [
        {
          name: '닭가슴살 현미밥',
          amountText: '1인분',
          calories: 650,
          carbsG: 75,
          proteinG: 50,
          fatG: 14,
        },
      ],
    },
  ],
};

describe('Liftlog v3 DietView timeline and MealAdjustSheet', () => {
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

  it('shows dynamic empty state without hardcoded meal plans and allows creating a manual time slot', () => {
    const { container } = render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));

    expect(
      screen.getByText('아직 이 날의 식단 시간표가 없어요'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/햇반/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '직접 슬롯 추가' }));
    const dialog = screen.getByRole('dialog', { name: '새 식사 시간 슬롯 추가' });
    fireEvent.change(within(dialog).getByLabelText('식사 시간 (HH:MM)'), {
      target: { value: '12:00' },
    });
    fireEvent.change(within(dialog).getByLabelText('슬롯 이름'), {
      target: { value: '점심' },
    });
    fireEvent.change(within(dialog).getByLabelText('음식 1 이름'), {
      target: { value: '연어 포케' },
    });
    fireEvent.change(within(dialog).getByLabelText('음식 1 칼로리'), {
      target: { value: '580' },
    });
    fireEvent.change(within(dialog).getByLabelText('음식 1 단백질'), {
      target: { value: '38' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '저장하기' }));

    expect(screen.getByText('12:00 점심')).toBeInTheDocument();
    expect(screen.getByText(/연어 포케/)).toBeInTheDocument();

    const text = container.textContent ?? '';
    expect(text).not.toContain('\u00B7');
    expect(text).not.toContain('\u2014');
  });

  it('toggles 먹었어요, updates remaining calories, skips a meal, and switches between 어제/오늘/내일', () => {
    useWorkoutStore.getState().upsertDailyMealTimeline(SAMPLE_TIMELINE);
    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));

    expect(screen.getByText('2,100 kcal')).toBeInTheDocument();

    const morningCard = screen.getByRole('article', { name: '08:00 아침' });
    fireEvent.click(
      within(morningCard).getByRole('button', { name: '먹었어요' }),
    );
    expect(screen.getByText('1,700 kcal')).toBeInTheDocument();

    // Skip lunch via MealAdjustSheet manual tab
    const lunchCard = screen.getByRole('article', { name: '12:30 점심' });
    fireEvent.click(within(lunchCard).getByRole('button', { name: '조정하기' }));
    const dialog = screen.getByRole('dialog', { name: '12:30 점심 조정하기' });
    fireEvent.click(within(dialog).getByRole('tab', { name: '직접 수정하기' }));
    fireEvent.click(
      within(dialog).getByRole('button', { name: '이번 끼니 건너뛰기' }),
    );
    expect(
      useWorkoutStore
        .getState()
        .dailyMealTimelines[TODAY_ISO]?.slots.find((s) => s.slotId === 'm2')
        ?.status,
    ).toBe('skipped');

    // Date switcher switches cleanly to 내일
    fireEvent.click(screen.getByRole('tab', { name: '내일' }));
    expect(
      screen.getByText('아직 이 날의 식단 시간표가 없어요'),
    ).toBeInTheDocument();
  });
});

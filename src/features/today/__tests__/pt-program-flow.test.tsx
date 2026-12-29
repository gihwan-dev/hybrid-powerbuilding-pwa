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
  expect(text).not.toContain('—');
  expect(text).not.toContain('·');
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);
}

describe('PT program on the Today tab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Tuesday 2026-12-08 10:00, a lift day on the PT program's default week
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
    useWorkoutStore.getState().setProgram('pt_hybrid');
  });

  afterEach(() => {
    cleanup();
    useWorkoutStore.getState().setProgram('classic_powerbuilding');
    useToastStore.getState().dismiss();
    vi.useRealTimers();
  });

  it('recommends a lift template with reasons and lets me pick another one', () => {
    const { container } = render(<App />);

    expect(
      screen.getByRole('heading', { name: '화요일 하체 A' }),
    ).toBeInTheDocument();
    const reasons = screen.getByRole('list', { name: '추천 이유' });
    expect(within(reasons).getByText('하체는 HIIT 전날이 나아요')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다른 루틴 고르기' }));
    const picker = screen.getByRole('dialog', { name: '오늘 할 루틴 고르기' });
    fireEvent.click(within(picker).getByRole('button', { name: /가슴 \+ 팔/ }));

    expect(
      screen.getByRole('heading', { name: '화요일 가슴 + 팔' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('직접 골랐어요. 추천은 하체 A예요'),
    ).toBeInTheDocument();
    assertNoAiSlop(container);

    fireEvent.click(screen.getByRole('button', { name: '추천대로 하기' }));
    expect(
      screen.getByRole('heading', { name: '화요일 하체 A' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다른 루틴 고르기' }));
    fireEvent.click(
      within(
        screen.getByRole('dialog', { name: '오늘 할 루틴 고르기' }),
      ).getByRole('button', { name: /가슴 \+ 팔/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    const session = useWorkoutStore.getState().activeSession;
    expect(session?.templateId).toBe('pt_chest_arms');
    expect(session?.exercises.map((e) => e.exerciseId)).toEqual([
      'bench_top',
      'bench_backoff',
      'incline_db_press',
      'incline_curl_cable_ext',
    ]);
    useWorkoutStore.getState().discardActiveWorkout();
  });

  it('logs a PT day with the parts the trainer worked', () => {
    const { container } = render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /월요일/ }));
    expect(
      screen.getByRole('heading', { name: '월요일 PT' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'PT 기록하기' }));
    const sheet = screen.getByRole('dialog', { name: 'PT 기록하기' });
    expect(within(sheet).getByRole('button', { name: '등' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(sheet).getByRole('button', { name: '가슴' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'PT 기록 저장하기' }));

    expect(screen.getByText('등, 어깨, 가슴 PT를 받았어요')).toBeInTheDocument();
    expect(useWorkoutStore.getState().ptLogs[0]).toMatchObject({
      dateISO: '2026-12-07',
      parts: ['back', 'shoulders', 'chest'],
    });
    assertNoAiSlop(container);
  });

  it('moves a PT day for this week from the week layout sheet', () => {
    render(<App />);

    expect(
      screen.getByRole('button', { name: /수요일 9일 HIIT/ }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '요일 배치 바꾸기' }));
    const sheet = screen.getByRole('dialog', { name: '프로그램과 요일 배치' });
    fireEvent.click(
      within(within(sheet).getByRole('tablist', { name: '수요일 배치' })).getByRole(
        'tab',
        { name: 'PT' },
      ),
    );
    fireEvent.click(
      within(within(sheet).getByRole('tablist', { name: '목요일 배치' })).getByRole(
        'tab',
        { name: 'HIIT' },
      ),
    );

    expect(useWorkoutStore.getState().weekLayoutOverrides['2026-12-07']).toMatchObject({
      wed: 'pt',
      thu: 'hiit',
    });
    expect(
      screen.getByRole('button', { name: /수요일 9일 PT/, hidden: true }),
    ).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole('button', { name: '기본 배치로 되돌리기' }));
    expect(useWorkoutStore.getState().weekLayoutOverrides).toEqual({});
  });
});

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

function moveNamesIn(section: HTMLElement): string[] {
  return within(section)
    .getAllByRole('listitem')
    .filter((li) => li.tagName === 'LI' && li.closest('ol'))
    .map((li) => li.querySelector('p')?.textContent ?? '');
}

describe('HIIT plan on the PT program', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Wednesday 2026-12-09 10:00, a HIIT day with PT tomorrow
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 0));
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

  it('suggests a plan, keeps it for the day and logs it with its moves', () => {
    const { container } = render(<App />);

    expect(screen.getByRole('heading', { name: '수요일 HIIT' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'HIIT 구성 추천받기' }));
    const sheet = screen.getByRole('dialog', { name: '오늘 HIIT 구성' });

    const reasons = within(sheet).getByRole('list', { name: '구성 이유' });
    expect(
      within(reasons).getByText(
        '내일 PT라서 당기는 동작, 머리 위로 드는 동작 부담을 줄였어요',
      ),
    ).toBeInTheDocument();

    fireEvent.click(
      within(within(sheet).getByRole('tablist', { name: 'HIIT 형식' })).getByRole(
        'tab',
        { name: 'AMRAP' },
      ),
    );
    expect(within(sheet).getByText('1블록 AMRAP 8분')).toBeInTheDocument();
    expect(within(sheet).getByText('3블록 AMRAP 8분')).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole('button', { name: '덤벨' }));
    fireEvent.click(within(sheet).getByRole('button', { name: '바벨' }));
    // The last kind left stays on.
    fireEvent.click(within(sheet).getByRole('button', { name: '맨몸' }));
    expect(within(sheet).getByRole('button', { name: '맨몸' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const planSection = within(sheet).getByRole('region', { name: 'HIIT 구성' });
    const firstNames = moveNamesIn(planSection);
    expect(firstNames).toHaveLength(9);

    fireEvent.click(within(sheet).getByRole('button', { name: '다른 종목으로 다시 짜기' }));
    const secondNames = moveNamesIn(
      within(sheet).getByRole('region', { name: 'HIIT 구성' }),
    );
    expect(secondNames).not.toEqual(firstNames);
    assertNoAiSlop(container);

    fireEvent.click(within(sheet).getByRole('button', { name: '이 구성으로 하기' }));
    const saved = useWorkoutStore.getState().hiitPlans['2026-12-09'];
    expect(saved?.format).toBe('amrap');
    expect(saved?.equipment).toEqual(['bodyweight']);
    expect(saved?.moveNames).toEqual(secondNames);
    expect(screen.getByText('구성대로 하고 끝나면 강도를 기록해요')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'HIIT 끝내고 기록하기' }));
    const logSheet = screen.getByRole('dialog', { name: 'HIIT 기록하기' });
    expect(within(logSheet).getByText('HIIT AMRAP 28분')).toBeInTheDocument();
    fireEvent.click(within(logSheet).getByRole('button', { name: '출석 기록 저장하기' }));

    const log = useWorkoutStore.getState().f45Logs[0];
    expect(log).toMatchObject({
      dateISO: '2026-12-09',
      classTitle: 'HIIT AMRAP 28분',
      durationMinutes: 28,
      hiitFormat: 'amrap',
      moves: secondNames,
    });
    expect(screen.getByRole('button', { name: 'HIIT 기록 수정하기' })).toBeInTheDocument();
    assertNoAiSlop(container);
  });

  it('still lets me log without a plan', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '추천 없이 바로 기록하기' }));
    const logSheet = screen.getByRole('dialog', { name: 'HIIT 기록하기' });
    fireEvent.click(within(logSheet).getByRole('button', { name: '출석 기록 저장하기' }));
    const log = useWorkoutStore.getState().f45Logs[0];
    expect(log?.moves).toBeUndefined();
    expect(log?.durationMinutes).toBe(45);
  });
});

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

describe('Diet tab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 0, 0));
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('marks meals eaten with one tap and shows protein first', () => {
    const { container } = render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));

    expect(screen.getByRole('heading', { name: '식단' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '단백질' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    expect(screen.getByText('140g 남았어요')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '1끼 먹음' }));
    expect(screen.getByRole('button', { name: '1끼 먹음' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // 햇반 210g + 닭가슴살 100g + 계란 2개 = 40.6g -> 41g
    expect(screen.getByRole('progressbar', { name: '단백질' })).toHaveAttribute(
      'aria-valuenow',
      '41',
    );
    expect(screen.getByText('1/4끼 먹음')).toBeInTheDocument();

    const text = container.textContent ?? '';
    expect(text).not.toContain('·');
    expect(text).not.toContain('—');
  });

  it('swaps a protein source and shows what it changes', () => {
    render(<App />);
    fireEvent.click(
      within(screen.getByRole('navigation', { name: '주요 메뉴' })).getByRole(
        'button',
        { name: '식단' },
      ),
    );

    const meal3 = screen.getByRole('region', { name: '3끼' });
    expect(within(meal3).getByText('운동 후')).toBeInTheDocument();
    fireEvent.click(within(meal3).getByRole('button', { name: '3끼 닭가슴살 바꾸기' }));

    const sheet = screen.getByRole('dialog', { name: '3끼 닭가슴살 바꾸기' });
    const eggs = within(sheet).getByRole('button', { name: /계란 2개/ });
    expect(eggs).toHaveTextContent('단백질 -10g, 탄수 +1g, 지방 +8g, +30kcal');
    fireEvent.click(within(sheet).getByRole('button', { name: /프로틴 쉐이크/ }));

    expect(within(meal3).getByText('프로틴 쉐이크 1잔')).toBeInTheDocument();
    expect(useWorkoutStore.getState().dietLogs[0]?.meals.m3?.picks).toEqual({
      protein: 'protein_shake',
    });
  });

  it('replaces a meal with typed-in food and goes back to the plan', () => {
    render(<App />);
    fireEvent.click(
      within(screen.getByRole('navigation', { name: '주요 메뉴' })).getByRole(
        'button',
        { name: '식단' },
      ),
    );

    const meal2 = screen.getByRole('region', { name: '2끼' });
    fireEvent.click(within(meal2).getByRole('button', { name: '2끼 다른 음식 직접 입력' }));
    const sheet = screen.getByRole('dialog', { name: '2끼 직접 입력' });

    // Empty and negative values are refused and nothing is saved.
    fireEvent.change(within(sheet).getByLabelText('탄수화물 (g)'), {
      target: { value: '-3' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: '저장' }));
    expect(within(sheet).getByText('음식 이름을 입력해 주세요')).toBeInTheDocument();
    expect(within(sheet).getByText('0 이상으로 입력해 주세요')).toBeInTheDocument();
    expect(useWorkoutStore.getState().dietLogs).toEqual([]);

    fireEvent.change(within(sheet).getByLabelText('음식 이름'), {
      target: { value: '제육덮밥' },
    });
    fireEvent.change(within(sheet).getByLabelText('칼로리 (kcal)'), {
      target: { value: '800' },
    });
    fireEvent.change(within(sheet).getByLabelText('탄수화물 (g)'), {
      target: { value: '100' },
    });
    fireEvent.change(within(sheet).getByLabelText('단백질 (g)'), {
      target: { value: '35' },
    });
    fireEvent.change(within(sheet).getByLabelText('지방 (g)'), {
      target: { value: '28' },
    });
    expect(within(sheet).getByText('탄단지로 계산하면 약 792kcal이에요')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: '저장' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(meal2).getByText('제육덮밥')).toBeInTheDocument();
    expect(within(meal2).getByText('단백질 35g, 800kcal')).toBeInTheDocument();
    expect(within(meal2).queryByText('햇반 210g')).not.toBeInTheDocument();

    fireEvent.click(within(meal2).getByRole('button', { name: '2끼 먹음' }));
    expect(screen.getByRole('progressbar', { name: '단백질' })).toHaveAttribute(
      'aria-valuenow',
      '35',
    );

    // Editing starts from the saved values.
    fireEvent.click(within(meal2).getByRole('button', { name: '2끼 직접 입력 수정' }));
    expect(
      within(screen.getByRole('dialog', { name: '2끼 직접 입력' })).getByLabelText('음식 이름'),
    ).toHaveValue('제육덮밥');
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));

    fireEvent.click(within(meal2).getByRole('button', { name: '2끼 원래 식단으로' }));
    expect(within(meal2).getByText('햇반 210g')).toBeInTheDocument();
    // 2끼 as planned: 5 + 23 + 3.2 = 31.2g -> 31g
    expect(screen.getByRole('progressbar', { name: '단백질' })).toHaveAttribute(
      'aria-valuenow',
      '31',
    );
  });
});

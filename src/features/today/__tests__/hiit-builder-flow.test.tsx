import '@testing-library/jest-dom/vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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

describe('Quick AI prompt bar on TodayView', () => {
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

  it('sends quick AI bar message from TodayView and switches to AI Coach view on mobile', async () => {
    const { container } = render(<App />);

    const quickInput = screen.getByLabelText('빠른 AI 코치 입력');
    fireEvent.change(quickInput, {
      target: { value: '오늘 HIIT 20분 가볍게 짜줘' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'AI에게 보내기' }));

    await waitFor(() => {
      expect(
        useWorkoutStore
          .getState()
          .chatMessages.some((m) => m.text === '오늘 HIIT 20분 가볍게 짜줘'),
      ).toBe(true);
    });

    expect(screen.getByRole('heading', { name: 'AI 코치' })).toBeInTheDocument();
    assertNoAiSlop(container);
  });
});

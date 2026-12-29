import type { ChatMessage } from '@liftlog/sync-protocol';
import '@testing-library/jest-dom/vitest';
import {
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
import { clearGitHubSyncConfig } from '../../../services/github-sync-storage';
import { useHubDetectionStore } from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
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

describe('Liftlog v3 AI CoachView & ChatPanel UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 14, 0, 0));
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders chat-centered CoachView without legacy prompt copy or direct Gemini key UI, and sends quick/typed messages', async () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: 'AI 코치' }));

    expect(screen.getByRole('heading', { name: 'AI 코치' })).toBeInTheDocument();
    expect(screen.getByText('오프라인')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /프롬프트 복사/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Claude/ }),
    ).not.toBeInTheDocument();

    // Send a quick suggestion chip
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 운동 새로 짜줘' }),
    );
    await waitFor(() => {
      expect(useWorkoutStore.getState().chatMessages).toHaveLength(1);
    });
    expect(useWorkoutStore.getState().chatMessages[0]?.text).toBe(
      '오늘 운동 새로 짜줘',
    );
    expect(screen.getByText('답변 준비 중')).toBeInTheDocument();

    // While waiting for AI reply, quick chips and send button are disabled to prevent duplicate pending sends
    expect(
      screen.getByRole('button', { name: '오늘 운동 새로 짜줘' }),
    ).toBeDisabled();
    const chatSection = screen.getByRole('region', { name: 'AI 코치 채팅' });
    fireEvent.click(
      within(within(chatSection).getByRole('status')).getByRole('button', {
        name: '취소',
      }),
    );

    // Send typed message after clearing previous wait
    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '점심을 건너뛰었어 저녁 다시 짜줘' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    await waitFor(() => {
      expect(useWorkoutStore.getState().chatMessages).toHaveLength(2);
    });

    assertNoAiSlop(document.body);
  });

  it('opens CycleConsultView from CoachView and applies diet_profile and cycle_direction proposals cleanly', async () => {
    const reply: ChatMessage = {
      messageId: 'msg_ai_profile_cycle',
      role: 'assistant',
      text: '목표에 맞는 식단 프로필과 다음 사이클 방향을 제안해요.',
      createdAt: '2026-12-29T13:30:00.000Z',
      proposals: [
        {
          kind: 'diet_profile',
          proposalId: 'prop_diet_prof_1',
          summary: '감량 근보존 하루 2,150 kcal',
          profile: {
            goalSummary: '감량 근보존 식단',
            dailyCalories: 2150,
            carbsG: 220,
            proteinG: 145,
            fatG: 65,
            preferredFoods: ['닭가슴살', '현미밥'],
            avoidedFoods: [],
            mealTimes: ['08:00', '12:30', '20:00'],
            updatedAt: '2026-12-29T13:30:00.000Z',
          },
        },
        {
          kind: 'cycle_direction',
          proposalId: 'prop_cycle_dir_1',
          summary: '감량 근보존 4주',
          proposal: {
            proposalId: 'cycle_prop_cut_1',
            createdAt: '2026-12-29T13:30:00.000Z',
            recommendedPhase: 'cut_retention',
            plannedWeeks: 4,
            title: '감량 근보존 4주 사이클',
            rationaleMetrics: ['허리둘레 감량 우선'],
            weeklyAdjustments: {
              repRange: '6~12회',
              rirTarget: 'RIR 2',
              volumeBand: '주 10~14세트',
              hiitPerWeek: '주 1회',
              dietAlignment: '2,150 kcal 유지',
            },
            alternatives: [],
            expiresAt: '2027-01-05',
          },
        },
      ],
    };
    useWorkoutStore.getState().appendChatMessage(reply);

    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: 'AI 코치' }));

    fireEvent.click(
      screen.getByRole('button', { name: '식단 목표로 저장하기' }),
    );
    expect(useWorkoutStore.getState().dietProfile?.dailyCalories).toBe(2150);

    fireEvent.click(
      screen.getByRole('button', { name: '이번 사이클로 적용하기' }),
    );
    expect(useWorkoutStore.getState().activeCycle?.phase).toBe('cut_retention');

    // Open CycleConsultView
    fireEvent.click(screen.getByRole('button', { name: '사이클 상담' }));
    const dialog = screen.getByRole('dialog', { name: 'AI 사이클 방향 상담' });
    expect(within(dialog).getByText('감량 근보존')).toBeInTheDocument();

    assertNoAiSlop(document.body);
  });
});

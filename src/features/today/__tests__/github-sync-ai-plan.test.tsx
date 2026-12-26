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
import type { AiPlan } from '../../../domain/ai-plan';
import {
  encodeUtf8ToBase64,
} from '../../../services/github-sync-client';
import {
  clearGitHubSyncConfig,
  loadGitHubSyncConfig,
  saveGitHubSyncConfig,
} from '../../../services/github-sync-storage';
import { syncManager } from '../../../services/sync-manager';
import { useWorkoutStore } from '../../../store/workout-store';

function assertNoAiSlop(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('—');
  expect(text).not.toContain('·');
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);

  const allElements = root.querySelectorAll('*');
  allElements.forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : el.getAttribute('class') ?? '';
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

const FRIDAY_AI_PLAN: AiPlan = {
  schemaVersion: 1,
  revision: 'rev-2026-11-27-01',
  generatedAt: '2026-11-27T00:00:00Z',
  basedOnLogDate: '2026-11-26',
  summary: '어제 회복을 반영해 스쿼트 탑세트를 120kg으로 조절했어요',
  coachingNote: 'RIR 2 이상 여유를 지키면서 진행해요',
  sessionOverrides: [
    {
      targetDateISO: '2026-11-27',
      templateId: 'lower_a',
      reason: '하체 피로 관리를 위해 탑세트 중량을 5kg 낮췄어요',
      exerciseOverrides: [
        {
          exerciseId: 'squat_top',
          weightKg: 120,
          repsMin: 3,
          repsMax: 5,
          reason: '하체 피로 관리',
        },
      ],
    },
  ],
};

describe('GitHub sync settings and AI routine adjustment UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Friday, 2026-11-27 10:00 KST
    vi.setSystemTime(new Date(2026, 10, 27, 10, 0, 0));
    clearGitHubSyncConfig();
    syncManager.resetPullCooldown();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    clearGitHubSyncConfig();
    syncManager.resetPullCooldown();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders GitHub sync settings, runs connection test, syncs now, and clears local PAT on disconnect', async () => {
    const encodedAiPlan = encodeUtf8ToBase64(JSON.stringify(FRIDAY_AI_PLAN));
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (method === 'GET' && url.endsWith('/repos/sample-user/liftlog-data')) {
          return new Response(
            JSON.stringify({ private: true, default_branch: 'main' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && url.includes('/contents/ai/plan.json')) {
          return new Response(
            JSON.stringify({ sha: 'ai_sha_1', content: encodedAiPlan }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && url.includes('/contents/')) {
          return new Response('Not Found', { status: 404 });
        }

        if (method === 'PUT' && url.includes('/contents/')) {
          return new Response(
            JSON.stringify({ content: { sha: 'put_sha_1' } }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response('Not Found', { status: 404 });
      });

    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '설정 열기' }));
    const dialog = screen.getByRole('dialog', { name: '설정 및 데이터 관리' });

    const ownerInput = within(dialog).getByLabelText('GitHub 사용자명');
    const repoInput = within(dialog).getByLabelText('데이터 레포명');
    const branchInput = within(dialog).getByLabelText('브랜치');
    const tokenInput = within(dialog).getByLabelText('Fine-grained PAT');

    expect(repoInput).toHaveAttribute('placeholder', 'liftlog-data');
    expect(branchInput).toHaveValue('main');
    expect(tokenInput).toHaveAttribute('type', 'password');
    expect(ownerInput).toHaveClass('text-base');
    expect(tokenInput).toHaveClass('text-base');
    expect(
      within(dialog).getByText(/로컬 전용으로 보관/),
    ).toBeInTheDocument();

    fireEvent.change(ownerInput, { target: { value: 'sample-user' } });
    fireEvent.change(repoInput, { target: { value: 'liftlog-data' } });
    fireEvent.change(tokenInput, {
      target: { value: 'github_pat_ui_test_secret' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: '연결 테스트' }));
    await waitFor(() => {
      expect(
        within(dialog).getByText(
          '비공개 저장소 연결을 확인하고 설정을 저장했어요.',
        ),
      ).toBeInTheDocument();
    });

    expect(loadGitHubSyncConfig().token).toBe('github_pat_ui_test_secret');
    assertNoAiSlop(document.body);

    fireEvent.click(within(dialog).getByRole('button', { name: '지금 동기화' }));
    await waitFor(() => {
      expect(
        within(dialog).getByText(
          '동기화를 마쳤어요. AI 조정안을 반영했어요.',
        ),
      ).toBeInTheDocument();
    });

    expect(useWorkoutStore.getState().aiPlan?.revision).toBe(
      FRIDAY_AI_PLAN.revision,
    );
    expect(within(dialog).getByText(/반영됨/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();

    // Disconnect deletes local PAT
    fireEvent.click(within(dialog).getByRole('button', { name: '연결 해제' }));
    expect(loadGitHubSyncConfig().token).toBe('');
    expect(
      within(dialog).getByText('연결을 해제하고 로컬 PAT를 삭제했어요.'),
    ).toBeInTheDocument();
    assertNoAiSlop(document.body);
  });

  it('shows AI adjustment banner on TodayView, toggles original routine, and protects started sessions', () => {
    const { container } = render(<App />);

    // Base Friday prescription before AI plan: 125kg squat top
    expect(
      screen.getByText('백 스쿼트 125kg 3~5회에 도전해요'),
    ).toBeInTheDocument();

    act(() => {
      useWorkoutStore
        .getState()
        .applyPulledAiPlan(FRIDAY_AI_PLAN, 'loaded', '2026-11-27T01:00:00Z');
    });

    const aiBanner = screen.getByRole('region', { name: 'AI 루틴 조정' });
    expect(
      within(aiBanner).getByText(FRIDAY_AI_PLAN.summary),
    ).toBeInTheDocument();
    expect(
      within(aiBanner).getByText(
        '하체 피로 관리를 위해 탑세트 중량을 5kg 낮췄어요',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('백 스쿼트 120kg 3~5회에 도전해요'),
    ).toBeInTheDocument();
    assertNoAiSlop(container);

    // Dismiss AI adjustment -> returns to original 125kg routine
    fireEvent.click(
      within(aiBanner).getByRole('button', { name: '원래 루틴 유지' }),
    );
    expect(
      screen.getByText('백 스쿼트 125kg 3~5회에 도전해요'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'AI 조정 다시 적용' }),
    ).toBeInTheDocument();
    assertNoAiSlop(container);

    // Restore AI adjustment -> 120kg returns and starts workout at 120kg
    fireEvent.click(screen.getByRole('button', { name: 'AI 조정 다시 적용' }));
    expect(
      screen.getByText('백 스쿼트 120kg 3~5회에 도전해요'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    expect(
      screen.getByRole('button', { name: '중량 120kg, 직접 입력 열기' }),
    ).toBeInTheDocument();

    // Complete 1 set and pause; pulling a new AI revision must NOT overwrite started session
    fireEvent.click(screen.getByRole('button', { name: '세트 완료' }));
    fireEvent.click(screen.getByRole('button', { name: /RIR 2/ }));
    fireEvent.click(screen.getByRole('button', { name: '휴식 건너뛰기' }));
    fireEvent.click(screen.getByRole('button', { name: '잠시 멈추기' }));

    act(() => {
      useWorkoutStore.getState().applyPulledAiPlan(
        {
          ...FRIDAY_AI_PLAN,
          revision: 'rev-2026-11-27-02',
          summary: '더 가벼운 새 조정안',
          sessionOverrides: [
            {
              targetDateISO: '2026-11-27',
              templateId: 'lower_a',
              reason: '새 조정안',
              exerciseOverrides: [
                {
                  exerciseId: 'squat_top',
                  weightKg: 100,
                  reason: '새 중량',
                },
              ],
            },
          ],
        },
        'loaded',
        '2026-11-27T02:00:00Z',
      );
    });

    // AI banner is not applied over an already-started session with recorded sets
    expect(
      screen.queryByRole('region', { name: 'AI 루틴 조정' }),
    ).not.toBeInTheDocument();
    expect(
      useWorkoutStore.getState().activeSession?.exercises[0]?.sets[0]?.weightKg,
    ).toBe(120);
    assertNoAiSlop(container);
  });

  it('auto-pulls ai/plan.json on mount and auto-pushes after workout completion while preserving local save on failure', async () => {
    saveGitHubSyncConfig({
      owner: 'sample-user',
      repo: 'liftlog-data',
      branch: 'main',
      token: 'github_pat_auto_sync_test',
    });

    const putUrls: string[] = [];
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (method === 'GET' && url.includes('/contents/ai/plan.json')) {
          return new Response('Not Found', { status: 404 });
        }

        if (method === 'GET' && url.includes('/contents/')) {
          return new Response('Not Found', { status: 404 });
        }

        if (method === 'PUT' && url.includes('/contents/')) {
          putUrls.push(url);
          return new Response('Service Unavailable', { status: 503 });
        }

        return new Response('Not Found', { status: 404 });
      });

    render(<App />);

    // Auto-pull on mount handles 404 without error
    await waitFor(() => {
      expect(useWorkoutStore.getState().syncMeta.lastAiPlanStatus).toBe(
        'not_found',
      );
    });
    expect(useWorkoutStore.getState().syncMeta.lastError).toBeNull();

    // Start workout, finish 1 set, and end early -> local save succeeds and auto-push runs
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    fireEvent.click(screen.getByRole('button', { name: '세트 완료' }));
    fireEvent.click(screen.getByRole('button', { name: /RIR 2/ }));
    fireEvent.click(screen.getByRole('button', { name: '휴식 건너뛰기' }));
    fireEvent.click(screen.getByRole('button', { name: '전체 목록' }));
    fireEvent.click(screen.getByRole('button', { name: '운동 지금 마치기' }));

    expect(useWorkoutStore.getState().weightLogs).toHaveLength(1);

    await waitFor(() => {
      expect(putUrls.length).toBeGreaterThanOrEqual(1);
    });

    // Even when auto-push fails with 503, local log is saved and pending date remains queued
    await waitFor(() => {
      expect(useWorkoutStore.getState().syncMeta.lastError).not.toBeNull();
    });
    expect(useWorkoutStore.getState().syncMeta.pendingLogDates).toContain(
      '2026-11-27',
    );
    expect(fetchMock).toHaveBeenCalled();
  });
});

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
import { useHubDetectionStore } from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { useWorkoutStore } from '../../../store/workout-store';
import {
  CompletedAiActivityTrace,
  LiveAiActivityTrace,
} from '../AiActivityTrace';
import { ChatPanel } from '../ChatPanel';
import { CoachMemorySheet } from '../CoachMemorySheet';
import { stopAllHubPolling } from '../chat-service';

describe('Assistant-UI ChatPanel, Markdown, IME safety, Compaction divider, ActivityTrace, and CoachMemorySheet', () => {
  beforeEach(() => {
    stopAllHubPolling();
    relaySyncManager.disconnect();
    useHubDetectionStore.getState().reset();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    stopAllHubPolling();
    relaySyncManager.disconnect();
    useHubDetectionStore.getState().reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders @assistant-ui/react thread with safe Markdown (bold, list, GFM table, XSS blocked) and ActionBar copy/reload buttons', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const store = useWorkoutStore.getState();
    store.appendChatMessage({
      messageId: 'msg_u_1',
      role: 'user',
      text: '오늘 단백질 배분 정리해줘',
      createdAt: '2026-12-29T09:00:00.000Z',
      status: 'completed',
    });
    store.appendChatMessage({
      messageId: 'msg_a_1',
      role: 'assistant',
      inReplyToMessageId: 'msg_u_1',
      text: [
        '**오늘 단백질 전략**입니다.',
        '',
        '- 아침: 35g',
        '- 점심: 55g',
        '',
        '| 끼니 | 단백질 |',
        '| --- | --- |',
        '| 아침 | 35g |',
        '| 점심 | 55g |',
        '',
        '<script>window.__xss = true;</script>',
      ].join('\n'),
      createdAt: '2026-12-29T09:00:05.000Z',
      status: 'completed',
    });

    const { container } = render(<ChatPanel variant="page" />);

    expect(screen.getByText('오늘 단백질 배분 정리해줘')).toBeInTheDocument();
    const strongEl = container.querySelector('strong');
    expect(strongEl?.textContent).toBe('오늘 단백질 전략');
    expect(container.querySelector('table')).toBeInTheDocument();
    // Raw HTML script tag must NOT be rendered as an active <script> element
    expect(container.querySelector('script')).toBeNull();

    // ActionBar Copy & Reload buttons exist and work
    const copyButtons = screen.getAllByRole('button', { name: '응답 복사' });
    expect(copyButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(copyButtons[0]!);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });

    // Reload button re-sends the preceding user message
    const reloadBtn = screen.getByRole('button', { name: '응답 다시 생성' });
    fireEvent.click(reloadBtn);

    await waitFor(() => {
      const userMessages = useWorkoutStore
        .getState()
        .chatMessages.filter((m) => m.role === 'user');
      expect(userMessages.length).toBeGreaterThanOrEqual(2);
      expect(userMessages[userMessages.length - 1]?.text).toBe(
        '오늘 단백질 배분 정리해줘',
      );
    });
  });

  it('guards Korean IME composition on Enter and sends cleanly when composition finishes', async () => {
    render(<ChatPanel variant="sidebar" />);

    const textarea = screen.getByLabelText('AI 코치 메시지 입력');
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: '어깨가 뻐근해' } });
    fireEvent.keyDown(textarea, {
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
    });

    // Must NOT have sent while IME is composing
    expect(useWorkoutStore.getState().chatMessages).toHaveLength(0);

    // End composition and press Enter
    fireEvent.compositionEnd(textarea);
    fireEvent.change(textarea, { target: { value: '어깨가 뻐근해요' } });
    fireEvent.keyDown(textarea, {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      shiftKey: false,
    });

    await waitFor(() => {
      expect(useWorkoutStore.getState().chatMessages).toHaveLength(1);
      expect(useWorkoutStore.getState().chatMessages[0]?.text).toBe(
        '어깨가 뻐근해요',
      );
    });
  });

  it('displays compaction divider card at coveredUntilMessageId and expands summary on click', () => {
    const store = useWorkoutStore.getState();
    store.appendChatMessage({
      messageId: 'msg_old_1',
      role: 'user',
      text: '예전 대화 1',
      createdAt: '2026-12-28T09:00:00.000Z',
      status: 'completed',
    });
    store.appendChatMessage({
      messageId: 'msg_old_2',
      role: 'assistant',
      text: '예전 답변 1',
      createdAt: '2026-12-28T09:00:05.000Z',
      status: 'completed',
    });
    store.appendChatMessage({
      messageId: 'msg_new_1',
      role: 'user',
      text: '최근 대화 1',
      createdAt: '2026-12-29T09:00:00.000Z',
      status: 'completed',
    });
    store.setChatSessionSummary({
      summaryId: 'current',
      summaryText: '감량 식단 2150kcal와 주 4회 분할 루틴을 합의했어요.',
      coveredUntilMessageId: 'msg_old_2',
      coveredMessageCount: 10,
      compactedAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      compactionCount: 1,
    });

    render(<ChatPanel variant="page" />);

    const divider = screen.getByTestId('chat-compaction-divider');
    expect(divider).toHaveTextContent(
      '이전 대화 10건이 자동 컴팩션되어 요약과 코치 메모리에 반영됐어요',
    );
    expect(screen.getByTestId('compaction-status-badge')).toHaveTextContent(
      '요약 반영 (10건)',
    );

    const toggleBtn = within(divider).getByRole('button');
    fireEvent.click(toggleBtn);
    expect(
      screen.getByText('감량 식단 2150kcal와 주 4회 분할 루틴을 합의했어요.'),
    ).toBeInTheDocument();
  });

  it('supports CoachMemorySheet CRUD (create, pin toggle, edit, delete) synced immediately to store', async () => {
    render(<CoachMemorySheet open onClose={() => undefined} />);

    // 1. Add new memory
    fireEvent.click(screen.getByRole('button', { name: '새 기억 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '식단 습관' }));
    fireEvent.change(screen.getByLabelText('새 기억 내용'), {
      target: { value: '평일 아침은 그릭요거트와 오트밀을 선호해요' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장하기' }));

    expect(useWorkoutStore.getState().coachMemories).toHaveLength(1);
    const createdId = useWorkoutStore.getState().coachMemories[0]!.memoryId;
    expect(
      screen.getByText('평일 아침은 그릭요거트와 오트밀을 선호해요'),
    ).toBeInTheDocument();

    // 2. Toggle pin
    fireEvent.click(screen.getByRole('button', { name: '상단 고정' }));
    expect(useWorkoutStore.getState().coachMemories[0]?.pinned).toBe(true);
    expect(screen.getByText('고정됨')).toBeInTheDocument();

    // 3. Edit memory
    fireEvent.click(screen.getByRole('button', { name: '기억 수정' }));
    fireEvent.change(screen.getByLabelText('기억 수정 내용'), {
      target: { value: '평일 아침은 두유와 오트밀로 바꿨어요' },
    });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    expect(useWorkoutStore.getState().coachMemories[0]?.content).toBe(
      '평일 아침은 두유와 오트밀로 바꿨어요',
    );

    // 4. Delete memory
    fireEvent.click(screen.getByRole('button', { name: '기억 삭제' }));
    expect(
      useWorkoutStore
        .getState()
        .coachMemories.find((m) => m.memoryId === createdId),
    ).toBeUndefined();
    expect(useWorkoutStore.getState().coachMemories).toHaveLength(0);
  });

  it('renders LiveAiActivityTrace with real-time Hub polling + secret masking, and auto-collapses CompletedAiActivityTrace until clicked', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          activity: {
            runId: 'run_live_1',
            userMessageId: 'msg_live_1',
            status: 'running',
            startedAt: '2026-12-29T10:00:00.000Z',
            finishedAt: null,
            steps: [
              {
                stepId: 's1',
                kind: 'context',
                label: '최근 14일 식단 이력 및 체중 추세 조회',
                detail: '식단 14일치, 코치 메모리 3건 반영 sk-secret123456789012345678',
                status: 'done',
                startedAt: '2026-12-29T10:00:00.000Z',
                finishedAt: '2026-12-29T10:00:01.000Z',
                durationMs: 1000,
              },
              {
                stepId: 's2',
                kind: 'thinking',
                label: 'Antigravity AI 추론 중',
                detail: '오늘 식단과 운동 계획 조합 중',
                status: 'running',
                startedAt: '2026-12-29T10:00:01.000Z',
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const { unmount } = render(
      <LiveAiActivityTrace isRunning elapsedSeconds={4} />,
    );

    await waitFor(() => {
      expect(
        screen.getByText('최근 14일 식단 이력 및 체중 추세 조회'),
      ).toBeInTheDocument();
      expect(screen.getByText('Antigravity AI 추론 중')).toBeInTheDocument();
    });

    // Secret must be masked in displayed detail
    const liveCard = screen.getByTestId('live-ai-activity-trace');
    expect(liveCard.textContent).not.toContain('sk-secret123456789012345678');
    expect(liveCard.textContent).toContain('[REDACTED]');

    unmount();

    // Completed activity trace starts collapsed and expands on click
    render(
      <CompletedAiActivityTrace
        steps={[
          {
            stepId: 'done_1',
            kind: 'context',
            label: '최근 14일 식단 이력 조회',
            detail: '식단 14일치 반영',
            status: 'done',
            startedAt: '2026-12-29T10:00:00.000Z',
            finishedAt: '2026-12-29T10:00:01.400Z',
            durationMs: 1400,
          },
          {
            stepId: 'done_2',
            kind: 'validation',
            label: '스키마 및 안전 검증',
            detail: '제안 카드 1건 검증 완료',
            status: 'done',
            startedAt: '2026-12-29T10:00:01.400Z',
            finishedAt: '2026-12-29T10:00:02.400Z',
            durationMs: 1000,
          },
        ]}
      />,
    );

    const completedCard = screen.getByTestId('completed-ai-activity-trace');
    expect(completedCard).toHaveTextContent('작업 과정 2단계 완료 (2.4초)');
    const toggle = within(completedCard).getByRole('button');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('식단 14일치 반영')).toBeInTheDocument();
    expect(screen.getByText('제안 카드 1건 검증 완료')).toBeInTheDocument();
  });
});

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
  sanitizeActivityDisplayText,
} from '../AiActivityTrace';
import { ChatPanel } from '../ChatPanel';
import { CoachMemorySheet } from '../CoachMemorySheet';
import {
  resetCoachMemoryDeletionCache,
  stopAllHubPolling,
  syncLocalHubChatAndV3State,
} from '../chat-service';

describe('Assistant-UI ChatPanel, Markdown, IME safety, Compaction divider, ActivityTrace, and CoachMemorySheet', () => {
  beforeEach(() => {
    stopAllHubPolling();
    resetCoachMemoryDeletionCache();
    relaySyncManager.disconnect();
    useHubDetectionStore.getState().reset();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    stopAllHubPolling();
    resetCoachMemoryDeletionCache();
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

    // H-1: Reload button re-sends the preceding user message EXACTLY once (no duplicate double-send)
    const reloadBtn = screen.getByRole('button', { name: '응답 다시 생성' });
    fireEvent.click(reloadBtn);

    await waitFor(() => {
      const userMessages = useWorkoutStore
        .getState()
        .chatMessages.filter((m) => m.role === 'user');
      expect(userMessages).toHaveLength(2);
      expect(userMessages[1]?.text).toBe('오늘 단백질 배분 정리해줘');
    });
    // Allow microtasks to settle and confirm no second duplicate send arrived
    await new Promise((r) => setTimeout(r, 20));
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.filter((m) => m.role === 'user'),
    ).toHaveLength(2);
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

  it('M-2: LiveAiActivityTrace ignores stale completed activity snapshots and mismatched userMessageId', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          activity: {
            runId: 'run_prev_done',
            userMessageId: 'msg_prev_turn',
            status: 'done',
            startedAt: '2026-12-29T09:50:00.000Z',
            finishedAt: '2026-12-29T09:50:05.000Z',
            steps: [
              {
                stepId: 'stale_1',
                kind: 'context',
                label: '이전 턴 완료 단계',
                detail: '이전 턴 데이터',
                status: 'done',
                startedAt: '2026-12-29T09:50:00.000Z',
                finishedAt: '2026-12-29T09:50:05.000Z',
                durationMs: 5000,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(
      <LiveAiActivityTrace
        isRunning
        elapsedSeconds={1}
        pendingMessageId="msg_new_turn"
        fallbackLabel="새 응답을 준비 중이에요"
      />,
    );

    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('이전 턴 완료 단계')).not.toBeInTheDocument();
    expect(screen.getByText('새 응답을 준비 중이에요')).toBeInTheDocument();
  });

  it('L-1: renders CompactionDividerCard at top when coveredUntilMessageId is outside loaded message window', () => {
    const store = useWorkoutStore.getState();
    store.appendChatMessage({
      messageId: 'msg_recent_101',
      role: 'user',
      text: '최근 메시지',
      createdAt: '2026-12-29T11:00:00.000Z',
      status: 'completed',
    });
    store.setChatSessionSummary({
      summaryId: 'current',
      summaryText: '오래된 메시지 20건 요약입니다.',
      coveredUntilMessageId: 'msg_not_in_loaded_window_020',
      coveredMessageCount: 20,
      compactedAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
      compactionCount: 2,
    });

    render(<ChatPanel variant="page" />);
    const divider = screen.getByTestId('chat-compaction-divider');
    expect(divider).toHaveTextContent(
      '이전 대화 20건이 자동 컴팩션되어 요약과 코치 메모리에 반영됐어요',
    );
  });

  it('M-4: syncs CoachMemorySheet upsert/delete directly to local Hub and prevents deleted/archived memories from resurrecting', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const hubCalls: Array<{ url: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v3/memories/upsert')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        hubCalls.push({ url, body });
        return new Response(JSON.stringify({ ok: true, memory: body }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v3/memories/delete')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        hubCalls.push({ url, body });
        return new Response(
          JSON.stringify({
            ok: true,
            memoryId: body.memoryId,
            archivedAt: body.updatedAt ?? '2026-12-29T12:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/chat/messages')) {
        return new Response(JSON.stringify({ messages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v3/state')) {
        return new Response(
          JSON.stringify({
            dailyWorkoutPlans: {},
            dailyMealTimelines: {},
            dietProfile: null,
            a2uiSurfaces: {},
            dynamicFormSchemas: {},
            recentDynamicRecords: [],
            coachMemories: [
              // Stale active copy from hub before delete arrived
              {
                memoryId: 'mem_to_delete',
                category: 'preference',
                content: '삭제할 기억',
                source: 'user',
                pinned: false,
                updatedAt: '2026-12-20T00:00:00.000Z',
              },
            ],
            archivedCoachMemories: [
              {
                memoryId: 'mem_hub_archived',
                category: 'diet_habit',
                content: '허브에서 아카이브됨',
                source: 'ai',
                pinned: false,
                archived: true,
                updatedAt: '2026-12-29T12:00:00.000Z',
              },
            ],
            chatSessionSummary: null,
            lastPulledSeq: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const store = useWorkoutStore.getState();
    store.upsertCoachMemory({
      memoryId: 'mem_to_delete',
      category: 'preference',
      content: '삭제할 기억',
      source: 'user',
      pinned: false,
      updatedAt: '2026-12-20T00:00:00.000Z',
    });
    store.upsertCoachMemory({
      memoryId: 'mem_hub_archived',
      category: 'diet_habit',
      content: '허브에서 아카이브됨',
      source: 'ai',
      pinned: false,
      updatedAt: '2026-12-28T00:00:00.000Z',
    });

    render(<CoachMemorySheet open onClose={() => undefined} />);

    // Delete the specific '삭제할 기억' item -> calls POST /api/v3/memories/delete
    const targetItem = screen.getByText('삭제할 기억').closest('li')!;
    fireEvent.click(within(targetItem).getByRole('button', { name: '기억 삭제' }));

    await waitFor(() => {
      expect(
        hubCalls.some(
          (c) =>
            c.url.endsWith('/api/v3/memories/delete') &&
            (c.body as { memoryId?: string }).memoryId === 'mem_to_delete',
        ),
      ).toBe(true);
    });

    // Now sync from hub returning stale active copy of deleted memory + archived memory
    await syncLocalHubChatAndV3State('http://127.0.0.1:4318');

    const remainingIds = useWorkoutStore
      .getState()
      .coachMemories.map((m) => m.memoryId);
    expect(remainingIds).not.toContain('mem_to_delete');
    expect(remainingIds).not.toContain('mem_hub_archived');
  });

  it('M-1 (round 2): syncLocalHubChatAndV3State removes memories present in deletedCoachMemories when deletedAt >= updatedAt while keeping newer local edits', async () => {
    const store = useWorkoutStore.getState();
    store.upsertCoachMemory({
      memoryId: 'mem_mobile_deleted',
      category: 'preference',
      content: '모바일에서 삭제된 기억',
      source: 'user',
      pinned: false,
      updatedAt: '2026-12-28T10:00:00.000Z',
    });
    store.upsertCoachMemory({
      memoryId: 'mem_newer_local',
      category: 'diet_habit',
      content: '삭제보다 최신 로컬 편집',
      source: 'user',
      pinned: false,
      updatedAt: '2026-12-29T18:00:00.000Z',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/chat/messages')) {
        return new Response(JSON.stringify({ messages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v3/state')) {
        return new Response(
          JSON.stringify({
            dailyWorkoutPlans: {},
            dailyMealTimelines: {},
            dietProfile: null,
            a2uiSurfaces: {},
            dynamicFormSchemas: {},
            recentDynamicRecords: [],
            coachMemories: [],
            archivedCoachMemories: [],
            deletedCoachMemories: [
              {
                memoryId: 'mem_mobile_deleted',
                deletedAt: '2026-12-29T12:00:00.000Z',
              },
              {
                memoryId: 'mem_newer_local',
                deletedAt: '2026-12-29T12:00:00.000Z',
              },
            ],
            chatSessionSummary: null,
            lastPulledSeq: 5,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    await syncLocalHubChatAndV3State('http://127.0.0.1:4318');

    const remainingIds = useWorkoutStore
      .getState()
      .coachMemories.map((m) => m.memoryId);
    expect(remainingIds).not.toContain('mem_mobile_deleted');
    expect(remainingIds).toContain('mem_newer_local');
  });

  it('L1 (round 3): ChatPanel recovers stuck isComposingIme on blur or non-composing change', async () => {
    render(<ChatPanel variant="page" />);
    const input = screen.getByLabelText('AI 코치 메시지 입력');

    // 1) Simulate IME composition start without compositionEnd, then blur
    fireEvent.compositionStart(input);
    fireEvent.blur(input);

    fireEvent.change(input, { target: { value: '블러 복구 후 전송 테스트' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });

    await waitFor(() => {
      const userMsgs = useWorkoutStore
        .getState()
        .chatMessages.filter((m) => m.role === 'user');
      expect(
        userMsgs.some((m) => m.text === '블러 복구 후 전송 테스트'),
      ).toBe(true);
    });

    // Clear pending message status so next send is allowed
    const firstMsg = useWorkoutStore
      .getState()
      .chatMessages.find((m) => m.text === '블러 복구 후 전송 테스트');
    if (firstMsg) {
      useWorkoutStore.getState().appendChatMessage({
        ...firstMsg,
        status: 'completed',
      });
    }

    // 2) Simulate stuck compositionStart without compositionEnd or blur, recovered by non-composing change
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '체인지 복구 후 전송 테스트' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });

    await waitFor(() => {
      const userMsgs = useWorkoutStore
        .getState()
        .chatMessages.filter((m) => m.role === 'user');
      expect(
        userMsgs.some((m) => m.text === '체인지 복구 후 전송 테스트'),
      ).toBe(true);
    });
  });

  it('L2 (round 3): syncLocalHubChatAndV3State compares dietProfile, dynamicRecords, and chatSessionSummary timestamps chronologically', async () => {
    const store = useWorkoutStore.getState();
    // 2026-12-29T10:00:00.000Z is chronologically NEWER than 2026-12-29T18:00:00+09:00 (09:00Z),
    // even though lexically '18:00:00+09:00' > '10:00:00.000Z'.
    store.setDietProfile({
      goalSummary: '로컬 최신 식단 목표',
      dailyCalories: 2200,
      carbsG: 230,
      proteinG: 170,
      fatG: 65,
      preferredFoods: ['닭가슴살'],
      avoidedFoods: [],
      mealTimes: ['08:00', '12:30', '19:00'],
      updatedAt: '2026-12-29T10:00:00.000Z',
    });
    store.saveDynamicRecord({
      recordId: 'rec_tz_1',
      schemaId: 'knee_check',
      schemaVersion: 1,
      dateISO: '2026-12-29',
      recordedAt: '2026-12-29T10:00:00.000Z',
      values: { kneePain: 1 },
    });
    store.setChatSessionSummary({
      summaryId: 'current',
      summaryText: '로컬 최신 요약',
      coveredUntilMessageId: 'msg_10',
      coveredMessageCount: 10,
      compactedAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
      compactionCount: 2,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/chat/messages')) {
        return new Response(JSON.stringify({ messages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v3/state')) {
        return new Response(
          JSON.stringify({
            dailyWorkoutPlans: {},
            dailyMealTimelines: {},
            dietProfile: {
              goalSummary: '허브 과거 식단 목표',
              dailyCalories: 1900,
              carbsG: 180,
              proteinG: 150,
              fatG: 55,
              preferredFoods: ['고구마'],
              avoidedFoods: [],
              mealTimes: ['08:00', '12:30', '19:00'],
              updatedAt: '2026-12-29T18:00:00+09:00',
            },
            a2uiSurfaces: {},
            dynamicFormSchemas: {},
            recentDynamicRecords: [
              {
                recordId: 'rec_tz_1',
                schemaId: 'knee_check',
                schemaVersion: 1,
                dateISO: '2026-12-29',
                recordedAt: '2026-12-29T18:00:00+09:00',
                values: { kneePain: 8 },
              },
            ],
            coachMemories: [],
            archivedCoachMemories: [],
            deletedCoachMemories: [],
            chatSessionSummary: {
              summaryId: 'current',
              summaryText: '허브 과거 요약',
              coveredUntilMessageId: 'msg_08',
              coveredMessageCount: 8,
              compactedAt: '2026-12-29T18:00:00+09:00',
              updatedAt: '2026-12-29T18:00:00+09:00',
              compactionCount: 1,
            },
            lastPulledSeq: 6,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    await syncLocalHubChatAndV3State('http://127.0.0.1:4318');

    const nextState = useWorkoutStore.getState();
    expect(nextState.dietProfile?.goalSummary).toBe('로컬 최신 식단 목표');
    expect(
      nextState.dynamicRecords.find((r) => r.recordId === 'rec_tz_1')?.values,
    ).toEqual({ kneePain: 1 });
    expect(nextState.chatSessionSummary?.summaryText).toBe('로컬 최신 요약');
  });

  it('L3 (round 3): sanitizeActivityDisplayText masks standalone PEM header and key-value secret patterns', () => {
    const pemHeader = `${'-----BEGIN'} RSA PRIVATE ${'KEY-----'}`;
    const maskedPem = sanitizeActivityDisplayText(
      `인증 확인 중 ${pemHeader} 감지됨`,
    );
    expect(maskedPem).not.toContain('PRIVATE KEY');
    expect(maskedPem).toContain('[REDACTED]');

    const maskedKv = sanitizeActivityDisplayText(
      '설정 확인 api_key=my_secret_value_12345 및 token: abcdef123456',
    );
    expect(maskedKv).not.toContain('my_secret_value_12345');
    expect(maskedKv).not.toContain('abcdef123456');
    expect(maskedKv).toContain('api_key=[REDACTED]');
    expect(maskedKv).toContain('token: [REDACTED]');
  });
});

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
import type { AiCoachReport } from '../../../domain/ai-coach';
import {
  decodeBase64ToUtf8,
  encodeUtf8ToBase64,
} from '../../../services/github-sync-client';
import {
  clearGitHubSyncConfig,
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

describe('GitHub-backed CoachView UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Saturday, 2026-12-26 14:00 KST
    vi.setSystemTime(new Date(2026, 11, 26, 14, 0, 0));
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

  it('shows GitHub setup prompt when disconnected, hides legacy prompt copy and Gemini key UI, and saves requests locally', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '코치' }));

    // No legacy copy / external links / Gemini direct UI
    expect(
      screen.queryByRole('button', { name: /프롬프트 복사/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /프롬프트 미리보기/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Claude/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Gemini/ }),
    ).not.toBeInTheDocument();

    // Disconnected empty report state opens SettingsDrawer without Gemini API key input
    fireEvent.click(
      screen.getByRole('button', { name: 'GitHub 동기화 설정' }),
    );
    const settingsDialog = screen.getByRole('dialog', {
      name: '설정 및 데이터 관리',
    });
    expect(settingsDialog).toBeInTheDocument();
    expect(
      within(settingsDialog).queryByLabelText('개인 Gemini API 키'),
    ).not.toBeInTheDocument();
    fireEvent.click(within(settingsDialog).getByRole('button', { name: '닫기' }));

    // Submit button disabled when empty
    const submitButton = screen.getByRole('button', { name: '코치에게 전달' });
    expect(submitButton).toBeDisabled();

    // Select condition tag and write note -> saves locally and queues for sync
    const kneeTag = screen.getByRole('button', { name: '무릎 통증' });
    fireEvent.click(kneeTag);
    expect(kneeTag).toHaveAttribute('aria-pressed', 'true');
    expect(submitButton).toBeEnabled();

    const noteInput = screen.getByLabelText('코치에게 남길 메모');
    expect(noteInput).toHaveClass('text-base');
    fireEvent.change(noteInput, {
      target: {
        value: '내일 스쿼트 대신 무릎 부담이 적은 루틴으로 바꾸고 싶어요',
      },
    });
    fireEvent.click(submitButton);

    expect(useWorkoutStore.getState().coachRequests).toHaveLength(1);
    expect(useWorkoutStore.getState().syncMeta.pendingRequestDates).toEqual([
      '2026-12-26',
    ]);
    expect(screen.getByText('대기 중')).toBeInTheDocument();
    expect(screen.getByText('전송 대기')).toBeInTheDocument();
    expect(
      screen.getByText(
        '내일 스쿼트 대신 무릎 부담이 적은 루틴으로 바꾸고 싶어요',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '남긴 요청은 다음 정기 AI 점검에 반영되고, 급한 조정은 Orca 채팅에서 바로 요청할 수 있어요.',
      ),
    ).toBeInTheDocument();

    assertNoAiSlop(document.body);
  });

  it('pushes requests to requests/<date>.<deviceId>.json, pulls ai/coach.json, links replies, and shows handled badges', async () => {
    saveGitHubSyncConfig({
      owner: 'sample-user',
      repo: 'liftlog-data',
      branch: 'main',
      token: 'github_pat_coach_ui_test_secret',
    });

    const putPayloads: Array<{ url: string; body: Record<string, unknown> }> =
      [];
    let remoteCoachReport: AiCoachReport | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.includes('/contents/ai/plan.json')) {
        return new Response('Not Found', { status: 404 });
      }

      if (method === 'GET' && url.includes('/contents/ai/coach.json')) {
        if (!remoteCoachReport) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(
          JSON.stringify({
            sha: 'coach_sha_latest',
            content: encodeUtf8ToBase64(JSON.stringify(remoteCoachReport)),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url.includes('/contents/')) {
        return new Response('Not Found', { status: 404 });
      }

      if (method === 'PUT' && url.includes('/contents/')) {
        const parsedBody = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        putPayloads.push({ url, body: parsedBody });
        return new Response(
          JSON.stringify({ content: { sha: 'put_sha_ok' } }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '코치' }));

    // Connected empty state offers "지금 동기화"
    expect(
      screen.getByText('아직 도착한 코칭 리포트가 없어요'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '지금 동기화' }),
    ).toBeInTheDocument();

    // Submit a coach request -> immediately pushed to requests/2026-12-26.<deviceId>.json
    fireEvent.click(screen.getByRole('button', { name: '무릎 통증' }));
    fireEvent.change(screen.getByLabelText('코치에게 남길 메모'), {
      target: { value: '내일은 상체 위주로 진행하고 싶어요' },
    });
    fireEvent.click(screen.getByRole('button', { name: '코치에게 전달' }));

    await waitFor(() => {
      expect(
        putPayloads.some((item) => item.url.includes('/contents/requests/')),
      ).toBe(true);
    });

    const requestPut = putPayloads.find((item) =>
      item.url.includes('/contents/requests/'),
    );
    expect(requestPut?.url).toMatch(
      /\/contents\/requests\/2026-12-26\.dev_[a-z0-9]+\.json$/,
    );
    const uploadedContent = JSON.parse(
      decodeBase64ToUtf8(String(requestPut?.body.content)),
    ) as {
      schemaVersion: number;
      dateISO: string;
      requests: Array<{ id: string; tags: string[]; note: string }>;
    };
    expect(uploadedContent.schemaVersion).toBe(1);
    expect(uploadedContent.dateISO).toBe('2026-12-26');
    expect(uploadedContent.requests).toHaveLength(1);
    const createdRequestId = uploadedContent.requests[0]!.id;
    expect(uploadedContent.requests[0]?.tags).toEqual(['무릎 통증']);

    // Add a second request that will stay unhandled so we verify both badges
    fireEvent.click(screen.getByRole('button', { name: '수면 부족' }));
    fireEvent.click(screen.getByRole('button', { name: '코치에게 전달' }));

    await waitFor(() => {
      expect(useWorkoutStore.getState().coachRequests).toHaveLength(2);
    });

    // Now simulate AI bot publishing ai/coach.json handling the first request
    remoteCoachReport = {
      schemaVersion: 1,
      revision: '2026-12-26T14:17:00Z',
      generatedAt: '2026-12-26T14:17:00Z',
      basedOnLogDate: '2026-12-26',
      headline: '무릎 컨디션을 고려해 내일은 상체 위주로 전환해요',
      sections: {
        training: '이번 주 상체 프레스 볼륨과 수행력이 안정적이에요.',
        recovery: '무릎 부담을 줄이고 수면 시간을 확보하는 편이 좋아요.',
        nutrition: '상체 훈련일에는 중탄수화물 패턴을 유지해 보세요.',
        nextFocus: '다음 세션은 벤치프레스와 로우 중심으로 진행해요.',
      },
      actionItems: [
        '내일 스쿼트 대신 상체 보조 세션을 진행해요',
        '하체 워밍업은 통증이 없는 범위에서만 가볍게 체크해요',
      ],
      handledRequestIds: [createdRequestId],
      replyToRequests: [
        {
          requestId: createdRequestId,
          answer: '요청을 반영해 내일 세션은 상체 중심으로 준비해 두었어요.',
        },
      ],
    };

    fireEvent.click(
      screen.getByRole('button', { name: '코칭 리포트 새로고침' }),
    );

    await waitFor(() => {
      expect(
        screen.getByText('무릎 컨디션을 고려해 내일은 상체 위주로 전환해요'),
      ).toBeInTheDocument();
    });

    const reportSection = screen.getByRole('region', {
      name: '최신 AI 코칭 리포트',
    });
    expect(
      within(reportSection).getByText('기준 기록 2026-12-26'),
    ).toBeInTheDocument();
    expect(
      within(reportSection).getByText(
        '이번 주 상체 프레스 볼륨과 수행력이 안정적이에요.',
      ),
    ).toBeInTheDocument();
    expect(
      within(reportSection).getByText(
        '상체 훈련일에는 중탄수화물 패턴을 유지해 보세요.',
      ),
    ).toBeInTheDocument();
    expect(
      within(reportSection).getByText(
        '내일 스쿼트 대신 상체 보조 세션을 진행해요',
      ),
    ).toBeInTheDocument();
    expect(
      within(reportSection).getByText(
        '요청을 반영해 내일 세션은 상체 중심으로 준비해 두었어요.',
      ),
    ).toBeInTheDocument();
    expect(
      within(reportSection).getByText(
        '무릎 통증 / 내일은 상체 위주로 진행하고 싶어요',
      ),
    ).toBeInTheDocument();

    // Recent requests list shows "반영됨" for handled request and "대기 중" for unhandled one
    const requestSection = screen.getByRole('region', {
      name: '코치에게 상태와 요청 남기기',
    });
    expect(within(requestSection).getByText('반영됨')).toBeInTheDocument();
    expect(within(requestSection).getByText('대기 중')).toBeInTheDocument();

    // Deleting a request removes it from the list
    const deleteButtons = within(requestSection).getAllByRole('button', {
      name: '요청 삭제',
    });
    expect(deleteButtons).toHaveLength(2);
    fireEvent.click(deleteButtons[0]!);
    await waitFor(() => {
      expect(useWorkoutStore.getState().coachRequests).toHaveLength(1);
    });

    assertNoAiSlop(document.body);
  });

  it('queues requests safely on offline/API error and retries cleanly', async () => {
    saveGitHubSyncConfig({
      owner: 'sample-user',
      repo: 'liftlog-data',
      branch: 'main',
      token: 'github_pat_offline_retry_test',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'PUT' && url.includes('/contents/requests/')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response('Not Found', { status: 404 });
    });

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '코치' }));

    fireEvent.click(screen.getByRole('button', { name: '허리 뻐근함' }));
    fireEvent.click(screen.getByRole('button', { name: '코치에게 전달' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          '기기에 먼저 저장했어요. 온라인이 되면 자동으로 전달돼요.',
        ),
      ).toBeInTheDocument();
    });

    expect(useWorkoutStore.getState().coachRequests).toHaveLength(1);
    expect(useWorkoutStore.getState().syncMeta.pendingRequestDates).toEqual([
      '2026-12-26',
    ]);

    act(() => {
      vi.restoreAllMocks();
    });
    assertNoAiSlop(document.body);
  });
});

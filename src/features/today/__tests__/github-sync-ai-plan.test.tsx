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
import {
  clearGitHubSyncConfig,
  loadGitHubSyncConfig,
} from '../../../services/github-sync-storage';
import { syncManager } from '../../../services/sync-manager';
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

describe('Collapsible legacy GitHub sync inside v3 SettingsDrawer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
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

  it('runs connection test, syncs now, and clears local PAT on disconnect', async () => {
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
    const ghSection = within(dialog).getByLabelText('GitHub 동기화 설정');

    fireEvent.change(within(ghSection).getByLabelText('GitHub 사용자명'), {
      target: { value: 'sample-user' },
    });
    fireEvent.change(within(ghSection).getByLabelText('데이터 레포명'), {
      target: { value: 'liftlog-data' },
    });
    fireEvent.change(within(ghSection).getByLabelText('Fine-grained PAT'), {
      target: { value: 'github_pat_ui_test_secret' },
    });

    fireEvent.click(
      within(ghSection).getByRole('button', { name: '연결 테스트' }),
    );
    await waitFor(() => {
      expect(
        within(ghSection).getByText(
          '비공개 저장소 연결을 확인하고 설정을 저장했어요.',
        ),
      ).toBeInTheDocument();
    });
    expect(loadGitHubSyncConfig().token).toBe('github_pat_ui_test_secret');

    fireEvent.click(
      within(ghSection).getByRole('button', { name: '지금 동기화' }),
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    fireEvent.click(
      within(ghSection).getByRole('button', { name: '연결 해제' }),
    );
    expect(loadGitHubSyncConfig().token).toBe('');

    assertNoAiSlop(document.body);
  });
});

import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { clearGitHubSyncConfig } from '../../../services/github-sync-storage';
import { useWorkoutStore } from '../../../store/workout-store';

const FORBIDDEN_BRAND_REGEX = new RegExp(
  `${['\uD1A0', '\uC2A4'].join('')}|${['t', 'o', 's', 's'].join('')}`,
  'i',
);

function assertUiIntegrity(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('\u2014');
  expect(text).not.toContain('\u00B7');
  expect(FORBIDDEN_BRAND_REGEX.test(text)).toBe(false);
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

describe('Liftlog v3 Mesocycle direction, CycleConsultView, and CycleSwitchSheet UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    clearGitHubSyncConfig();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    clearGitHubSyncConfig();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('switches cycles manually from Dashboard via CycleSwitchSheet and shows active cycle badge on TodayView', () => {
    const { container } = render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    fireEvent.click(screen.getByRole('button', { name: '사이클 직접 변경' }));
    const dialog = screen.getByRole('dialog', { name: '메조사이클 선택 및 이력' });
    const phaseSection = within(dialog).getByRole('region', {
      name: '5종 메조사이클 블록 선택',
    });
    fireEvent.click(
      within(phaseSection).getByRole('button', { name: /감량 근보존/ }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '감량 근보존 4주 시작하기' }),
    );

    expect(useWorkoutStore.getState().activeCycle?.phase).toBe('cut_retention');
    expect(screen.getByText('진행 중 1주차 / 4주')).toBeInTheDocument();
    expect(screen.getByText('감량 근보존 사이클')).toBeInTheDocument();

    // Navigate back to TodayView and verify cycle badge appears in header
    fireEvent.click(within(nav).getByRole('button', { name: '오늘' }));
    expect(screen.getByText('감량 근보존 1주차')).toBeInTheDocument();

    assertUiIntegrity(container);
  });

  it('consults AI cycle direction via CycleConsultView and selects a strategy card', () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    fireEvent.click(
      screen.getByRole('button', { name: 'AI와 사이클 방향 상담하기' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'AI 사이클 방향 상담' });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /회복 및 유지기 전환/ }),
    );

    expect(useWorkoutStore.getState().activeCycle?.phase).toBe(
      'resensitization_recovery',
    );
    expect(useWorkoutStore.getState().chatMessages.length).toBeGreaterThanOrEqual(
      1,
    );
    assertUiIntegrity(document.body);
  });

  it('contains zero forbidden punctuation and brand strings across mesocycle source files', () => {
    const repoRoot = join(__dirname, '..', '..', '..');
    const filesToCheck = [
      'domain/mesocycle.ts',
      'features/mesocycle/CycleProposalCard.tsx',
      'features/mesocycle/CycleStatusCard.tsx',
      'features/mesocycle/CycleSwitchSheet.tsx',
      'features/coach/CycleConsultView.tsx',
      'features/dashboard/DashboardView.tsx',
      'features/today/TodayView.tsx',
    ];

    for (const relPath of filesToCheck) {
      const content = readFileSync(join(repoRoot, relPath), 'utf8');
      expect(content, `${relPath} contains middle dot`).not.toContain('\u00B7');
      expect(content, `${relPath} contains em dash`).not.toContain('\u2014');
      expect(
        FORBIDDEN_BRAND_REGEX.test(content),
        `${relPath} contains forbidden brand reference`,
      ).toBe(false);
    }
  });
});

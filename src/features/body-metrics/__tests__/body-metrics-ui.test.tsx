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

describe('Liftlog v3 BodyCheckInSheet and Dashboard body metrics UI', () => {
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

  it('logs weight, waist (live WHtR), knee NRS pain, and fatigue in BodyCheckInSheet and updates Dashboard cards', () => {
    const { container } = render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    const dialog = screen.getByRole('dialog', { name: '신체 체크인' });

    // Weight stepper
    fireEvent.click(
      within(dialog).getByRole('button', { name: '오늘 체중 (kg) 0.1kg 증가' }),
    );
    expect(within(dialog).getByLabelText('오늘 체중 (kg)')).toHaveValue('65.1');

    // Waist input calculates live WHtR badge
    fireEvent.change(within(dialog).getByLabelText('허리둘레 (cm)'), {
      target: { value: '78' },
    });
    expect(within(dialog).getByText(/WHtR 0\.48/)).toBeInTheDocument();

    // Knee NRS 0~10 scale
    fireEvent.click(
      within(dialog).getByRole('button', { name: '무릎 통증 (NRS) 4점' }),
    );

    // Fatigue segmented choice
    fireEvent.click(
      within(dialog).getByRole('button', { name: '조금 피곤해요' }),
    );

    assertUiIntegrity(document.body);

    fireEvent.click(
      within(dialog).getByRole('button', { name: '체크인 저장하고 AI 반영하기' }),
    );
    expect(
      screen.queryByRole('dialog', { name: '신체 체크인' }),
    ).not.toBeInTheDocument();

    const saved = useWorkoutStore.getState().bodyCheckInLogs['2026-12-29'];
    expect(saved?.bodyCheckIn?.weightKg).toBe(65.1);
    expect(saved?.bodyCheckIn?.waistCm).toBe(78);
    expect(saved?.jointPain).toEqual([{ area: 'knee', score: 4 }]);
    expect(saved?.readiness?.energyScore).toBe(2);

    // Dashboard 2x2 metric cards reflect new values
    const jointCard = screen.getByLabelText('14일 관절 안전');
    expect(
      within(jointCard).getByText('무릎 강도 조절 (NRS 4)'),
    ).toBeInTheDocument();

    assertUiIntegrity(container);
  });

  it('contains zero forbidden punctuation (middle dot, em dash) and zero forbidden brand strings across v3 UI files', () => {
    const repoRoot = join(__dirname, '..', '..', '..');
    const filesToCheck = [
      'App.tsx',
      'domain/body-metrics.ts',
      'features/body-metrics/BodyCheckInSheet.tsx',
      'features/dashboard/DashboardView.tsx',
      'features/today/TodayView.tsx',
      'features/diet/DietView.tsx',
      'features/diet/MealAdjustSheet.tsx',
      'features/coach/CoachView.tsx',
      'features/coach/ChatPanel.tsx',
      'features/coach/ProposalCard.tsx',
      'features/coach/CycleConsultView.tsx',
      'features/workout/DynamicWorkoutSession.tsx',
      'features/workout/WorkoutCompleteView.tsx',
      'features/settings/SettingsDrawer.tsx',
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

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

  const allElements = root.querySelectorAll('*');
  allElements.forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : (el.getAttribute('class') ?? '');
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

describe('BodyCheckInSheet, TrainingGoalSheet, and Dashboard body metrics UI', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Saturday, 2026-12-26 10:00 KST
    vi.setSystemTime(new Date(2026, 11, 26, 10, 0, 0));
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

  it('shows clean empty state on Dashboard, logs body check-in with NRS joint pain and optional sections, and updates all metric cards', () => {
    const { container } = render(<App />);

    // Switch to Dashboard tab
    fireEvent.click(screen.getByRole('button', { name: '대시보드' }));
    expect(screen.getByText('아직 기록 없어요')).toBeInTheDocument();
    expect(screen.getByText('21.52')).toBeInTheDocument();
    expect(screen.getByText('FFMI 20.54')).toBeInTheDocument();
    assertUiIntegrity(container);

    // Open BodyCheckInSheet via empty state CTA
    fireEvent.click(screen.getByRole('button', { name: '지금 신체 체크인하기' }));
    const dialog = screen.getByRole('dialog', { name: '오늘 신체 체크인' });

    // Weight quick steppers (+0.1 / -0.1) and fasted toggle
    const weightInput = within(dialog).getByLabelText('오늘 체중 (kg)');
    expect(weightInput).toHaveValue(65);
    fireEvent.click(within(dialog).getByRole('button', { name: '체중 0.1kg 증가' }));
    expect(weightInput).toHaveValue(65.1);
    fireEvent.click(within(dialog).getByRole('button', { name: '체중 0.1kg 감소' }));
    expect(weightInput).toHaveValue(65);

    const fastedSwitch = within(dialog).getByRole('switch', { name: '공복 측정' });
    expect(fastedSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(fastedSwitch);
    expect(fastedSwitch).toHaveAttribute('aria-checked', 'false');

    // 1-tap joint pain chip -> opens NRS editor with dynamic safety badges
    fireEvent.click(within(dialog).getByRole('button', { name: '무릎' }));
    expect(within(dialog).getByText('경미')).toBeInTheDocument();

    const nrsSlider = within(dialog).getByLabelText('무릎 통증 NRS 점수');
    fireEvent.change(nrsSlider, { target: { value: '4' } });
    expect(within(dialog).getByText('강도 조절')).toBeInTheDocument();

    fireEvent.change(nrsSlider, { target: { value: '7' } });
    expect(within(dialog).getByText('부하 중단 권고')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'NRS 6 이상이면 해당 동작 부하를 멈추고 전문 진료를 확인해 주세요.',
      ),
    ).toBeInTheDocument();

    // Collapsible sections start collapsed
    const detailToggle = within(dialog).getByRole('button', {
      name: '허리둘레, 인바디, 심박수 더 적기',
    });
    expect(detailToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(detailToggle);
    expect(detailToggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.change(within(dialog).getByLabelText('허리둘레 (cm)'), {
      target: { value: '82' },
    });
    fireEvent.change(within(dialog).getByLabelText('안정시 심박수 (bpm)'), {
      target: { value: '57' },
    });

    const functionalToggle = within(dialog).getByRole('button', {
      name: '월 1회 기능성 체크',
    });
    expect(functionalToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(functionalToggle);
    expect(functionalToggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.change(within(dialog).getByLabelText('사이드 플랭크 좌 (초)'), {
      target: { value: '70' },
    });
    fireEvent.change(within(dialog).getByLabelText('사이드 플랭크 우 (초)'), {
      target: { value: '63' },
    });
    fireEvent.click(
      within(dialog).getByRole('switch', { name: '딥스쿼트 자가 패스' }),
    );

    assertUiIntegrity(document.body);

    // Save check-in
    fireEvent.click(within(dialog).getByRole('button', { name: '오늘 체크인 저장' }));
    expect(
      screen.queryByRole('dialog', { name: '오늘 신체 체크인' }),
    ).not.toBeInTheDocument();

    // Dashboard reflects newly saved metrics
    expect(screen.getByText('오늘 기록 완료')).toBeInTheDocument();
    expect(screen.getByText('0.500 (82cm)')).toBeInTheDocument();
    expect(screen.getByText('주의')).toBeInTheDocument();
    expect(screen.getByText('최대 NRS 7 (1일)')).toBeInTheDocument();
    expect(screen.getByText('부하 중단 권고')).toBeInTheDocument();
    expect(screen.getByText(/최신 57 bpm/)).toBeInTheDocument();
    expect(screen.getByText(/사이드 플랭크 좌 70초 \/ 우 63초/)).toBeInTheDocument();
    expect(screen.getByText('딥스쿼트 통과')).toBeInTheDocument();

    assertUiIntegrity(container);
  });

  it('updates TrainingGoalProfile via TrainingGoalSheet with 2-muscle cap and updates Dashboard and Today/Coach entry points', () => {
    const { container } = render(<App />);

    // Open TrainingGoalSheet from Today tab entry button
    fireEvent.click(screen.getByRole('button', { name: '근비대' }));
    const dialog = screen.getByRole('dialog', { name: '훈련 목적 설정' });

    fireEvent.click(within(dialog).getByRole('button', { name: /스트렝스/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '대퇴사두' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '후면사슬' }));

    // 3rd muscle button disabled once 2 are selected
    expect(within(dialog).getByRole('button', { name: '가슴' })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('button', { name: '여성 기준' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '5주' }));

    assertUiIntegrity(document.body);

    fireEvent.click(within(dialog).getByRole('button', { name: '목적 저장하기' }));
    expect(
      screen.queryByRole('dialog', { name: '훈련 목적 설정' }),
    ).not.toBeInTheDocument();

    expect(useWorkoutStore.getState().trainingGoal).toEqual({
      primary: 'strength',
      focusMuscles: ['quads', 'posterior_chain'],
      sexForBenchmarks: 'female',
      preferredBlockWeeks: 5,
    });
    expect(useWorkoutStore.getState().syncMeta.profileDirty).toBe(true);

    // Verify Dashboard shows updated goal and female benchmark label
    fireEvent.click(screen.getByRole('button', { name: '대시보드' }));
    expect(screen.getByText('목적 스트렝스')).toBeInTheDocument();
    expect(screen.getByText(/여성 기준/)).toBeInTheDocument();
    expect(screen.getByText(/우선 부위 대퇴사두, 후면사슬/)).toBeInTheDocument();

    // Verify Coach tab also provides quick entry points
    fireEvent.click(screen.getByRole('button', { name: '코치' }));
    expect(screen.getByRole('button', { name: /신체 체크인/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '스트렝스' })).toBeInTheDocument();

    assertUiIntegrity(container);
  });

  it('contains zero forbidden punctuation (middle dot, em dash) and zero forbidden brand strings across all new body-metrics source files', () => {
    const repoRoot = join(__dirname, '..', '..', '..');
    const filesToCheck = [
      'domain/body-metrics.ts',
      'features/body-metrics/BodyCheckInSheet.tsx',
      'features/body-metrics/TrainingGoalSheet.tsx',
      'features/body-metrics/BodyMetricsDashboardSection.tsx',
      'features/body-metrics/index.ts',
      'features/dashboard/DashboardView.tsx',
      'features/today/TodayView.tsx',
      'features/coach/CoachView.tsx',
      'services/sync-payloads.ts',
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

import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import type { AiCoachReport } from '../../../domain/ai-coach';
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

const SAMPLE_COACH_REPORT_WITH_PROPOSAL: AiCoachReport = {
  schemaVersion: 1,
  revision: 'rev-cycle-ui-1',
  generatedAt: '2026-12-26T09:00:00Z',
  basedOnLogDate: '2026-12-26',
  headline: '볼륨 축적이 마무리되어 다음 블록 전환을 제안해요',
  sections: {
    training: '최근 4주간 주당 13세트 볼륨을 안정적으로 소화했어요.',
    recovery: '피로 점수와 수면 패턴이 양호해 고중량 전환이 가능해요.',
    nextFocus: '4주 스트렝스 전환 블록으로 3대 중량을 끌어올려 보세요.',
  },
  actionItems: ['탑세트 1~5회 집중', '백오프 4~6회로 속도 유지'],
  handledRequestIds: [],
  replyToRequests: [],
  cycleProposal: {
    proposalId: 'prop-ui-strength-01',
    createdAt: '2026-12-26T09:00:00Z',
    recommendedPhase: 'strength',
    plannedWeeks: 4,
    title: '4주 스트렝스 전환 블록을 시작해 볼까요',
    rationaleMetrics: [
      '최근 4주 부위별 평균 13.2세트 달성',
      '14일 관절 통증 기록 없음',
    ],
    weeklyAdjustments: {
      repRange: '탑세트 1~5회 / 백오프 4~6회',
      rirTarget: 'RIR 1~3',
      volumeBand: '주 8~12세트',
      hiitPerWeek: '주 0~1회',
      dietAlignment: '유지 식단과 훈련일 탄수화물 확보',
    },
    alternatives: [
      {
        phase: 'cut_retention',
        title: '감량 근보존 4주 선택',
        whenToPick: '체지방과 허리둘레를 먼저 낮추고 싶을 때',
      },
    ],
    cautionNote: '고중량 주간에는 워밍업 세트를 충분히 진행해 주세요',
    expiresAt: '2026-12-31',
  },
};

describe('Adaptive Mesocycle UI: CycleProposalCard, CycleStatusCard, CycleSwitchSheet, and TodayView integration', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Friday, 2026-12-25 10:00 KST (Friday is a weight day: Lower A)
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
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

  it('renders CycleProposalCard at top of CoachView and supports 1-tap accept, alternative accept, and dismiss', () => {
    useWorkoutStore
      .getState()
      .applyPulledAiCoachReport(
        SAMPLE_COACH_REPORT_WITH_PROPOSAL,
        'loaded',
        '2026-12-26T09:00:00Z',
      );

    const { container } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '코치' }));

    const proposalCard = screen.getByRole('region', { name: 'AI 사이클 제안' });
    expect(
      within(proposalCard).getByText('4주 스트렝스 전환 블록을 시작해 볼까요'),
    ).toBeInTheDocument();
    expect(
      within(proposalCard).getByText('최근 4주 부위별 평균 13.2세트 달성'),
    ).toBeInTheDocument();
    expect(
      within(proposalCard).getByText(
        '고중량 주간에는 워밍업 세트를 충분히 진행해 주세요',
      ),
    ).toBeInTheDocument();

    // Expand alternatives and accept alternative in 1 tap
    const altToggle = within(proposalCard).getByRole('button', {
      name: '다른 대안 사이클 보기 (1)',
    });
    expect(altToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(altToggle);
    expect(altToggle).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(proposalCard).getByText('감량 근보존 4주 선택'),
    ).toBeInTheDocument();

    assertUiIntegrity(container);

    fireEvent.click(
      within(proposalCard).getByRole('button', { name: '감량 근보존으로 시작' }),
    );

    expect(useWorkoutStore.getState().activeCycle?.phase).toBe('cut_retention');
    expect(useWorkoutStore.getState().activeCycle?.startedBy).toBe(
      'ai_proposal',
    );
    expect(
      screen.queryByRole('region', { name: 'AI 사이클 제안' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('감량 근보존 1주차 / 4주')).toBeInTheDocument();

    // Load a new proposal and test direct recommendation acceptance
    act(() => {
      useWorkoutStore.getState().applyPulledAiCoachReport(
        {
          ...SAMPLE_COACH_REPORT_WITH_PROPOSAL,
          revision: 'rev-cycle-ui-2',
          cycleProposal: {
            ...SAMPLE_COACH_REPORT_WITH_PROPOSAL.cycleProposal!,
            proposalId: 'prop-ui-strength-02',
          },
        },
        'loaded',
      );
    });

    const secondCard = screen.getByRole('region', { name: 'AI 사이클 제안' });
    fireEvent.click(
      within(secondCard).getByRole('button', { name: '이 사이클로 시작' }),
    );
    expect(useWorkoutStore.getState().activeCycle?.phase).toBe('strength');
    expect(useWorkoutStore.getState().cycleHistory).toHaveLength(1);

    // Load a third proposal and dismiss it ("현재 사이클 유지")
    act(() => {
      useWorkoutStore.getState().applyPulledAiCoachReport(
        {
          ...SAMPLE_COACH_REPORT_WITH_PROPOSAL,
          revision: 'rev-cycle-ui-3',
          cycleProposal: {
            ...SAMPLE_COACH_REPORT_WITH_PROPOSAL.cycleProposal!,
            proposalId: 'prop-ui-strength-03',
          },
        },
        'loaded',
      );
    });

    const thirdCard = screen.getByRole('region', { name: 'AI 사이클 제안' });
    fireEvent.click(
      within(thirdCard).getByRole('button', { name: '현재 사이클 유지' }),
    );
    expect(
      screen.queryByRole('region', { name: 'AI 사이클 제안' }),
    ).not.toBeInTheDocument();
    expect(useWorkoutStore.getState().dismissedCycleProposalIds).toContain(
      'prop-ui-strength-03',
    );
    expect(useWorkoutStore.getState().activeCycle?.phase).toBe('strength');

    assertUiIntegrity(container);
  });

  it('never re-exposes an accepted proposal after manual switch or clear (H3) and resets accordion state on new proposal (L1)', () => {
    useWorkoutStore
      .getState()
      .applyPulledAiCoachReport(
        SAMPLE_COACH_REPORT_WITH_PROPOSAL,
        'loaded',
        '2026-12-26T09:00:00Z',
      );

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '코치' }));

    // Expand alternatives on proposal 1
    const card1 = screen.getByRole('region', { name: 'AI 사이클 제안' });
    const altBtn1 = within(card1).getByRole('button', {
      name: '다른 대안 사이클 보기 (1)',
    });
    fireEvent.click(altBtn1);
    expect(altBtn1).toHaveAttribute('aria-expanded', 'true');

    // L1: When a new proposalId arrives, CycleProposalCard remounts and collapses alternatives
    act(() => {
      useWorkoutStore.getState().applyPulledAiCoachReport(
        {
          ...SAMPLE_COACH_REPORT_WITH_PROPOSAL,
          revision: 'rev-l1-next',
          cycleProposal: {
            ...SAMPLE_COACH_REPORT_WITH_PROPOSAL.cycleProposal!,
            proposalId: 'prop-ui-l1-reset',
          },
        },
        'loaded',
      );
    });
    const card2 = screen.getByRole('region', { name: 'AI 사이클 제안' });
    expect(
      within(card2).getByRole('button', { name: '다른 대안 사이클 보기 (1)' }),
    ).toHaveAttribute('aria-expanded', 'false');

    // Accept proposal -> switch manually -> clear back to default -> accepted proposal stays hidden (H3)
    fireEvent.click(
      within(card2).getByRole('button', { name: '이 사이클로 시작' }),
    );
    expect(
      screen.queryByRole('region', { name: 'AI 사이클 제안' }),
    ).not.toBeInTheDocument();

    act(() => {
      useWorkoutStore.getState().startManualCycle('hypertrophy', 5);
    });
    expect(
      screen.queryByRole('region', { name: 'AI 사이클 제안' }),
    ).not.toBeInTheDocument();

    act(() => {
      useWorkoutStore.getState().clearActiveCycle();
    });
    expect(
      screen.queryByRole('region', { name: 'AI 사이클 제안' }),
    ).not.toBeInTheDocument();
  });

  it('shows deload badge on CycleStatusCard and MesocycleTimeline (M1/M5), and expands detail badges only on selected CycleSwitchSheet card (L3)', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '대시보드' }));

    // L3: Open CycleSwitchSheet -> only the selected card renders its 4 detail badges
    fireEvent.click(
      screen.getByRole('button', { name: '사이클 선택 및 이력 보기' }),
    );
    const dialog = screen.getByRole('dialog', { name: '메조사이클 선택 및 이력' });
    const phaseSection = within(dialog).getByRole('region', {
      name: '5종 메조사이클 블록 선택',
    });
    // Default selected is hypertrophy -> its detail badge is shown, strength's detail badge is hidden
    expect(within(phaseSection).getByText('주력 6~12회')).toBeInTheDocument();
    expect(
      within(phaseSection).queryByText('탑 1~5회 / 백오프 4~6회'),
    ).not.toBeInTheDocument();

    // Selecting recovery shows recovery details and hides hypertrophy details
    fireEvent.click(
      within(phaseSection).getByRole('button', { name: /디로드 및 관절 회복/ }),
    );
    expect(
      within(phaseSection).getByText('가벼운 강도 (-10%)'),
    ).toBeInTheDocument();
    expect(
      within(phaseSection).queryByText('주력 6~12회'),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole('button', {
        name: '디로드 및 관절 회복 2주 시작하기',
      }),
    );

    // M1: 디로드 주간 badge is visible on CycleStatusCard
    const statusCard = screen.getByRole('region', {
      name: '현재 훈련 사이클 상태',
    });
    expect(within(statusCard).getByText('디로드 주간')).toBeInTheDocument();

    // M5: MesocycleTimeline aligns with activeCycle deload badge
    const timeline = screen.getByRole('region', {
      name: '6주 주기화 및 근력 균형',
    });
    expect(
      within(timeline).getByText('디로드 회복 1주차 디로드'),
    ).toBeInTheDocument();

    assertUiIntegrity(document.body);
  });

  it('keeps TodayView preview aligned with todayISO when pulling another weekday early (H4)', () => {
    // Today is Friday 2026-12-25. Start a 5-week hypertrophy cycle on 2026-11-29 (day 27 = Week 4 overload on Fri 12-25,
    // while Sun 12-27 is day 29 = Week 5 deload!). Previewing Tuesday or Sunday must match todayISO (Week 4 overload).
    vi.setSystemTime(new Date(2026, 10, 29, 10, 0, 0)); // 2026-11-29
    useWorkoutStore.getState().startManualCycle('hypertrophy', 5);
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0)); // Fri 2026-12-25 (Week 4)

    render(<App />);

    // Preview Sunday (2026-12-27, Lower B or weight day; wait let's check Tuesday 12-22 vs Sunday 12-27)
    // Click Sunday in DayStrip (which is day 29 = week 5 if selectedDateISO were used, vs week 4 with todayISO)
    // First switch to classic or pick a weight day on Sunday -> in default program, let's check Sat (12-26) or Sun (12-27):
    // Actually on 2026-11-29 + 27 days = 2026-12-26 (Sat) is day 28 (Week 4), 2026-12-27 (Sun) is day 29 (Week 5).
    // If we start hypertrophy on 2026-11-28 (Sat):
    // - Fri 2026-12-25 is elapsed 27 days -> day 28 -> Week 4 (overload, 125kg)!
    // - Sat 2026-12-26 (Upper B weight day!) is elapsed 28 days -> day 29 -> Week 5 (deload, -10%)!
    vi.setSystemTime(new Date(2026, 10, 28, 10, 0, 0)); // 2026-11-28
    act(() => {
      useWorkoutStore.getState().startManualCycle('hypertrophy', 5);
    });
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0)); // Fri 2026-12-25 (Week 4)
    cleanup();

    render(<App />);

    // Select Saturday (토) in DayStrip to pull Saturday's lift early today (Fri)
    fireEvent.click(screen.getByRole('button', { name: /토/ }));

    // Top chip & session card chip reflect todayISO (Week 4, NOT Week 5 deload!)
    expect(screen.getByText('근비대 축적 4주차 / 5주')).toBeInTheDocument();
    expect(screen.getByText('근비대 축적 4주차')).toBeInTheDocument();

    // Start Saturday workout early today -> activeSession must match Week 4 non-deload (cycleWeek !== 6)
    fireEvent.click(
      screen.getByRole('button', { name: /당겨서 시작하기/ }),
    );
    expect(useWorkoutStore.getState().activeSession?.cycleWeek).toBe(1);
  });

  it('switches cycles manually via CycleSwitchSheet on Dashboard, updates MuscleVolumeCard band, and displays history', () => {
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '대시보드' }));

    // Empty state before starting any cycle
    expect(screen.getByText('목적에 맞는 사이클 시작하기')).toBeInTheDocument();
    expect(screen.getByText('10~14세트 권장')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '사이클 선택 및 이력 보기' }),
    );
    const dialog = screen.getByRole('dialog', { name: '메조사이클 선택 및 이력' });

    // Select hypertrophy 6주 and start
    const phaseSection = within(dialog).getByRole('region', {
      name: '5종 메조사이클 블록 선택',
    });
    fireEvent.click(
      within(phaseSection).getByRole('button', { name: /근비대 축적/ }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '6주' }));
    fireEvent.change(within(dialog).getByLabelText('전환 메모 (선택)'), {
      target: { value: '상체 볼륨 집중' },
    });

    assertUiIntegrity(document.body);

    fireEvent.click(
      within(dialog).getByRole('button', { name: '근비대 축적 6주 시작하기' }),
    );
    expect(
      screen.queryByRole('dialog', { name: '메조사이클 선택 및 이력' }),
    ).not.toBeInTheDocument();

    expect(screen.getByText('근비대 축적 1주차 / 6주')).toBeInTheDocument();
    // MuscleVolumeCard reflects hypertrophy 10~16세트 권장
    expect(screen.getByText('10~16세트 권장')).toBeInTheDocument();

    // Reopen sheet, switch to recovery 2주, and verify previous hypertrophy appears in history
    fireEvent.click(
      screen.getByRole('button', { name: /사이클 전환 및 이력 보기/ }),
    );
    const dialog2 = screen.getByRole('dialog', { name: '메조사이클 선택 및 이력' });
    const phaseSection2 = within(dialog2).getByRole('region', {
      name: '5종 메조사이클 블록 선택',
    });
    fireEvent.click(
      within(phaseSection2).getByRole('button', { name: /디로드 및 관절 회복/ }),
    );
    fireEvent.click(
      within(dialog2).getByRole('button', {
        name: '디로드 및 관절 회복 2주 시작하기',
      }),
    );

    expect(screen.getByText('디로드 및 관절 회복 1주차 / 2주')).toBeInTheDocument();
    expect(screen.getByText('5~7세트 디로드 권장')).toBeInTheDocument();

    // Reopen and verify history entry + reset to default mode
    fireEvent.click(
      screen.getByRole('button', { name: /사이클 전환 및 이력 보기/ }),
    );
    const dialog3 = screen.getByRole('dialog', { name: '메조사이클 선택 및 이력' });
    const historySection = within(dialog3).getByRole('region', {
      name: '지난 사이클 이력',
    });
    expect(within(historySection).getByText('근비대 축적')).toBeInTheDocument();
    expect(within(historySection).getByText('총 1건')).toBeInTheDocument();

    fireEvent.click(
      within(dialog3).getByRole('button', { name: '기본 모드로 되돌리기' }),
    );
    expect(useWorkoutStore.getState().activeCycle).toBeNull();
    expect(screen.getByText('10~14세트 권장')).toBeInTheDocument();

    assertUiIntegrity(container);
  });

  it('shows active cycle chip on TodayView and keeps already-started activeSession immutable after switching cycles', () => {
    // Start hypertrophy cycle on Friday 2026-12-25 (Lower A: squat_top default 125kg)
    useWorkoutStore.getState().startManualCycle('hypertrophy', 5);

    const { container } = render(<App />);

    // TodayView shows active cycle chip and hypertrophy rep range (6~8회)
    expect(screen.getByText('근비대 축적 1주차')).toBeInTheDocument();
    expect(
      screen.getByText('백 스쿼트 125kg 6~8회에 도전해요'),
    ).toBeInTheDocument();
    assertUiIntegrity(container);

    // Start workout -> captures 125kg in activeSession
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    expect(
      screen.getByRole('button', { name: '중량 125kg, 직접 입력 열기' }),
    ).toBeInTheDocument();

    // Switch activeCycle to resensitization_recovery (-10% weight) while session is in progress
    act(() => {
      useWorkoutStore
        .getState()
        .startManualCycle('resensitization_recovery', 2, '긴급 회복 전환');
    });

    // Active session must remain immutable (still 125kg, NOT lowered to 115kg!)
    const activeSession = useWorkoutStore.getState().activeSession;
    expect(activeSession?.exercises[0]?.sets[0]?.weightKg).toBe(125);
    expect(
      screen.getByRole('button', { name: '중량 125kg, 직접 입력 열기' }),
    ).toBeInTheDocument();
  });

  it('contains zero forbidden punctuation (middle dot, em dash) and zero forbidden brand strings across all mesocycle source files', () => {
    const repoRoot = join(__dirname, '..', '..', '..');
    const filesToCheck = [
      'domain/mesocycle.ts',
      'domain/ai-coach.ts',
      'domain/volume-engine.ts',
      'features/mesocycle/CycleProposalCard.tsx',
      'features/mesocycle/CycleStatusCard.tsx',
      'features/mesocycle/CycleSwitchSheet.tsx',
      'features/mesocycle/index.ts',
      'features/coach/CoachView.tsx',
      'features/dashboard/DashboardView.tsx',
      'features/dashboard/MuscleVolumeCard.tsx',
      'features/today/TodayView.tsx',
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

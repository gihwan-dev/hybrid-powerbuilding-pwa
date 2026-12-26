import { describe, expect, it } from 'vitest';
import { AiCoachReportSchema } from '../ai-coach';
import { applyAiSessionOverride, type AiSessionOverride } from '../ai-plan';
import {
  ActiveMesocycleSchema,
  AiCycleProposalSchema,
  CYCLE_PHASE_META,
  CYCLE_PHASE_ORDER,
  MesocycleHistoryEntrySchema,
  applyMesocycleToSession,
  computeCompletedCycleWeeks,
  formatLocalIsoDate,
  getMesocycleProgress,
  isCycleProposalActive,
  type ActiveMesocycle,
  type AiCycleProposal,
} from '../mesocycle';
import { prescribeSession } from '../progression-engine';
import { DEFAULT_USER_PROFILE } from '../routine-model-a';
import type { WeightSessionLog } from '../types';
import { calculateWeeklyMuscleVolume } from '../volume-engine';

function buildTuesdayBaseSession() {
  return prescribeSession({
    dayKey: 'tue',
    cycleWeek: 1,
    weightLogs: [],
    baseOneRm: DEFAULT_USER_PROFILE.baseOneRm,
  });
}

describe('adaptive 5-phase mesocycle domain model', () => {
  it('defines all 5 phases with valid metadata and Zod schemas', () => {
    expect(CYCLE_PHASE_ORDER).toEqual([
      'hypertrophy',
      'strength',
      'functional_conditioning',
      'cut_retention',
      'resensitization_recovery',
    ]);

    expect(CYCLE_PHASE_META.hypertrophy.defaultWeeks).toBe(5);
    expect(CYCLE_PHASE_META.hypertrophy.volumeBand).toEqual({ min: 10, max: 16 });
    expect(CYCLE_PHASE_META.strength.volumeBand).toEqual({ min: 8, max: 12 });
    expect(CYCLE_PHASE_META.cut_retention.volumeBand).toEqual({ min: 8, max: 10 });
    expect(CYCLE_PHASE_META.resensitization_recovery.volumeBand).toEqual({
      min: 5,
      max: 7,
    });

    const cycle = ActiveMesocycleSchema.parse({
      id: 'cycle_1',
      phase: 'hypertrophy',
      startDateISO: '2026-12-01',
      plannedWeeks: 5,
      startedBy: 'manual',
      reason: '근비대 축적 시작',
    });
    expect(cycle.phase).toBe('hypertrophy');

    expect(
      ActiveMesocycleSchema.safeParse({
        id: 'cycle_bad',
        phase: 'hypertrophy',
        startDateISO: '2026-12-01',
        plannedWeeks: 9,
        startedBy: 'manual',
        reason: '초과 주차',
      }).success,
    ).toBe(false);

    const history = MesocycleHistoryEntrySchema.parse({
      id: 'cycle_1',
      phase: 'hypertrophy',
      startDateISO: '2026-12-01',
      endDateISO: '2026-12-28',
      plannedWeeks: 4,
      completedWeeks: computeCompletedCycleWeeks('2026-12-01', '2026-12-28'),
    });
    expect(history.completedWeeks).toBe(4);
  });

  it('applies hypertrophy overload and final week deload correctly', () => {
    const base = buildTuesdayBaseSession();
    const cycle: ActiveMesocycle = {
      id: 'cycle_hyp',
      phase: 'hypertrophy',
      startDateISO: '2026-12-01',
      plannedWeeks: 5,
      startedBy: 'manual',
      reason: '근비대 축적',
    };

    // Week 2 overload
    const week2 = applyMesocycleToSession(base, cycle, '2026-12-10');
    expect(week2.progress.currentWeek).toBe(2);
    expect(week2.progress.isDeloadWeek).toBe(false);
    expect(week2.session.isDeloadWeek).toBe(false);
    expect(week2.session.appliedMesocycle).toEqual({
      phase: 'hypertrophy',
      label: '근비대 축적',
      currentWeek: 2,
      plannedWeeks: 5,
      isDeloadWeek: false,
    });

    const benchTop = week2.session.exercises.find(
      (ex) => ex.definition.id === 'bench_top',
    )!;
    const benchBackoff = week2.session.exercises.find(
      (ex) => ex.definition.id === 'bench_backoff',
    )!;
    const inclineDb = week2.session.exercises.find(
      (ex) => ex.definition.id === 'incline_db_press',
    )!;
    const carry = week2.session.exercises.find(
      (ex) => ex.definition.id === 'suitcase_carry',
    )!;

    expect(benchTop.repsMin).toBe(6);
    expect(benchTop.repsMax).toBe(8);
    expect(benchTop.targetRirMin).toBe(1);
    expect(benchTop.targetRirMax).toBe(2);
    expect(benchBackoff.sets).toBe(4); // 3 -> +1 set
    expect(benchBackoff.repsMin).toBe(8);
    expect(benchBackoff.repsMax).toBe(10);
    expect(inclineDb.repsMin).toBe(8);
    expect(inclineDb.repsMax).toBe(12);
    expect(carry.skipRir).toBe(true);
    expect(carry.repsMin).toBe(1);

    // Week 5 deload (day 29 -> 2026-12-29)
    const week5 = applyMesocycleToSession(base, cycle, '2026-12-29');
    expect(week5.progress.currentWeek).toBe(5);
    expect(week5.progress.isDeloadWeek).toBe(true);
    expect(week5.session.isDeloadWeek).toBe(true);
    const week5Top = week5.session.exercises.find(
      (ex) => ex.definition.id === 'bench_top',
    )!;
    expect(week5Top.prescribedWeightKg).toBe(80); // 90 * 0.9 = 81 -> roundTo5 = 80
    expect(week5Top.targetRirMin).toBe(3);
    expect(week5Top.targetRirMax).toBe(4);
  });

  it('applies strength, functional_conditioning, cut_retention, and resensitization_recovery prescriptions', () => {
    const base = buildTuesdayBaseSession();

    // 1. Strength
    const strength = applyMesocycleToSession(
      base,
      {
        id: 'c_str',
        phase: 'strength',
        startDateISO: '2026-12-01',
        plannedWeeks: 4,
        startedBy: 'manual',
        reason: '스트렝스 전환',
      },
      '2026-12-05',
    ).session;

    const strTop = strength.exercises.find((e) => e.definition.id === 'bench_top')!;
    const strBackoff = strength.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;
    const strRow = strength.exercises.find(
      (e) => e.definition.id === 'pendlay_row',
    )!;
    expect(strTop.repsMin).toBe(1);
    expect(strTop.repsMax).toBe(5);
    expect(strTop.targetRirMin).toBe(1);
    expect(strTop.targetRirMax).toBe(3);
    expect(strBackoff.repsMin).toBe(4);
    expect(strBackoff.repsMax).toBe(6);
    expect(strRow.sets).toBe(3); // 4 -> 3

    // 2. Functional conditioning
    const functional = applyMesocycleToSession(
      base,
      {
        id: 'c_func',
        phase: 'functional_conditioning',
        startDateISO: '2026-12-01',
        plannedWeeks: 4,
        startedBy: 'manual',
        reason: '기능성 컨디셔닝',
      },
      '2026-12-05',
    ).session;

    const funcBackoff = functional.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;
    const funcCarry = functional.exercises.find(
      (e) => e.definition.id === 'suitcase_carry',
    )!;
    const funcDbPress = functional.exercises.find(
      (e) => e.definition.id === 'incline_db_press',
    )!;
    expect(funcBackoff.sets).toBe(2); // 3 -> 2 barbell maintenance
    expect(funcBackoff.targetRirMin).toBe(2);
    expect(funcBackoff.targetRirMax).toBe(3);
    expect(funcCarry.sets).toBe(4); // 3 -> +1 emphasized carry
    expect(funcDbPress.sets).toBe(4); // per-hand unilateral emphasized

    // 3. Cut retention
    const cut = applyMesocycleToSession(
      base,
      {
        id: 'c_cut',
        phase: 'cut_retention',
        startDateISO: '2026-12-01',
        plannedWeeks: 4,
        startedBy: 'manual',
        reason: '감량 근보존',
      },
      '2026-12-05',
    ).session;

    const cutTop = cut.exercises.find((e) => e.definition.id === 'bench_top')!;
    const cutBackoff = cut.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;
    expect(cutTop.prescribedWeightKg).toBe(90); // top weight maintained
    expect(cutTop.repsMin).toBe(3);
    expect(cutTop.repsMax).toBe(6);
    expect(cutTop.targetRirMin).toBe(2);
    expect(cutTop.targetRirMax).toBe(2);
    expect(cutBackoff.sets).toBe(2); // 3 -> 2 trimmed

    // 4. Resensitization recovery (-10% gym increment rounding, sets halved min 1, RIR 3~4)
    const recovery = applyMesocycleToSession(
      base,
      {
        id: 'c_rec',
        phase: 'resensitization_recovery',
        startDateISO: '2026-12-01',
        plannedWeeks: 2,
        startedBy: 'manual',
        reason: '관절 회복',
      },
      '2026-12-02',
    ).session;

    expect(recovery.isDeloadWeek).toBe(true);
    const recTop = recovery.exercises.find((e) => e.definition.id === 'bench_top')!;
    const recBackoff = recovery.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;
    const recRow = recovery.exercises.find(
      (e) => e.definition.id === 'pendlay_row',
    )!;
    const recDb = recovery.exercises.find(
      (e) => e.definition.id === 'incline_db_press',
    )!;

    expect(recTop.sets).toBe(1); // min 1 set
    expect(recTop.prescribedWeightKg).toBe(80); // 90 * 0.9 = 81 -> 80kg (barbell 5kg step)
    expect(recTop.targetRirMin).toBe(3);
    expect(recTop.targetRirMax).toBe(4);
    expect(recBackoff.prescribedWeightKg).toBe(70); // 80 * 0.9 = 72 -> 70kg
    expect(recRow.sets).toBe(2); // 4 -> 2 (-50%)
    expect(recRow.prescribedWeightKg).toBe(65); // 70 * 0.9 = 63 -> 65kg
    expect(recDb.prescribedWeightKg).toBe(25); // 28 * 0.9 = 25.2 -> 25kg (dumbbell 2.5kg step)
  });

  it('enforces priority: ai/plan.json > activeCycle > default template', () => {
    const base = buildTuesdayBaseSession();
    const activeCycle: ActiveMesocycle = {
      id: 'c_str_prio',
      phase: 'strength',
      startDateISO: '2026-12-01',
      plannedWeeks: 4,
      startedBy: 'ai_proposal',
      proposalId: 'prop_1',
      reason: '스트렝스 전환',
    };

    const afterCycle = applyMesocycleToSession(base, activeCycle, '2026-12-08').session;

    const aiOverride: AiSessionOverride = {
      targetDateISO: '2026-12-08',
      reason: '어깨 피로 반영해 벤치 탑세트만 85kg 3회로 조정해요',
      exerciseOverrides: [
        {
          exerciseId: 'bench_top',
          weightKg: 85,
          reps: 3,
          sets: 2,
          targetRirMin: 2,
          targetRirMax: 2,
          reason: '어깨 보호를 위해 85kg 2세트 x 3회로 조정했어요',
        },
      ],
    };

    const finalResult = applyAiSessionOverride(afterCycle, aiOverride);
    const top = finalResult.session.exercises.find(
      (e) => e.definition.id === 'bench_top',
    )!;
    const backoff = finalResult.session.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;

    // AI override wins on bench_top explicit fields
    expect(top.prescribedWeightKg).toBe(85);
    expect(top.sets).toBe(2);
    expect(top.repsMin).toBe(3);
    expect(top.repsMax).toBe(3);
    expect(top.targetRirMin).toBe(2);
    expect(top.targetRirMax).toBe(2);
    expect(top.progressionBadge).toBe('AI 조정');
    expect(top.aiAdjustmentReason).toBe(
      '어깨 보호를 위해 85kg 2세트 x 3회로 조정했어요',
    );

    // Non-overridden bench_backoff retains activeCycle's strength prescription (4~6 reps, RIR 1~3)
    expect(backoff.repsMin).toBe(4);
    expect(backoff.repsMax).toBe(6);
    expect(backoff.targetRirMin).toBe(1);
    expect(backoff.targetRirMax).toBe(3);
    expect(backoff.mesocycleBadge).toBe('스트렝스 백오프');
  });

  it('computes local-date progress accurately across KST midnight boundaries', () => {
    const cycle: ActiveMesocycle = {
      id: 'c_kst',
      phase: 'strength',
      startDateISO: '2026-12-20',
      plannedWeeks: 4,
      startedBy: 'manual',
      reason: 'KST 경계 테스트',
    };

    // 2026-12-27 01:00 local (in KST this is 2026-12-26T16:00:00Z in UTC!)
    const localAfterMidnight = new Date(2026, 11, 27, 1, 0, 0);
    const localDateISO = formatLocalIsoDate(localAfterMidnight);
    expect(localDateISO).toBe('2026-12-27');

    // Day 8 (elapsedDays = 7) -> Week 2!
    const progressWeek2 = getMesocycleProgress(cycle, localDateISO);
    expect(progressWeek2.currentWeek).toBe(2);
    expect(progressWeek2.endDateISO).toBe('2027-01-16');
    expect(progressWeek2.daysRemaining).toBe(20);
    expect(progressWeek2.isCompletionWindow).toBe(false);

    // Final week (2027-01-10 = day 22 = week 4)
    const progressFinalWeek = getMesocycleProgress(cycle, '2027-01-10');
    expect(progressFinalWeek.currentWeek).toBe(4);
    expect(progressFinalWeek.daysRemaining).toBe(6);
    expect(progressFinalWeek.isCompletionWindow).toBe(true);
    expect(progressFinalWeek.isCompleted).toBe(false);

    // After endDateISO
    const progressPastEnd = getMesocycleProgress(cycle, '2027-01-18');
    expect(progressPastEnd.currentWeek).toBe(4);
    expect(progressPastEnd.daysRemaining).toBe(0);
    expect(progressPastEnd.isCompletionWindow).toBe(true);
    expect(progressPastEnd.isCompleted).toBe(true);
  });

  it('updates calculateWeeklyMuscleVolume bands per activeCyclePhase while preserving 10~14 default', () => {
    // Legacy default (no activeCyclePhase)
    const defaultVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      cycleWeek: 1,
    });
    expect(defaultVol[0]?.targetMinSets).toBe(10);
    expect(defaultVol[0]?.targetMaxSets).toBe(14);

    // Hypertrophy (10~16)
    const hypVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      activeCyclePhase: 'hypertrophy',
    });
    expect(hypVol[0]?.targetMinSets).toBe(10);
    expect(hypVol[0]?.targetMaxSets).toBe(16);

    // Strength (8~12)
    const strVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      activeCyclePhase: 'strength',
    });
    expect(strVol[0]?.targetMinSets).toBe(8);
    expect(strVol[0]?.targetMaxSets).toBe(12);

    // Cut retention (8~10)
    const cutVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      activeCyclePhase: 'cut_retention',
    });
    expect(cutVol[0]?.targetMinSets).toBe(8);
    expect(cutVol[0]?.targetMaxSets).toBe(10);

    // Resensitization recovery (5~7)
    const recVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      activeCyclePhase: 'resensitization_recovery',
    });
    expect(recVol[0]?.targetMinSets).toBe(5);
    expect(recVol[0]?.targetMaxSets).toBe(7);

    // Hypertrophy deload week halves 10~16 -> 5~8
    const hypDeloadVol = calculateWeeklyMuscleVolume({
      weekStartISO: '2026-12-21',
      weightLogs: [],
      activeCyclePhase: 'hypertrophy',
      isCycleDeloadWeek: true,
    });
    expect(hypDeloadVol[0]?.targetMinSets).toBe(5);
    expect(hypDeloadVol[0]?.targetMaxSets).toBe(8);
  });

  it('validates AiCycleProposal inside AiCoachReport and filters active/dismissed/expired proposals', () => {
    const proposal: AiCycleProposal = AiCycleProposalSchema.parse({
      proposalId: 'prop-2026-12-26',
      createdAt: '2026-12-26T09:00:00Z',
      recommendedPhase: 'strength',
      plannedWeeks: 4,
      title: '근비대 축적이 안정화되어 4주 스트렝스 전환을 추천해요',
      rationaleMetrics: [
        '최근 4주 3대 볼륨 달성률 94%',
        '체중 7일 평균 65.2kg으로 안정적',
      ],
      weeklyAdjustments: {
        repRange: '탑세트 1~5회 / 백오프 4~6회',
        rirTarget: 'RIR 1~3',
        volumeBand: '주 8~12세트',
        hiitPerWeek: '주 0~1회',
        dietAlignment: '유지 칼로리와 훈련일 탄수화물 확보',
      },
      alternatives: [
        {
          phase: 'hypertrophy',
          title: '근비대 4주 연장',
          whenToPick: '상체 근육량 보강에 더 집중하고 싶을 때',
        },
      ],
      cautionNote: '무릎 통증이 3 이상 올라가면 회복 블록으로 전환해 주세요',
      expiresAt: '2026-12-31',
    });

    const report = AiCoachReportSchema.parse({
      schemaVersion: 1,
      revision: 'rev-1',
      generatedAt: '2026-12-26T09:00:00Z',
      basedOnLogDate: '2026-12-26',
      headline: '다음 4주 스트렝스 전환 준비 완료',
      sections: {
        training: '볼륨 적응이 끝났어요.',
        recovery: '피로가 낮아 고중량 전환에 적합해요.',
        nextFocus: '탑세트 1~5회 집중을 권장해요.',
      },
      cycleProposal: proposal,
    });
    expect(report.cycleProposal?.proposalId).toBe('prop-2026-12-26');

    expect(isCycleProposalActive(proposal, [], null, '2026-12-27')).toBe(true);
    expect(
      isCycleProposalActive(proposal, ['prop-2026-12-26'], null, '2026-12-27'),
    ).toBe(false);
    expect(
      isCycleProposalActive(
        proposal,
        [],
        {
          id: 'c1',
          phase: 'strength',
          startDateISO: '2026-12-27',
          plannedWeeks: 4,
          startedBy: 'ai_proposal',
          proposalId: 'prop-2026-12-26',
          reason: 'accepted',
        },
        '2026-12-27',
      ),
    ).toBe(false);
    expect(isCycleProposalActive(proposal, [], null, '2027-01-01')).toBe(false);
  });

  it('prevents double deload set halving and double weight reduction when ai/plan.json overlaps recovery activeCycle (H2)', () => {
    const base = buildTuesdayBaseSession();
    const recoveryCycle: ActiveMesocycle = {
      id: 'c_rec_h2',
      phase: 'resensitization_recovery',
      startDateISO: '2026-12-01',
      plannedWeeks: 2,
      startedBy: 'manual',
      reason: '관절 회복',
    };

    const afterRecovery = applyMesocycleToSession(
      base,
      recoveryCycle,
      '2026-12-02',
    ).session;

    // pendlay_row base 4 sets -> recovery 2 sets (isDeloadAdjusted: true)
    // bench_top base 90kg -> recovery 80kg (preMesocycleWeightKg: 90)
    const aiOverride: AiSessionOverride = {
      targetDateISO: '2026-12-02',
      deload: true,
      reason: 'AI 디로드 및 탑세트 -5kg 미세 조정',
      exerciseOverrides: [
        {
          exerciseId: 'bench_top',
          weightDeltaKg: -5,
          reason: '기준 중량 대비 5kg만 가볍게 진행해요',
        },
      ],
    };

    const finalResult = applyAiSessionOverride(afterRecovery, aiOverride);
    const top = finalResult.session.exercises.find(
      (e) => e.definition.id === 'bench_top',
    )!;
    const row = finalResult.session.exercises.find(
      (e) => e.definition.id === 'pendlay_row',
    )!;

    // weightDeltaKg (-5) applies to preMesocycleWeightKg (90 -> 85), NOT double-reduced (80 -> 75)
    expect(top.prescribedWeightKg).toBe(85);
    expect(top.sets).toBe(1);
    // pendlay_row was already halved (4 -> 2) by recovery, so session deload does NOT halve again (2 -> 1)
    expect(row.sets).toBe(2);
  });

  it('keeps accepted proposal inactive via cycleHistory (H3), guards pre-start completion window (M1), and clamps completedWeeks at 52 (M2)', () => {
    // H3: accepted proposal stored in cycleHistory stays inactive even when activeCycle is null or switched
    const proposal = AiCycleProposalSchema.parse({
      proposalId: 'prop-accepted-history-1',
      createdAt: '2026-12-20T09:00:00Z',
      recommendedPhase: 'strength',
      plannedWeeks: 4,
      title: '스트렝스 전환 제안',
      weeklyAdjustments: {
        repRange: '1~5회',
        rirTarget: 'RIR 1~3',
        volumeBand: '8~12세트',
        hiitPerWeek: '주 0~1회',
        dietAlignment: '유지 식단',
      },
      // L2: LLM null values for optional fields must parse cleanly
      cautionNote: null,
      expiresAt: null,
    });
    expect(proposal.cautionNote).toBeNull();
    expect(proposal.expiresAt).toBeNull();

    const historyEntry = MesocycleHistoryEntrySchema.parse({
      id: 'cycle_prev',
      phase: 'strength',
      startDateISO: '2026-12-20',
      endDateISO: '2026-12-26',
      plannedWeeks: 4,
      completedWeeks: 1,
      proposalId: 'prop-accepted-history-1',
    });

    expect(
      isCycleProposalActive(proposal, [], null, '2026-12-27', [historyEntry]),
    ).toBe(false);

    // M1: future startDateISO must NOT flag isCompletionWindow on a 1-week block
    const futureCycle: ActiveMesocycle = {
      id: 'cycle_future',
      phase: 'resensitization_recovery',
      startDateISO: '2027-01-05',
      plannedWeeks: 1,
      startedBy: 'manual',
      reason: '예정 디로드',
    };
    const beforeStart = getMesocycleProgress(futureCycle, '2027-01-01');
    expect(beforeStart.isCompletionWindow).toBe(false);
    expect(beforeStart.isCompleted).toBe(false);

    // M2: elapsed > 52 weeks clamps safely to 52 so Zod validation never fails
    const clampedWeeks = computeCompletedCycleWeeks('2024-01-01', '2026-12-26');
    expect(clampedWeeks).toBe(52);
    expect(
      MesocycleHistoryEntrySchema.safeParse({
        id: 'cycle_long',
        phase: 'hypertrophy',
        startDateISO: '2024-01-01',
        endDateISO: '2026-12-26',
        plannedWeeks: 5,
        completedWeeks: clampedWeeks,
      }).success,
    ).toBe(true);
  });

  it('suppresses auto-progression jump on cut_retention top set and keeps weight, backoff, and badge consistent (M4)', () => {
    // Seed a completed Tuesday session where bench_top hit 90kg x 5 reps @ RIR 2 (triggers +5kg jump -> 95kg)
    const priorLog: WeightSessionLog = {
      id: 'log_tue_prior',
      dateISO: '2026-12-15',
      dayKey: 'tue',
      cycleWeek: 2,
      title: '상체 A',
      exercises: [
        {
          exerciseId: 'bench_top',
          exerciseName: '벤치프레스 (탑세트)',
          role: 'top',
          liftKey: 'bench',
          usedAlternative: false,
          sets: [
            {
              setNumber: 1,
              weightKg: 90,
              actualReps: 5,
              rir: 2,
              completed: true,
            },
          ],
        },
      ],
    };

    const baseWithJump = prescribeSession({
      dayKey: 'tue',
      cycleWeek: 2,
      weightLogs: [priorLog],
      baseOneRm: DEFAULT_USER_PROFILE.baseOneRm,
    });
    const baseTop = baseWithJump.exercises.find(
      (e) => e.definition.id === 'bench_top',
    )!;
    expect(baseTop.prescribedWeightKg).toBe(95);
    expect(baseTop.progressionTone).toBe('increase');

    const cutResult = applyMesocycleToSession(
      baseWithJump,
      {
        id: 'c_cut_m4',
        phase: 'cut_retention',
        startDateISO: '2026-12-20',
        plannedWeeks: 4,
        startedBy: 'manual',
        reason: '감량 근보존',
      },
      '2026-12-22',
    ).session;

    const cutTop = cutResult.exercises.find(
      (e) => e.definition.id === 'bench_top',
    )!;
    const cutBackoff = cutResult.exercises.find(
      (e) => e.definition.id === 'bench_backoff',
    )!;

    // Weight held at previous 90kg (no +5kg jump), badge & tone consistent, backoff synced to 88% of 90kg (80kg)
    expect(cutTop.prescribedWeightKg).toBe(90);
    expect(cutTop.progressionTone).toBe('hold');
    expect(cutTop.progressionBadge).toBe('감량 중량 유지');
    expect(cutBackoff.prescribedWeightKg).toBe(80);
  });
});

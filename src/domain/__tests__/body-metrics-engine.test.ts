import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRAINING_GOAL_PROFILE,
  calculateBodyMetricsSummary,
  classifyRelativeStrengthTier,
  classifyWhtr,
  getJointPainSafetyLevel,
  type DailyBodyCheckInLog,
} from '../body-metrics';
import { DEFAULT_USER_PROFILE } from '../routine-model-a';
import type { UserProfile, WeightSessionLog } from '../types';

function makeCheckIn(
  dateISO: string,
  partial: Partial<DailyBodyCheckInLog> = {},
): DailyBodyCheckInLog {
  return {
    dateISO,
    updatedAt: `${dateISO}T08:00:00.000Z`,
    jointPain: [],
    ...partial,
  };
}

describe('body-metrics deterministic engine', () => {
  it('computes exact lean mass, FFMI (20.54), and normalized FFMI (21.52) for 164cm / 65kg / 15%', () => {
    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: {
        heightCm: 164,
        weightKg: 65,
        bodyFatPct: 15,
        baseOneRm: { bench: 100, squat: 140, deadlift: 160, ohp: 65 },
      },
      bodyCheckInLogs: {},
      weightLogs: [],
    });

    expect(summary.bodyComposition.leanMassKg).toBe(55.25);
    expect(summary.bodyComposition.ffmi).toBe(20.54);
    expect(summary.bodyComposition.normalizedFfmi).toBe(21.52);
    expect(summary.weightTrend.hasTrendData).toBe(false);
    expect(summary.weightTrend.latestWeightKg).toBe(65);
    expect(summary.weightTrend.sevenDayAvgKg).toBe(65);
    expect(summary.weightTrend.latestWeightDateISO).toBeNull();
  });

  it('guards against zero division and empty/invalid inputs without producing NaN or Infinity', () => {
    const zeroProfile: UserProfile = {
      heightCm: 0,
      weightKg: 0,
      bodyFatPct: 0,
      baseOneRm: { bench: 0, squat: 0, deadlift: 0, ohp: 0 },
    };

    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: zeroProfile,
      bodyCheckInLogs: {
        '2026-12-26': makeCheckIn('2026-12-26', {
          functionalCheck: {
            sidePlankLeftSec: 0,
            sidePlankRightSec: 0,
          },
        }),
      },
      weightLogs: [],
    });

    expect(summary.bodyComposition.ffmi).toBeNull();
    expect(summary.bodyComposition.normalizedFfmi).toBeNull();
    expect(summary.bodyComposition.leanMassKg).toBe(0);
    expect(summary.whtr.ratio).toBeNull();
    expect(summary.whtr.status).toBeNull();
    expect(summary.liftRatios).toEqual({
      benchToSquatPct: null,
      deadliftToSquatPct: null,
      ohpToBenchPct: null,
    });
    expect(summary.relativeStrength.squat.ratio).toBe(0);
    expect(summary.relativeStrength.squat.tier).toBe('beginner');
    expect(summary.pushPullBalance.pullToPushRatio).toBeNull();
    expect(summary.pushPullBalance.status).toBe('no_data');
    expect(summary.functionalCheck.sidePlankAsymmetryPct).toBe(0);
    expect(Number.isNaN(summary.weightTrend.sevenDayAvgKg)).toBe(false);
    expect(Number.isFinite(summary.weightTrend.sevenDayAvgKg)).toBe(true);
  });

  it('handles single weight check-in safely with hasTrendData = false and calculates 7-day moving average + weekly change % with multi-week logs', () => {
    const singleSummary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        '2026-12-26': makeCheckIn('2026-12-26', {
          bodyCheckIn: { weightKg: 66.2, measuredFasted: true },
        }),
      },
      weightLogs: [],
    });

    expect(singleSummary.weightTrend.latestWeightKg).toBe(66.2);
    expect(singleSummary.weightTrend.sevenDayAvgKg).toBe(66.2);
    expect(singleSummary.weightTrend.hasTrendData).toBe(false);
    expect(singleSummary.weightTrend.weeklyChangePct).toBeNull();
    expect(singleSummary.weightTrend.daysSinceLastCheckIn).toBe(0);

    const twoWeekSummary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        // Previous 7d window (7..13 days ago): avg = 64.0kg
        '2026-12-15': makeCheckIn('2026-12-15', {
          bodyCheckIn: { weightKg: 63.8 },
        }),
        '2026-12-18': makeCheckIn('2026-12-18', {
          bodyCheckIn: { weightKg: 64.2 },
        }),
        // Recent 7d window (0..6 days ago): avg = 64.64kg -> +0.64kg (+1.0%)
        '2026-12-22': makeCheckIn('2026-12-22', {
          bodyCheckIn: { weightKg: 64.5 },
        }),
        '2026-12-26': makeCheckIn('2026-12-26', {
          bodyCheckIn: { weightKg: 64.78 },
        }),
      },
      weightLogs: [],
    });

    expect(twoWeekSummary.weightTrend.hasTrendData).toBe(true);
    expect(twoWeekSummary.weightTrend.trendMethod).toBe('two_week_avg');
    expect(twoWeekSummary.weightTrend.sevenDayAvgKg).toBe(64.64);
    expect(twoWeekSummary.weightTrend.weeklyChangeKg).toBe(0.64);
    expect(twoWeekSummary.weightTrend.weeklyChangePct).toBe(1);
  });

  it('prevents 1-day/2-day 7x weight extrapolation, activates fallback_estimate at >=3 days within 28d, and disables stale >28d trends (M1)', () => {
    // 1-day gap -> disabled
    const oneDayGap = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        '2026-12-25': makeCheckIn('2026-12-25', { bodyCheckIn: { weightKg: 65.0 } }),
        '2026-12-26': makeCheckIn('2026-12-26', { bodyCheckIn: { weightKg: 66.0 } }),
      },
      weightLogs: [],
    });
    expect(oneDayGap.weightTrend.hasTrendData).toBe(false);
    expect(oneDayGap.weightTrend.trendMethod).toBe('none');
    expect(oneDayGap.weightTrend.weeklyChangeKg).toBeNull();

    // 3-day gap within 28 days -> fallback_estimate
    const threeDayGap = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        '2026-12-23': makeCheckIn('2026-12-23', { bodyCheckIn: { weightKg: 65.0 } }),
        '2026-12-26': makeCheckIn('2026-12-26', { bodyCheckIn: { weightKg: 65.3 } }),
      },
      weightLogs: [],
    });
    expect(threeDayGap.weightTrend.hasTrendData).toBe(true);
    expect(threeDayGap.weightTrend.trendMethod).toBe('fallback_estimate');
    expect(threeDayGap.weightTrend.weeklyChangeKg).toBe(0.7);

    // Latest weight log older than 28 days -> disabled
    const staleLogs = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        '2026-11-10': makeCheckIn('2026-11-10', { bodyCheckIn: { weightKg: 64.0 } }),
        '2026-11-20': makeCheckIn('2026-11-20', { bodyCheckIn: { weightKg: 65.0 } }),
      },
      weightLogs: [],
    });
    expect(staleLogs.weightTrend.hasTrendData).toBe(false);
    expect(staleLogs.weightTrend.trendMethod).toBe('none');
  });

  it('classifies WHtR boundaries accurately at 0.499, 0.50, 0.519, and 0.52', () => {
    expect(classifyWhtr(0.499)).toBe('optimal');
    expect(classifyWhtr(0.5)).toBe('caution');
    expect(classifyWhtr(0.519)).toBe('caution');
    expect(classifyWhtr(0.52)).toBe('cut_signal');

    const heightCm = 200;
    const cases: Array<{ waistCm: number; expected: 'optimal' | 'caution' | 'cut_signal' }> = [
      { waistCm: 99.8, expected: 'optimal' }, // 0.499
      { waistCm: 100.0, expected: 'caution' }, // 0.500
      { waistCm: 103.8, expected: 'caution' }, // 0.519
      { waistCm: 104.0, expected: 'cut_signal' }, // 0.520
    ];

    for (const item of cases) {
      const summary = calculateBodyMetricsSummary({
        referenceDateISO: '2026-12-26',
        userProfile: { ...DEFAULT_USER_PROFILE, heightCm },
        bodyCheckInLogs: {
          '2026-12-26': makeCheckIn('2026-12-26', {
            bodyCheckIn: { waistCm: item.waistCm },
          }),
        },
        weightLogs: [],
      });
      expect(summary.whtr.status).toBe(item.expected);
    }

    // M6: 81.94 / 164 = 0.49963... rounds to displayed 0.500 -> must classify consistently as caution
    const roundedBoundary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: { ...DEFAULT_USER_PROFILE, heightCm: 164 },
      bodyCheckInLogs: {
        '2026-12-26': makeCheckIn('2026-12-26', {
          bodyCheckIn: { waistCm: 81.94 },
        }),
      },
      weightLogs: [],
    });
    expect(roundedBoundary.whtr.ratio).toBe(0.5);
    expect(roundedBoundary.whtr.status).toBe('caution');
  });

  it('filters out future weightLogs beyond referenceDateISO before computing relative strength (M5)', () => {
    const futureLog: WeightSessionLog = {
      id: 'future_pr',
      dateISO: '2026-12-30',
      dayKey: 'wed',
      cycleWeek: 4,
      title: '하체 A',
      exercises: [
        {
          exerciseId: 'squat_top',
          exerciseName: '백 스쿼트 (탑세트)',
          role: 'top',
          liftKey: 'squat',
          usedAlternative: false,
          sets: [
            { setNumber: 1, weightKg: 180, actualReps: 3, rir: 0, completed: true, e1rmKg: 198 },
          ],
        },
      ],
    };

    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {},
      weightLogs: [futureLog],
    });

    // Must still use baseOneRm squat (140kg), not future 198kg
    expect(summary.relativeStrength.squat.oneRmKg).toBe(140);
  });

  it('computes relative strength tiers for male and female benchmarks and lift ratios', () => {
    expect(classifyRelativeStrengthTier('squat', 2.25, 'male')).toBe('advanced');
    expect(classifyRelativeStrengthTier('squat', 2.0, 'female')).toBe('elite');
    expect(classifyRelativeStrengthTier('bench', 1.0, 'male')).toBe('intermediate');
    expect(classifyRelativeStrengthTier('bench', 1.0, 'female')).toBe('advanced');

    const maleSummary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: {
        heightCm: 164,
        weightKg: 65,
        bodyFatPct: 15,
        baseOneRm: { bench: 100, squat: 146.25, deadlift: 162.5, ohp: 65 },
      },
      trainingGoal: { ...DEFAULT_TRAINING_GOAL_PROFILE, sexForBenchmarks: 'male' },
      bodyCheckInLogs: {},
      weightLogs: [],
    });

    expect(maleSummary.relativeStrength.squat.ratio).toBe(2.25);
    expect(maleSummary.relativeStrength.squat.tier).toBe('advanced');
    expect(maleSummary.relativeStrength.squat.tierLabel).toBe('상급');
    expect(maleSummary.relativeStrength.ohp.ratio).toBe(1);
    expect(maleSummary.relativeStrength.ohp.tier).toBe('advanced');
    expect(maleSummary.liftRatios.ohpToBenchPct).toBe(65);
    expect(maleSummary.liftRatios.benchToSquatPct).toBe(68.4);
    expect(maleSummary.liftRatios.deadliftToSquatPct).toBe(111.1);

    const femaleSummary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: {
        heightCm: 164,
        weightKg: 65,
        bodyFatPct: 22,
        baseOneRm: { bench: 65, squat: 97.5, deadlift: 113.75, ohp: 48.75 },
      },
      trainingGoal: { ...DEFAULT_TRAINING_GOAL_PROFILE, sexForBenchmarks: 'female' },
      bodyCheckInLogs: {},
      weightLogs: [],
    });

    expect(femaleSummary.relativeStrength.bench.tier).toBe('advanced');
    expect(femaleSummary.relativeStrength.squat.tier).toBe('advanced');
    expect(femaleSummary.relativeStrength.deadlift.tier).toBe('advanced');
    expect(femaleSummary.relativeStrength.ohp.tier).toBe('advanced');
  });

  it('aggregates 14-day joint pain with NRS safety tiers (0, 2, 3, 5, 6, 10) and excludes entries older than 14 days', () => {
    expect(getJointPainSafetyLevel(0)).toBe('mild');
    expect(getJointPainSafetyLevel(2)).toBe('mild');
    expect(getJointPainSafetyLevel(3)).toBe('modify');
    expect(getJointPainSafetyLevel(5)).toBe('modify');
    expect(getJointPainSafetyLevel(6)).toBe('stop');
    expect(getJointPainSafetyLevel(10)).toBe('stop');

    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        // 14 days ago (2026-12-12) -> outside 0..13 range, must be excluded
        '2026-12-12': makeCheckIn('2026-12-12', {
          jointPain: [{ area: 'ankle', score: 9 }],
        }),
        // 13 days ago (2026-12-13) -> inside 14-day range
        '2026-12-13': makeCheckIn('2026-12-13', {
          jointPain: [
            { area: 'knee', score: 3 },
            { area: 'wrist', score: 0 },
          ],
        }),
        // Today (2026-12-26)
        '2026-12-26': makeCheckIn('2026-12-26', {
          jointPain: [
            { area: 'knee', score: 5 },
            { area: 'lower_back', score: 6 },
            { area: 'shoulder', score: 2 },
          ],
        }),
        // Future date -> excluded
        '2026-12-28': makeCheckIn('2026-12-28', {
          jointPain: [{ area: 'hip', score: 10 }],
        }),
      },
      weightLogs: [],
    });

    expect(summary.jointPain14d.hasRecords).toBe(true);
    expect(summary.jointPain14d.maxScore).toBe(6);
    expect(summary.jointPain14d.overallSafetyLevel).toBe('stop');
    expect(summary.jointPain14d.areas.map((a) => a.area)).toEqual([
      'lower_back',
      'knee',
      'shoulder',
      'wrist',
    ]);

    const knee = summary.jointPain14d.areas.find((a) => a.area === 'knee');
    expect(knee).toMatchObject({
      maxScore: 5,
      loggedDays: 2,
      safetyLevel: 'modify',
      safetyLabel: '강도 조절',
    });

    const back = summary.jointPain14d.areas.find((a) => a.area === 'lower_back');
    expect(back).toMatchObject({
      maxScore: 6,
      loggedDays: 1,
      safetyLevel: 'stop',
      safetyLabel: '부하 중단 권고',
    });
  });

  it('computes 7-day pull-to-push completed set balance, RHR +5 bpm elevation flag, and side plank asymmetry %', () => {
    const weightLogs: WeightSessionLog[] = [
      // 7 days ago (2026-12-19) -> outside 0..6 window, ignored
      {
        id: 'old_session',
        dateISO: '2026-12-19',
        dayKey: 'sat',
        cycleWeek: 3,
        title: '상체 B',
        exercises: [
          {
            exerciseId: 'bench_top',
            exerciseName: '벤치프레스 (탑세트)',
            role: 'top',
            liftKey: 'bench',
            usedAlternative: false,
            sets: [
              { setNumber: 1, weightKg: 90, actualReps: 5, rir: 2, completed: true },
            ],
          },
        ],
      },
      // Inside 7-day window (2026-12-24): 6 push sets (4 bench + 2 ohp), 9 pull sets (4 pendlay + 5 pullup) => ratio 1.5
      {
        id: 'recent_session',
        dateISO: '2026-12-24',
        dayKey: 'thu',
        cycleWeek: 4,
        title: '상체 A',
        exercises: [
          {
            exerciseId: 'bench_backoff',
            exerciseName: '벤치프레스 (백오프)',
            role: 'backoff',
            liftKey: 'bench',
            usedAlternative: false,
            sets: [1, 2, 3, 4].map((setNumber) => ({
              setNumber,
              weightKg: 80,
              actualReps: 6,
              rir: 2,
              completed: true,
            })),
          },
          {
            exerciseId: 'ohp_backoff',
            exerciseName: '오버헤드 프레스 (백오프)',
            role: 'backoff',
            liftKey: 'ohp',
            usedAlternative: false,
            sets: [1, 2].map((setNumber) => ({
              setNumber,
              weightKg: 45,
              actualReps: 6,
              rir: 2,
              completed: true,
            })),
          },
          {
            exerciseId: 'pendlay_row',
            exerciseName: '펜들레이 로우',
            role: 'accessory',
            usedAlternative: false,
            sets: [1, 2, 3, 4].map((setNumber) => ({
              setNumber,
              weightKg: 70,
              actualReps: 6,
              rir: 2,
              completed: true,
            })),
          },
          {
            exerciseId: 'weighted_pullup',
            exerciseName: '중량 풀업',
            role: 'accessory',
            usedAlternative: false,
            sets: [1, 2, 3, 4, 5].map((setNumber) => ({
              setNumber,
              weightKg: 10,
              actualReps: 6,
              rir: 2,
              completed: true,
            })),
          },
        ],
      },
    ];

    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {
        '2026-12-20': makeCheckIn('2026-12-20', {
          bodyCheckIn: { restingHrBpm: 54 },
        }),
        '2026-12-22': makeCheckIn('2026-12-22', {
          bodyCheckIn: { restingHrBpm: 56 },
        }),
        '2026-12-26': makeCheckIn('2026-12-26', {
          bodyCheckIn: { restingHrBpm: 60 }, // baseline 55 -> +5 bpm -> elevated
          functionalCheck: {
            sidePlankLeftSec: 80,
            sidePlankRightSec: 60, // (80-60)/80 = 25%
            conditioningScore: 42,
            conditioningLabel: '버피 3분',
            deepSquatPass: true,
            straightLegRaisePass: false,
          },
        }),
      },
      weightLogs,
    });

    expect(summary.pushPullBalance.pullSets).toBe(9);
    expect(summary.pushPullBalance.pushSets).toBe(6);
    expect(summary.pushPullBalance.pullToPushRatio).toBe(1.5);
    expect(summary.pushPullBalance.status).toBe('optimal');

    expect(summary.restingHr.latestBpm).toBe(60);
    expect(summary.restingHr.baseline14dBpm).toBe(55);
    expect(summary.restingHr.deltaFromBaselineBpm).toBe(5);
    expect(summary.restingHr.isElevated).toBe(true);

    expect(summary.functionalCheck.sidePlankLeftSec).toBe(80);
    expect(summary.functionalCheck.sidePlankRightSec).toBe(60);
    expect(summary.functionalCheck.sidePlankAsymmetryPct).toBe(25);
    expect(summary.functionalCheck.sidePlankAsymmetryFlag).toBe(true);
    expect(summary.functionalCheck.deepSquatPass).toBe(true);
    expect(summary.functionalCheck.straightLegRaisePass).toBe(false);
    expect(summary.functionalCheck.conditioningScore).toBe(42);
    expect(summary.functionalCheck.conditioningLabel).toBe('버피 3분');
  });

  it('excludes primer sets (speed_bench) and leg press exercises from upper-body push set counts (L2)', () => {
    const weightLogs: WeightSessionLog[] = [
      {
        id: 'primer_and_leg_press',
        dateISO: '2026-12-25',
        dayKey: 'fri',
        cycleWeek: 4,
        title: '혼합 세션',
        exercises: [
          {
            exerciseId: 'speed_bench',
            exerciseName: '스피드 벤치프레스',
            role: 'primer',
            liftKey: 'bench',
            usedAlternative: false,
            sets: [1, 2, 3, 4].map((setNumber) => ({
              setNumber,
              weightKg: 57.5,
              actualReps: 3,
              rir: null,
              completed: true,
            })),
          },
          {
            exerciseId: 'custom_leg_press',
            exerciseName: '원레그 레그프레스',
            role: 'accessory',
            usedAlternative: false,
            sets: [1, 2, 3].map((setNumber) => ({
              setNumber,
              weightKg: 70,
              actualReps: 8,
              rir: 2,
              completed: true,
            })),
          },
          {
            exerciseId: 'pendlay_row',
            exerciseName: '펜들레이 로우',
            role: 'accessory',
            usedAlternative: false,
            sets: [1, 2, 3].map((setNumber) => ({
              setNumber,
              weightKg: 70,
              actualReps: 6,
              rir: 2,
              completed: true,
            })),
          },
        ],
      },
    ];

    const summary = calculateBodyMetricsSummary({
      referenceDateISO: '2026-12-26',
      userProfile: DEFAULT_USER_PROFILE,
      bodyCheckInLogs: {},
      weightLogs,
    });

    expect(summary.pushPullBalance.pushSets).toBe(0);
    expect(summary.pushPullBalance.pullSets).toBe(3);
    expect(summary.pushPullBalance.status).toBe('pull_only');
  });
});

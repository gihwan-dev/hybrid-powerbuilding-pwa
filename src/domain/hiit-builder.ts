import { DEFAULT_PT_PARTS, resolveDayPlan, type WeekLayoutState } from './day-plan';
import { addIsoDays } from './fatigue-engine';
import { findTemplateById, getTemplate } from './program';
import type {
  F45SessionLog,
  HiitEquipment,
  HiitFormat,
  LowerBodyImpact,
  PtBodyPart,
  PtSessionLog,
  SessionTemplate,
  TrainingProgram,
  WeightSessionLog,
} from './types';

/** Body regions a HIIT move can load, matched against the lifts around it. */
export type HiitRegion = 'legs' | 'push' | 'overhead' | 'pull';

export type HiitPattern = 'legs' | 'push' | 'pull' | 'full' | 'core';

export interface HiitMove {
  id: string;
  name: string;
  equipment: HiitEquipment;
  pattern: HiitPattern;
  /** 1 = light, 2 = heavy. Missing regions are not loaded. */
  stress: Partial<Record<HiitRegion, 1 | 2>>;
  /** Target for one EMOM minute or one AMRAP round. */
  reps: string;
  /** Heavy technical lifts that should not be rushed in 20 second sprints. */
  notForSprints?: boolean;
}

export const HIIT_EQUIPMENT_LABELS: Record<HiitEquipment, string> = {
  dumbbell: '덤벨',
  barbell: '바벨',
  bodyweight: '맨몸',
};

export const HIIT_EQUIPMENT_ORDER: readonly HiitEquipment[] = [
  'dumbbell',
  'barbell',
  'bodyweight',
];

export const HIIT_FORMAT_LABELS: Record<HiitFormat, string> = {
  emom: 'EMOM',
  amrap: 'AMRAP',
  tabata: '타바타',
  interval: '인터벌',
};

export const HIIT_FORMAT_ORDER: readonly HiitFormat[] = [
  'emom',
  'amrap',
  'tabata',
  'interval',
];

export const HIIT_FORMAT_HELP: Record<HiitFormat, string> = {
  emom: '매 분 시작에 정해진 횟수를 하고 남은 시간은 쉬어요',
  amrap: '정해진 시간 동안 순서대로 최대한 많은 라운드를 돌아요',
  tabata: '20초 운동, 10초 휴식을 8번 반복하고 1분 쉬어요',
  interval: '40초 운동, 20초 휴식으로 종목을 돌고 라운드 사이 1분 쉬어요',
};

export const HIIT_MINUTE_OPTIONS = [20, 30, 40] as const;
export type HiitMinutes = (typeof HIIT_MINUTE_OPTIONS)[number];

export const HIIT_MOVES: readonly HiitMove[] = [
  // Bodyweight
  { id: 'burpee', name: '버피', equipment: 'bodyweight', pattern: 'full', stress: { legs: 1, push: 1 }, reps: '8회' },
  { id: 'air_squat', name: '에어 스쿼트', equipment: 'bodyweight', pattern: 'legs', stress: { legs: 1 }, reps: '20회' },
  { id: 'jump_squat', name: '점프 스쿼트', equipment: 'bodyweight', pattern: 'legs', stress: { legs: 2 }, reps: '12회' },
  { id: 'bw_reverse_lunge', name: '리버스 런지', equipment: 'bodyweight', pattern: 'legs', stress: { legs: 1 }, reps: '양쪽 합쳐 16회' },
  { id: 'jumping_lunge', name: '점핑 런지', equipment: 'bodyweight', pattern: 'legs', stress: { legs: 2 }, reps: '양쪽 합쳐 16회' },
  { id: 'skater_jump', name: '스케이터 점프', equipment: 'bodyweight', pattern: 'legs', stress: { legs: 2 }, reps: '양쪽 합쳐 20회' },
  { id: 'push_up', name: '푸시업', equipment: 'bodyweight', pattern: 'push', stress: { push: 1 }, reps: '12회' },
  { id: 'pike_push_up', name: '파이크 푸시업', equipment: 'bodyweight', pattern: 'push', stress: { overhead: 1 }, reps: '10회' },
  { id: 'superman', name: '슈퍼맨', equipment: 'bodyweight', pattern: 'pull', stress: { pull: 1 }, reps: '15회' },
  { id: 'bear_crawl', name: '베어 크롤', equipment: 'bodyweight', pattern: 'full', stress: { legs: 1, overhead: 1 }, reps: '앞뒤 10걸음' },
  { id: 'high_knees', name: '하이 니', equipment: 'bodyweight', pattern: 'full', stress: { legs: 1 }, reps: '양쪽 합쳐 40회' },
  { id: 'mountain_climber', name: '마운틴 클라이머', equipment: 'bodyweight', pattern: 'core', stress: {}, reps: '양쪽 합쳐 30회' },
  { id: 'plank_shoulder_tap', name: '플랭크 숄더 탭', equipment: 'bodyweight', pattern: 'core', stress: {}, reps: '양쪽 합쳐 20회' },
  { id: 'v_up', name: '브이업', equipment: 'bodyweight', pattern: 'core', stress: {}, reps: '12회' },
  { id: 'hollow_rock', name: '할로우 락', equipment: 'bodyweight', pattern: 'core', stress: {}, reps: '15회' },
  // Dumbbell
  { id: 'db_snatch', name: '덤벨 스내치', equipment: 'dumbbell', pattern: 'full', stress: { legs: 1, overhead: 1, pull: 1 }, reps: '한 팔씩 번갈아 12회' },
  { id: 'db_thruster', name: '덤벨 쓰러스터', equipment: 'dumbbell', pattern: 'full', stress: { legs: 2, overhead: 2 }, reps: '10회' },
  { id: 'devil_press', name: '데빌 프레스', equipment: 'dumbbell', pattern: 'full', stress: { legs: 1, push: 1, overhead: 1, pull: 1 }, reps: '6회' },
  { id: 'man_maker', name: '맨메이커', equipment: 'dumbbell', pattern: 'full', stress: { legs: 1, push: 1, overhead: 1, pull: 1 }, reps: '5회' },
  { id: 'db_swing', name: '덤벨 스윙', equipment: 'dumbbell', pattern: 'legs', stress: { legs: 1, pull: 1 }, reps: '15회' },
  { id: 'goblet_squat', name: '고블릿 스쿼트', equipment: 'dumbbell', pattern: 'legs', stress: { legs: 2 }, reps: '12회' },
  { id: 'db_reverse_lunge', name: '덤벨 리버스 런지', equipment: 'dumbbell', pattern: 'legs', stress: { legs: 2 }, reps: '양쪽 합쳐 12회' },
  { id: 'db_rdl', name: '덤벨 루마니안 데드리프트', equipment: 'dumbbell', pattern: 'legs', stress: { legs: 2, pull: 1 }, reps: '12회' },
  { id: 'db_push_press', name: '덤벨 푸시 프레스', equipment: 'dumbbell', pattern: 'push', stress: { legs: 1, overhead: 2 }, reps: '10회' },
  { id: 'db_floor_press', name: '덤벨 플로어 프레스', equipment: 'dumbbell', pattern: 'push', stress: { push: 2 }, reps: '12회' },
  { id: 'renegade_row', name: '레니게이드 로우', equipment: 'dumbbell', pattern: 'pull', stress: { pull: 2, push: 1 }, reps: '양쪽 합쳐 10회' },
  { id: 'db_bent_row', name: '덤벨 벤트오버 로우', equipment: 'dumbbell', pattern: 'pull', stress: { pull: 2 }, reps: '12회' },
  { id: 'db_high_pull', name: '덤벨 하이 풀', equipment: 'dumbbell', pattern: 'pull', stress: { pull: 1, legs: 1 }, reps: '12회' },
  { id: 'db_russian_twist', name: '덤벨 러시안 트위스트', equipment: 'dumbbell', pattern: 'core', stress: {}, reps: '양쪽 합쳐 20회' },
  // Barbell
  { id: 'bb_thruster', name: '바벨 쓰러스터', equipment: 'barbell', pattern: 'full', stress: { legs: 2, overhead: 2 }, reps: '8회' },
  { id: 'bb_hang_power_clean', name: '행 파워 클린', equipment: 'barbell', pattern: 'full', stress: { legs: 1, pull: 2 }, reps: '8회', notForSprints: true },
  { id: 'bb_power_clean', name: '파워 클린', equipment: 'barbell', pattern: 'full', stress: { legs: 2, pull: 2 }, reps: '6회', notForSprints: true },
  { id: 'bb_front_squat', name: '바벨 프론트 스쿼트', equipment: 'barbell', pattern: 'legs', stress: { legs: 2 }, reps: '8회', notForSprints: true },
  { id: 'bb_deadlift', name: '바벨 데드리프트', equipment: 'barbell', pattern: 'legs', stress: { legs: 2, pull: 1 }, reps: '8회', notForSprints: true },
  { id: 'bb_push_press', name: '바벨 푸시 프레스', equipment: 'barbell', pattern: 'push', stress: { legs: 1, overhead: 2 }, reps: '8회' },
  { id: 'bb_floor_press', name: '바벨 플로어 프레스', equipment: 'barbell', pattern: 'push', stress: { push: 2 }, reps: '10회' },
  { id: 'bb_bent_row', name: '바벨 벤트오버 로우', equipment: 'barbell', pattern: 'pull', stress: { pull: 2 }, reps: '10회' },
  { id: 'bb_upright_row', name: '바벨 업라이트 로우', equipment: 'barbell', pattern: 'pull', stress: { pull: 1, overhead: 1 }, reps: '12회' },
  { id: 'bb_rollout', name: '바벨 롤아웃', equipment: 'barbell', pattern: 'core', stress: {}, reps: '10회' },
];

const REGION_LABELS: Record<HiitRegion, string> = {
  legs: '하체',
  push: '미는 동작',
  overhead: '머리 위로 드는 동작',
  pull: '당기는 동작',
};

const PT_PART_REGIONS: Partial<Record<PtBodyPart, HiitRegion>> = {
  legs: 'legs',
  chest: 'push',
  shoulders: 'overhead',
  back: 'pull',
};

/** Regions a lift template loads hard, read from its exercises. */
export function templateRegions(template: SessionTemplate): HiitRegion[] {
  const regions = new Set<HiitRegion>();
  if (template.legs) regions.add('legs');
  for (const ex of template.exercises) {
    if (ex.id.startsWith('ohp')) regions.add('overhead');
    for (const muscle of ex.primaryMuscles) {
      if (muscle === 'chest') regions.add('push');
      if (muscle === 'back') regions.add('pull');
      if (muscle === 'quads' || muscle === 'posterior_chain') regions.add('legs');
    }
  }
  return [...regions];
}

function ptRegions(parts: readonly PtBodyPart[]): HiitRegion[] {
  const regions = new Set<HiitRegion>();
  for (const part of parts) {
    const region = PT_PART_REGIONS[part];
    if (region) regions.add(region);
  }
  return [...regions];
}

export interface HiitProtection {
  region: HiitRegion;
  /** Plain reason, like "내일 하체 A라". */
  because: string;
}

export interface HiitContextInput extends WeekLayoutState {
  program: TrainingProgram;
  dateISO: string;
  liftChoices: Record<string, string>;
  weightLogs: WeightSessionLog[];
  f45Logs: F45SessionLog[];
  ptLogs: PtSessionLog[];
}

/**
 * Which regions to go easy on, from what was logged yesterday and what is
 * planned tomorrow. Yesterday counts only if it was logged.
 */
export function findHiitProtections(input: HiitContextInput): HiitProtection[] {
  const yesterdayISO = addIsoDays(input.dateISO, -1);
  const tomorrowISO = addIsoDays(input.dateISO, 1);
  const found = new Map<HiitRegion, string>();
  const add = (regions: HiitRegion[], because: string) => {
    for (const region of regions) {
      if (!found.has(region)) found.set(region, because);
    }
  };

  for (const log of input.weightLogs) {
    if (log.dateISO !== yesterdayISO) continue;
    const template =
      getTemplate(input.program, log.templateId) ??
      findTemplateById(log.templateId);
    if (template) add(templateRegions(template), `어제 ${template.title} 루틴을 해서`);
  }
  const yesterdayPt = input.ptLogs.find((log) => log.dateISO === yesterdayISO);
  if (yesterdayPt) add(ptRegions(yesterdayPt.parts), '어제 PT를 받아서');

  const tomorrow = resolveDayPlan({
    program: input.program,
    dateISO: tomorrowISO,
    customDefaultWeeks: input.customDefaultWeeks,
    weekLayoutOverrides: input.weekLayoutOverrides,
    liftChoices: input.liftChoices,
    weightLogs: input.weightLogs,
    f45Logs: input.f45Logs,
  });
  if (tomorrow.slot === 'lift' && tomorrow.template) {
    add(templateRegions(tomorrow.template), `내일 ${tomorrow.template.title} 루틴이라서`);
  } else if (tomorrow.slot === 'pt') {
    add(ptRegions(DEFAULT_PT_PARTS), '내일 PT라서');
  }

  return [...found.entries()].map(([region, because]) => ({ region, because }));
}

export interface HiitBuildInput {
  format: HiitFormat;
  minutes: HiitMinutes;
  equipment: readonly HiitEquipment[];
  protections?: readonly HiitProtection[];
  /** Moves from the last HIIT, avoided when there is anything else. */
  recentMoveNames?: readonly string[];
  /** Moves to skip without saying why, like the plan just reshuffled. */
  avoidMoveNames?: readonly string[];
  /** Changes the pick; the same seed always gives the same plan. */
  seed: string;
}

export interface HiitPlanMove {
  moveId: string;
  name: string;
  equipment: HiitEquipment;
  /** What to do in one slot: reps for EMOM and AMRAP, seconds otherwise. */
  target: string;
}

export interface HiitPlanBlock {
  title: string;
  detail: string;
  moves: HiitPlanMove[];
}

export interface HiitPlan {
  format: HiitFormat;
  /** The time asked for; totalMinutes is what the plan really takes. */
  minutes: HiitMinutes;
  equipment: HiitEquipment[];
  title: string;
  totalMinutes: number;
  blocks: HiitPlanBlock[];
  /** Short plain reasons for the pick. */
  reasons: string[];
  lowerBodyImpact: LowerBodyImpact;
  moveNames: string[];
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRandom(seed: string): () => number {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The order slots are filled in, so every plan mixes the body. */
const PATTERN_CYCLE: readonly HiitPattern[] = ['full', 'legs', 'push', 'pull', 'core'];

function countMoves(format: HiitFormat, minutes: HiitMinutes): number {
  switch (format) {
    case 'emom':
      return minutes === 20 ? 4 : 5;
    case 'amrap':
      return (minutes / 10) * 3;
    case 'tabata':
      return minutes / 5;
    case 'interval':
    default:
      return 6;
  }
}

/**
 * Pick moves. Heavy loading of a protected region is left out; when that
 * leaves a slot empty, lighter work from any pattern fills it.
 */
function pickMoves(
  count: number,
  input: HiitBuildInput,
  random: () => number,
): { moves: HiitMove[]; avoidedRecent: boolean } {
  const protectedRegions = new Set((input.protections ?? []).map((p) => p.region));
  const recent = new Set(input.recentMoveNames ?? []);
  const avoid = new Set(input.avoidMoveNames ?? []);
  const sprint = input.format === 'tabata' || input.format === 'interval';
  const pool = HIIT_MOVES.filter(
    (move) =>
      input.equipment.includes(move.equipment) && !(sprint && move.notForSprints),
  );
  const allowed = (move: HiitMove) =>
    Object.entries(move.stress).every(
      ([region, level]) =>
        level !== 2 || !protectedRegions.has(region as HiitRegion),
    );
  // A protected region also keeps its own slot out of the cycle.
  const skipPattern = (pattern: HiitPattern) =>
    (pattern === 'legs' && protectedRegions.has('legs')) ||
    (pattern === 'push' &&
      protectedRegions.has('push') &&
      protectedRegions.has('overhead')) ||
    (pattern === 'pull' && protectedRegions.has('pull'));
  const cycle = PATTERN_CYCLE.filter((p) => !skipPattern(p));

  const ordered = shuffled(pool, random);
  const chosen: HiitMove[] = [];
  let avoidedRecent = false;
  const take = (predicate: (move: HiitMove) => boolean): boolean => {
    const free = ordered.filter((m) => !chosen.includes(m) && predicate(m));
    const fresh = free.filter((m) => !recent.has(m.name) && !avoid.has(m.name));
    if (fresh.length > 0 && free.some((m) => recent.has(m.name))) {
      avoidedRecent = true;
    }
    // Spread equipment: prefer a kind not used yet in this plan.
    const usedEquipment = new Set(chosen.map((m) => m.equipment));
    const candidates = fresh.length > 0 ? fresh : free;
    const pick =
      candidates.find((m) => !usedEquipment.has(m.equipment)) ?? candidates[0];
    if (!pick) return false;
    chosen.push(pick);
    return true;
  };

  for (let i = 0; chosen.length < count && i < count * 3; i += 1) {
    const pattern = cycle[i % cycle.length] ?? 'full';
    if (take((m) => m.pattern === pattern && allowed(m))) continue;
    if (take(allowed)) continue;
    take(() => true);
  }
  return { moves: chosen, avoidedRecent };
}

function estimateImpact(moves: readonly HiitMove[]): LowerBodyImpact {
  if (moves.length === 0) return 'low';
  const total = moves.reduce((sum, m) => sum + (m.stress.legs ?? 0), 0);
  const average = total / moves.length;
  if (average < 0.6) return 'low';
  if (average < 1.1) return 'medium';
  return 'high';
}

function toPlanMove(move: HiitMove, target: string): HiitPlanMove {
  return { moveId: move.id, name: move.name, equipment: move.equipment, target };
}

function buildBlocks(
  format: HiitFormat,
  minutes: HiitMinutes,
  moves: readonly HiitMove[],
): { blocks: HiitPlanBlock[]; totalMinutes: number } {
  switch (format) {
    case 'emom': {
      const rounds = minutes / moves.length;
      return {
        totalMinutes: minutes,
        blocks: [
          {
            title: `EMOM ${minutes}분`,
            detail: `아래 ${moves.length}종목을 1분씩 돌아가며 ${rounds}바퀴`,
            moves: moves.map((m) => toPlanMove(m, m.reps)),
          },
        ],
      };
    }
    case 'amrap': {
      const blockCount = minutes / 10;
      const blocks: HiitPlanBlock[] = [];
      for (let b = 0; b < blockCount; b += 1) {
        blocks.push({
          title: `${b + 1}블록 AMRAP 8분`,
          detail: b < blockCount - 1 ? '끝나면 2분 쉬어요' : '마지막 블록이에요',
          moves: moves.slice(b * 3, b * 3 + 3).map((m) => toPlanMove(m, m.reps)),
        });
      }
      // The last block has no rest after it.
      return { totalMinutes: minutes - 2, blocks };
    }
    case 'tabata': {
      const blockCount = moves.length;
      return {
        totalMinutes: blockCount * 4 + (blockCount - 1),
        blocks: moves.map((m, i) => ({
          title: `${i + 1}블록 타바타 4분`,
          detail: i < blockCount - 1 ? '끝나면 1분 쉬어요' : '마지막 블록이에요',
          moves: [toPlanMove(m, '20초 운동, 10초 휴식 8번')],
        })),
      };
    }
    case 'interval':
    default: {
      const stationCount = moves.length;
      const rounds = Math.max(1, Math.floor((minutes + 1) / (stationCount + 1)));
      return {
        totalMinutes: rounds * stationCount + (rounds - 1),
        blocks: [
          {
            title: `인터벌 ${rounds}라운드`,
            detail: `종목마다 40초 운동, 20초 휴식. 라운드 사이 1분 쉬어요`,
            moves: moves.map((m) => toPlanMove(m, '40초')),
          },
        ],
      };
    }
  }
}

export function buildHiitPlan(input: HiitBuildInput): HiitPlan {
  const equipment =
    input.equipment.length > 0 ? input.equipment : HIIT_EQUIPMENT_ORDER;
  const normalized: HiitBuildInput = { ...input, equipment };
  const random = createRandom(
    `${input.seed}|${input.format}|${input.minutes}|${[...equipment].sort().join(',')}`,
  );
  const { moves, avoidedRecent } = pickMoves(
    countMoves(input.format, input.minutes),
    normalized,
    random,
  );
  const { blocks, totalMinutes } = buildBlocks(input.format, input.minutes, moves);

  const reasons: string[] = [];
  const grouped = new Map<string, HiitRegion[]>();
  for (const p of input.protections ?? []) {
    grouped.set(p.because, [...(grouped.get(p.because) ?? []), p.region]);
  }
  for (const [because, regions] of grouped) {
    const labels = regions.map((r) => REGION_LABELS[r]).join(', ');
    reasons.push(`${because} ${labels} 부담을 줄였어요`);
  }
  if (avoidedRecent) reasons.push('지난 HIIT와 다른 종목으로 골랐어요');

  return {
    format: input.format,
    minutes: input.minutes,
    equipment: HIIT_EQUIPMENT_ORDER.filter((e) => equipment.includes(e)),
    title: `HIIT ${HIIT_FORMAT_LABELS[input.format]} ${totalMinutes}분`,
    totalMinutes,
    blocks,
    reasons,
    lowerBodyImpact: estimateImpact(moves),
    moveNames: moves.map((m) => m.name),
  };
}

/** Moves of the most recent HIIT log before a date, if it kept them. */
export function findRecentHiitMoves(
  f45Logs: readonly F45SessionLog[],
  beforeISO: string,
): string[] {
  const previous = f45Logs
    .filter((log) => log.dateISO < beforeISO && log.moves && log.moves.length > 0)
    .sort((a, b) => (a.dateISO < b.dateISO ? 1 : -1))[0];
  return previous?.moves ?? [];
}

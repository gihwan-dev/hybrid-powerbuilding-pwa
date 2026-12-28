import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AiCoachReportSchema,
  AiPlanSchema,
  type AiPipelineOutput,
  type StoredSyncEvent,
} from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubDatabase } from '../db';
import { AiPipeline } from './pipeline';
import {
  buildAugmentedPathDirs,
  buildProviderInvocation,
  detectAvailableProviders,
  runCliProcess,
} from './providers';
import { AiRunQueue } from './queue';
import { applySafetyGate } from './safety-gate';
import { sanitizeForbiddenPunctuation } from './sanitize';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftlog-hub-ai-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeFakeScript(dir: string, name: string, source: string): string {
  const scriptPath = path.join(dir, name);
  fs.writeFileSync(scriptPath, source, { encoding: 'utf8', mode: 0o755 });
  return scriptPath;
}

function makeValidAiPayload(overrides?: {
  weightDeltaKg?: number;
  summary?: string;
  headline?: string;
  recovery?: string;
}): AiPipelineOutput {
  return {
    aiPlan: {
      schemaVersion: 1,
      revision: 'plan-rev-2026-04-14-1',
      generatedAt: '2026-04-14T10:00:00.000Z',
      basedOnLogDate: '2026-04-13',
      summary: overrides?.summary ?? '이번 주는 안정적으로 강도를 유지해요',
      coachingNote: '보조 종목은 깔끔한 가동범위로 진행해요',
      sessionOverrides: [
        {
          targetDateISO: '2026-04-15',
          dayKey: 'wed',
          reason: '최근 하체 컨디션 반영',
          exerciseOverrides: [
            {
              exerciseId: 'squat_top',
              weightDeltaKg: overrides?.weightDeltaKg ?? 2.5,
              sets: 1,
              repsMin: 3,
              repsMax: 5,
              reason: '직전 탑세트 여유가 있었어요',
            },
            {
              exerciseId: 'rdl_backoff',
              weightDeltaKg: -2.5,
              reason: '후면 사슬 피로 완화',
            },
          ],
        },
      ],
    },
    aiCoach: {
      schemaVersion: 1,
      revision: 'coach-rev-2026-04-14-1',
      generatedAt: '2026-04-14T10:00:00.000Z',
      basedOnLogDate: '2026-04-13',
      headline: overrides?.headline ?? '볼륨은 안정적이고 회복 관리가 핵심이에요',
      sections: {
        training: '상체와 하체 균형이 잘 맞고 있어요',
        recovery: overrides?.recovery ?? '수면 시간을 7시간 이상 확보해요',
        nutrition: '훈련 전후 탄수화물을 챙겨 주세요',
        nextFocus: '수요일 하체 세션의 호흡과 브레이싱에 집중해요',
      },
      actionItems: ['워밍업 세트를 충분히 진행해요'],
      handledRequestIds: [],
      replyToRequests: [],
      cycleProposal: {
        proposalId: 'prop-2026-04-14',
        createdAt: '2026-04-14T10:00:00.000Z',
        recommendedPhase: 'strength',
        plannedWeeks: 4,
        title: '스트렝스 전환 4주 블록',
        rationaleMetrics: ['최근 4주 근비대 볼륨 달성'],
        weeklyAdjustments: {
          repRange: '탑 1~5회 / 백오프 4~6회',
          rirTarget: 'RIR 1~3',
          volumeBand: '8~12세트',
          hiitPerWeek: '주 0~1회',
          dietAlignment: '유지 식단과 충분한 탄수화물',
        },
        alternatives: [],
      },
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  vi.restoreAllMocks();
});

describe('AI providers, CLI runner, and safety/validation pipeline', () => {
  it('augments PATH for launchd, detects agy/gemini/codex, and excludes claude', () => {
    const dir = makeTempDir();
    const fakeLocalBin = path.join(dir, '.local', 'bin');
    fs.mkdirSync(fakeLocalBin, { recursive: true });
    fs.writeFileSync(path.join(fakeLocalBin, 'agy'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(path.join(fakeLocalBin, 'gemini'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(path.join(fakeLocalBin, 'codex'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(path.join(fakeLocalBin, 'claude'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });

    const dirs = buildAugmentedPathDirs({
      homeDir: dir,
      currentPath: '',
      nodeExecPath: process.execPath,
    });
    expect(dirs[0]).toBe(fakeLocalBin);
    expect(dirs).toContain('/opt/homebrew/bin');

    const detected = detectAvailableProviders({
      homeDir: dir,
      currentPath: '',
      nodeExecPath: process.execPath,
    });
    const ids = detected.map((p) => p.id);
    expect(ids).toEqual(['agy', 'gemini', 'codex', 'custom']);
    expect(ids).not.toContain('claude');
    expect(detected.find((p) => p.id === 'agy')?.isDefault).toBe(true);
    expect(detected.find((p) => p.id === 'agy')?.installed).toBe(true);
    expect(detected.find((p) => p.id === 'gemini')?.installed).toBe(true);
    expect(detected.find((p) => p.id === 'codex')?.installed).toBe(true);

    const agyInv = buildProviderInvocation(
      {
        provider: 'agy',
        model: 'gemini-2.5-pro',
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 0,
      },
      { homeDir: dir, currentPath: '', nodeExecPath: process.execPath },
    );
    expect(agyInv.args).toContain('--print');
    expect(agyInv.args).toContain('--model');
    expect(agyInv.args).toContain('gemini-2.5-pro');

    const codexInv = buildProviderInvocation(
      {
        provider: 'codex',
        model: 'o3',
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 0,
      },
      { homeDir: dir, currentPath: '', nodeExecPath: process.execPath },
    );
    expect(codexInv.args[0]).toBe('exec');
    expect(codexInv.args).toContain('-m');
    expect(codexInv.args).toContain('o3');
  });

  it('retries once on schema validation failure (e.g. missing hiitPerWeek) and succeeds on 2nd attempt', async () => {
    const dir = makeTempDir();
    const stateFile = path.join(dir, 'attempts.txt');
    const promptLogFile = path.join(dir, 'prompt2.txt');
    const validOutput = makeValidAiPayload();

    const invalidFirst = structuredClone(validOutput) as Record<string, unknown>;
    const coach = invalidFirst.aiCoach as {
      cycleProposal: { weeklyAdjustments: Record<string, unknown> };
    };
    delete coach.cycleProposal.weeklyAdjustments.hiitPerWeek;

    const fakeCli = writeFakeScript(
      dir,
      'fake-retry-cli.mjs',
      `
import fs from 'node:fs';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const statePath = ${JSON.stringify(stateFile)};
const count = fs.existsSync(statePath) ? Number(fs.readFileSync(statePath, 'utf8')) + 1 : 1;
fs.writeFileSync(statePath, String(count), 'utf8');
if (count === 1) {
  process.stdout.write(JSON.stringify(${JSON.stringify(invalidFirst)}));
} else {
  fs.writeFileSync(${JSON.stringify(promptLogFile)}, prompt, 'utf8');
  process.stdout.write(JSON.stringify(${JSON.stringify(validOutput)}));
}
`,
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, fakeCli],
      debounceMs: 0,
    });

    const pipeline = new AiPipeline({
      db,
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const result = await pipeline.run('manual');
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.run.status).toBe('succeeded');
    expect(result.run.producedPlanRevision).toBe('plan-rev-2026-04-14-1');
    expect(result.run.producedCoachRevision).toBe('coach-rev-2026-04-14-1');

    // Retry prompt must include exact Zod field error for hiitPerWeek
    const retryPrompt = fs.readFileSync(promptLogFile, 'utf8');
    expect(retryPrompt).toContain('hiitPerWeek');

    // Saved events pass the exact shared client schemas
    const overview = db.getOverviewSnapshot();
    expect(AiPlanSchema.safeParse(overview.aiPlan).success).toBe(true);
    expect(AiCoachReportSchema.safeParse(overview.aiCoach).success).toBe(true);
    expect(db.countPendingOutbound()).toBe(2);

    db.close();
  });

  it('never writes DB snapshots or pushes to Relay when both attempts fail schema validation', async () => {
    const dir = makeTempDir();
    const fakeCli = writeFakeScript(
      dir,
      'fake-always-bad.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify({ aiPlan: { schemaVersion: 999 }, aiCoach: {} }));
`,
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, fakeCli],
      debounceMs: 0,
    });

    const mockRelaySyncNow = vi.fn();
    const pipeline = new AiPipeline({
      db,
      relayBridge: {
        getStatus: () => ({
          relayUrl: 'https://relay.example.test',
          state: 'connected',
          connected: true,
          lastSyncAt: null,
          lastError: null,
          reconnectAttempt: 0,
        }),
        syncNow: mockRelaySyncNow,
      } as never,
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const result = await pipeline.run('manual');
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.run.status).toBe('failed');
    expect(result.run.errorMessage).toContain('Schema validation failed');
    expect(db.getOverviewSnapshot().aiPlan).toBeNull();
    expect(db.getOverviewSnapshot().aiCoach).toBeNull();
    expect(db.countPendingOutbound()).toBe(0);
    expect(mockRelaySyncNow).not.toHaveBeenCalled();

    db.close();
  });

  it('never uses shell: true (neutralizes shell injection characters in customCommand)', async () => {
    const dir = makeTempDir();
    const pwnedFile = path.join(dir, 'should-not-exist.txt');
    const echoScript = writeFakeScript(
      dir,
      'echo-argv.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2) }));
`,
    );

    const injectionArg = `; touch ${pwnedFile} && $(echo injected)`;
    const res = await runCliProcess(
      {
        provider: 'custom',
        command: process.execPath,
        args: [echoScript, injectionArg],
      },
      'hello',
    );

    expect(res.exitCode).toBe(0);
    expect(fs.existsSync(pwnedFile)).toBe(false);
    const parsed = JSON.parse(res.stdout) as { argv: string[] };
    expect(parsed.argv).toEqual([injectionArg]);
  });

  it('kills hung CLI processes with SIGTERM -> SIGKILL on timeout leaving zero zombies', async () => {
    const dir = makeTempDir();
    const stubbornScript = writeFakeScript(
      dir,
      'ignore-sigterm.mjs',
      `
process.on('SIGTERM', () => {
  // Intentionally ignore SIGTERM to test SIGKILL escalation
});
setInterval(() => {}, 1000);
`,
    );

    const start = Date.now();
    const res = await runCliProcess(
      {
        provider: 'custom',
        command: process.execPath,
        args: [stubbornScript],
      },
      'hello',
      {
        timeoutMs: 120,
        killGraceMs: 100,
      },
    );
    const elapsed = Date.now() - start;

    expect(res.timedOut).toBe(true);
    expect(res.signal).toBe('SIGKILL');
    expect(elapsed).toBeLessThan(2_000);
  });

  it('enforces joint pain safety gate (NRS >= 6 and 2-week persistent NRS >= 3) and sanitizes forbidden punctuation', async () => {
    const dir = makeTempDir();
    const midDot = '\u00b7';
    const emDash = '\u2014';

    const rawPayload = makeValidAiPayload({
      weightDeltaKg: 5,
      summary: `상체${midDot}하체 균형 ${emDash} 증량 시도해요`,
      headline: `컨디션 양호 ${midDot} 점진적 과부하 ${emDash} 진행`,
      recovery: '가벼운 스트레칭을 해 주세요',
    });

    const fakeCli = writeFakeScript(
      dir,
      'fake-pain-output.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify(${JSON.stringify(rawPayload)}));
`,
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, fakeCli],
      debounceMs: 0,
    });

    // Seed NRS >= 6 joint pain within last 14 days
    db.applyPulledEvents([
      {
        serverSeq: 10,
        eventId: 'evt_checkin_pain_high',
        deviceId: 'mobile-1',
        entityType: 'body_checkin',
        entityKey: '2026-04-12',
        payload: {
          dateISO: '2026-04-12',
          updatedAt: '2026-04-12T08:00:00.000Z',
          jointPain: [{ area: 'knee', score: 6, note: '스쿼트 하강 시 통증' }],
        },
        deleted: false,
        clientUpdatedAt: '2026-04-12T08:00:00.000Z',
        receivedAt: '2026-04-12T08:00:01.000Z',
      },
    ]);

    const pipeline = new AiPipeline({
      db,
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const result = await pipeline.run('manual');
    expect(result.ok).toBe(true);
    expect(result.safetyTriggered).toBe(true);
    expect(result.blockedWeightIncreases).toBe(1);

    const savedPlan = AiPlanSchema.parse(db.getOverviewSnapshot().aiPlan);
    const squatOverride =
      savedPlan.sessionOverrides[0]?.exerciseOverrides.find(
        (e) => e.exerciseId === 'squat_top',
      );
    const rdlOverride =
      savedPlan.sessionOverrides[0]?.exerciseOverrides.find(
        (e) => e.exerciseId === 'rdl_backoff',
      );
    // Positive increase stripped, negative deload preserved
    expect(squatOverride?.weightDeltaKg).toBeUndefined();
    expect(rdlOverride?.weightDeltaKg).toBe(-2.5);

    const savedCoach = AiCoachReportSchema.parse(db.getOverviewSnapshot().aiCoach);
    expect(savedCoach.sections.recovery).toContain('부하 중단');
    expect(savedCoach.sections.recovery).toContain('전문 진료');
    expect(savedCoach.actionItems[0]).toContain('부하 중단');

    // Zero forbidden punctuation in serialized outputs
    const serializedAll = JSON.stringify({ savedPlan, savedCoach });
    expect(serializedAll.includes(midDot)).toBe(false);
    expect(serializedAll.includes(emDash)).toBe(false);
    expect(sanitizeForbiddenPunctuation(`A${midDot}B ${emDash} C`)).toBe(
      'A, B, C',
    );

    // Also test 2-week persistent NRS >= 3 safety gate directly
    const persistentResult = applySafetyGate(
      makeValidAiPayload({ weightDeltaKg: 2.5 }),
      [
        {
          dateISO: '2026-04-03',
          jointPain: [{ area: 'lower_back', score: 3 }],
        },
        {
          dateISO: '2026-04-13',
          jointPain: [{ area: 'lower_back', score: 4 }],
        },
      ],
      '2026-04-14',
    );
    expect(persistentResult.assessment.triggered).toBe(true);
    expect(persistentResult.blockedWeightIncreases).toBe(1);
    expect(persistentResult.output.aiCoach.sections.recovery).toContain(
      '전문 진료',
    );

    db.close();
  });

  it('auto-triggers debounced single-concurrency AI run on incoming client workout/checkin/request events', async () => {
    const dir = makeTempDir();
    const validOutput = makeValidAiPayload();
    const fakeCli = writeFakeScript(
      dir,
      'fake-queue-cli.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify(${JSON.stringify(validOutput)}));
`,
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, fakeCli],
      autoAiEnabled: true,
      debounceMs: 25,
    });

    const pipeline = new AiPipeline({
      db,
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const completed: string[] = [];
    const queue = new AiRunQueue({
      db,
      pipeline,
      onRunFinished: (res) => completed.push(res.run.trigger),
    });

    const events: StoredSyncEvent[] = [
      {
        serverSeq: 1,
        eventId: 'evt_w_queue_1',
        deviceId: 'mobile-1',
        entityType: 'workout_session',
        entityKey: '2026-04-14:tue',
        payload: { dateISO: '2026-04-14' },
        deleted: false,
        clientUpdatedAt: '2026-04-14T09:00:00.000Z',
        receivedAt: '2026-04-14T09:00:01.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_c_queue_2',
        deviceId: 'mobile-1',
        entityType: 'coach_request',
        entityKey: 'req-queue-1',
        payload: { id: 'req-queue-1', dateISO: '2026-04-14', note: '체크' },
        deleted: false,
        clientUpdatedAt: '2026-04-14T09:00:02.000Z',
        receivedAt: '2026-04-14T09:00:03.000Z',
      },
    ];

    queue.onIncomingEvents([events[0]!]);
    queue.onIncomingEvents([events[1]!]);

    const start = Date.now();
    while (completed.length === 0 && Date.now() - start < 2_000) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await queue.waitForIdle();

    // Debounced burst collapsed into a single AI run
    expect(completed).toHaveLength(1);
    expect(db.listAiRuns(10)).toHaveLength(1);

    queue.stop();
    db.close();
  });
});

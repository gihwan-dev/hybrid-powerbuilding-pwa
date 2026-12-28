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
import { MemoryCredentialsStore } from '../credentials';
import { HubDatabase } from '../db';
import { createHubDaemon } from '../index';
import { AiPipeline, extractJsonFromCliOutput } from './pipeline';
import {
  buildAugmentedPathDirs,
  buildProviderInvocation,
  detectAvailableProviders,
  runCliProcess,
} from './providers';
import { AiRunQueue } from './queue';
import {
  SAFETY_GATE_ACTION_ITEM,
  SAFETY_GATE_COACH_NOTICE_PREFIX,
  applySafetyGate,
} from './safety-gate';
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
  weightKg?: number;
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
              ...(overrides?.weightKg !== undefined
                ? { weightKg: overrides.weightKg }
                : { weightDeltaKg: overrides?.weightDeltaKg ?? 2.5 }),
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
  it('augments PATH for launchd, detects agy/gemini/codex, and excludes claude', async () => {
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

    const samplePrompt = '코칭 JSON을 출력해 주세요';
    const agyInv = buildProviderInvocation(
      {
        provider: 'agy',
        model: 'gemini-2.5-pro',
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 0,
      },
      samplePrompt,
      { homeDir: dir, currentPath: '', nodeExecPath: process.execPath },
    );
    // H1: agy binds prompt via --print=<prompt> at the end with --sandbox (no --mode plan warning) and stdinInput: null
    expect(agyInv.stdinInput).toBeNull();
    expect(agyInv.args).toContain('--output-format');
    expect(agyInv.args).toContain('--disable-slash-commands');
    expect(agyInv.args).toContain('--sandbox');
    expect(agyInv.args).not.toContain('--mode');
    expect(agyInv.args).toContain('--model');
    expect(agyInv.args).toContain('gemini-2.5-pro');
    expect(agyInv.args[agyInv.args.length - 1]).toBe(
      `--print=${samplePrompt}`,
    );

    // L2: gemini includes --approval-mode plan and passes prompt via stdinInput
    const geminiInv = buildProviderInvocation(
      {
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 0,
      },
      samplePrompt,
      { homeDir: dir, currentPath: '', nodeExecPath: process.execPath },
    );
    expect(geminiInv.stdinInput).toBe(samplePrompt);
    expect(geminiInv.args).toContain('--approval-mode');
    expect(geminiInv.args).toContain('plan');

    const codexInv = buildProviderInvocation(
      {
        provider: 'codex',
        model: 'o3',
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 0,
      },
      samplePrompt,
      { homeDir: dir, currentPath: '', nodeExecPath: process.execPath },
    );
    expect(codexInv.stdinInput).toBe(samplePrompt);
    expect(codexInv.args[0]).toBe('exec');
    expect(codexInv.args).toContain('-m');
    expect(codexInv.args).toContain('o3');

    // H1 end-to-end: fake agy script receives prompt via --print=<prompt> with immediate EOF stdin
    const validForAgy = makeValidAiPayload();
    const fakeAgyScript = path.join(fakeLocalBin, 'agy');
    fs.writeFileSync(
      fakeAgyScript,
      `#!${process.execPath}
let stdinText = '';
for await (const chunk of process.stdin) stdinText += chunk;
const printArg = process.argv.find((arg) => arg.startsWith('--print='));
if (!printArg || printArg.length <= '--print='.length || stdinText.length !== 0) {
  process.stderr.write('invalid agy invocation');
  process.exit(2);
}
process.stdout.write(JSON.stringify(${JSON.stringify(validForAgy)}));
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const agyDb = new HubDatabase({ dbPath: ':memory:' });
    const agyPipeline = new AiPipeline({
      db: agyDb,
      pathOptions: {
        homeDir: dir,
        currentPath: '',
        nodeExecPath: process.execPath,
      },
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });
    const agyRes = await agyPipeline.run('manual');
    expect(agyRes.ok).toBe(true);
    expect(agyRes.run.provider).toBe('agy');
    agyDb.close();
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
        stdinInput: 'hello',
      },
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
        stdinInput: 'hello',
      },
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

    // H2: absolute weightKg override must also be stripped and negated text cannot bypass deterministic safety prefix
    const absoluteWeightResult = applySafetyGate(
      makeValidAiPayload({
        weightKg: 160,
        recovery: '부하 중단할 필요 없고 전문 진료도 필요 없어요',
      }),
      [
        {
          dateISO: '2026-04-15', // L3: mobile date 1 day ahead of hub local date (ageDays = -1)
          jointPain: [{ area: 'knee', score: 7 }],
        },
      ],
      '2026-04-14',
    );
    expect(absoluteWeightResult.assessment.triggered).toBe(true);
    expect(absoluteWeightResult.blockedWeightIncreases).toBe(1);
    const blockedSquat =
      absoluteWeightResult.output.aiPlan.sessionOverrides[0]?.exerciseOverrides.find(
        (e) => e.exerciseId === 'squat_top',
      );
    expect(blockedSquat?.weightKg).toBeUndefined();
    expect(
      absoluteWeightResult.output.aiCoach.sections.recovery.startsWith(
        SAFETY_GATE_COACH_NOTICE_PREFIX,
      ),
    ).toBe(true);
    expect(absoluteWeightResult.output.aiCoach.actionItems[0]).toBe(
      SAFETY_GATE_ACTION_ITEM,
    );

    db.close();
  });

  it('strips relay secret env vars from child CLI processes and masks secrets in stderr errors (M1)', async () => {
    const dir = makeTempDir();
    const envCheckScript = writeFakeScript(
      dir,
      'check-env.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stdout.write(JSON.stringify({
  hasDeviceToken: 'LIFTLOG_RELAY_DEVICE_TOKEN' in process.env,
  hasBootstrapSecret: 'LIFTLOG_RELAY_BOOTSTRAP_SECRET' in process.env,
  hasCustomSecret: 'LIFTLOG_EXTRA_SECRET' in process.env,
  hasSafeVar: process.env.SAFE_TEST_VAR === 'ok'
}));
`,
    );

    const envRes = await runCliProcess(
      {
        provider: 'custom',
        command: process.execPath,
        args: [envCheckScript],
        stdinInput: '',
      },
      {
        env: {
          ...process.env,
          LIFTLOG_RELAY_DEVICE_TOKEN: 'live_relay_token_999999',
          LIFTLOG_RELAY_BOOTSTRAP_SECRET: 'live_bootstrap_999999',
          LIFTLOG_EXTRA_SECRET: 'extra_secret_999999',
          SAFE_TEST_VAR: 'ok',
        },
      },
    );
    expect(envRes.exitCode).toBe(0);
    expect(JSON.parse(envRes.stdout)).toEqual({
      hasDeviceToken: false,
      hasBootstrapSecret: false,
      hasCustomSecret: false,
      hasSafeVar: true,
    });

    // Stderr secret redaction in AiPipeline
    const leakyScript = writeFakeScript(
      dir,
      'leaky-stderr.mjs',
      `
for await (const _chunk of process.stdin) { /* drain */ }
process.stderr.write('Failed with Bearer secretBearerToken12345 and custom_hub_tok_888888 and sk-leak1234567890');
process.exit(1);
`,
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'custom_hub_tok_888888',
    });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, leakyScript],
    });

    const pipeline = new AiPipeline({
      db,
      credentials,
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });
    const res = await pipeline.run('manual');
    expect(res.ok).toBe(false);
    expect(res.run.errorMessage).not.toContain('secretBearerToken12345');
    expect(res.run.errorMessage).not.toContain('custom_hub_tok_888888');
    expect(res.run.errorMessage).not.toContain('sk-leak1234567890');
    expect(res.run.errorMessage).toContain('[REDACTED]');

    db.close();
  });

  it('extracts coaching JSON past noisy braces and multiple code fences (M5)', () => {
    const valid = makeValidAiPayload();
    const noisyStdout = [
      '[info] opts={foo:bar} starting run',
      '```json',
      '{"debug": true}',
      '```',
      'Here is the coaching output:',
      '```json',
      JSON.stringify(valid),
      '```',
    ].join('\n');

    const extracted = extractJsonFromCliOutput(noisyStdout) as Record<
      string,
      unknown
    >;
    expect('aiPlan' in extracted).toBe(true);
    expect('aiCoach' in extracted).toBe(true);

    const rawNoisy = `[info] opts={foo:bar}\n${JSON.stringify(valid)}\n[done]`;
    const extractedRaw = extractJsonFromCliOutput(rawNoisy) as Record<
      string,
      unknown
    >;
    expect('aiPlan' in extractedRaw).toBe(true);
    expect('aiCoach' in extractedRaw).toBe(true);
  });

  it('aborts running AI CLI cleanly during daemon.stop() before closing SQLite without unhandled rejections (M6)', async () => {
    const dir = makeTempDir();
    const slowScript = writeFakeScript(
      dir,
      'slow-cli.mjs',
      `
setInterval(() => {}, 1000);
`,
    );

    const daemon = createHubDaemon({
      dataDir: dir,
      dbPath: path.join(dir, 'liftlog.db'),
      credentials: new MemoryCredentialsStore(),
      port: 0,
      staticDir: null,
      autoConnectRelay: false,
      pipelineOptions: {
        cliOptions: { timeoutMs: 30_000, killGraceMs: 100 },
      },
    });
    daemon.db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, slowScript],
    });
    await daemon.start();

    const runPromise = daemon.aiQueue.startManualAsync('manual');
    await new Promise((r) => setTimeout(r, 60));
    expect(daemon.aiQueue.isRunning()).toBe(true);

    // daemon.stop() must abort the CLI, wait for queue to settle, then close DB cleanly
    await daemon.stop();
    const result = await runPromise;
    expect(result.ok).toBe(false);
    expect(result.run.status).toBe('failed');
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

  it('skips relayBridge.syncNow() when aborted right before post-completion sync', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const validOutput = makeValidAiPayload();
    const syncNowSpy = vi.fn();

    let pipelineRef: AiPipeline | null = null;
    const origComplete = db.completeAiRun.bind(db);
    vi.spyOn(db, 'completeAiRun').mockImplementation((id, result) => {
      const done = origComplete(id, result);
      pipelineRef?.abortActiveRun();
      return done;
    });

    const pipeline = new AiPipeline({
      db,
      relayBridge: {
        getStatus: () => ({
          relayUrl: 'https://relay.example.test',
          state: 'connected',
          connected: true,
          lastSyncAt: null,
          lastError: null,
          authError: null,
          reconnectAttempt: 0,
        }),
        syncNow: syncNowSpy,
      } as never,
      cliRunner: async () => ({
        stdout: JSON.stringify(validOutput),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });
    pipelineRef = pipeline;
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const result = await pipeline.run('manual');
    expect(result.ok).toBe(true);
    expect(syncNowSpy).not.toHaveBeenCalled();
    expect(db.countPendingOutbound()).toBe(2);

    db.close();
  });
});

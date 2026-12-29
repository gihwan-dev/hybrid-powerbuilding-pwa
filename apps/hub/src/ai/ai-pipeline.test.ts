import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AiCoachReportSchema,
  AiPipelineOutputSchema,
  AiPlanSchema,
  SecretPayloadError,
  type AiPipelineOutput,
  type StoredSyncEvent,
} from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryCredentialsStore } from '../credentials';
import { HubDatabase } from '../db';
import { createHubDaemon } from '../index';
import {
  AI_PIPELINE_OUTPUT_JSON_SCHEMA,
  type JsonSchemaObject,
} from './output-json-schema';
import {
  AiPipeline,
  buildCoachingPrompt,
  buildRetryPrompt,
  extractJsonFromCliOutput,
} from './pipeline';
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
      {
        homeDir: dir,
        currentPath: '',
        nodeExecPath: process.execPath,
        tempDir: dir,
      },
    );
    // agy enforces --json-schema with --output-format json, passes prompt via --print=<prompt>, and uses --sandbox
    expect(agyInv.stdinInput).toBeNull();
    const outputFormatIdx = agyInv.args.indexOf('--output-format');
    expect(outputFormatIdx).toBeGreaterThanOrEqual(0);
    expect(agyInv.args[outputFormatIdx + 1]).toBe('json');
    const jsonSchemaIdx = agyInv.args.indexOf('--json-schema');
    expect(jsonSchemaIdx).toBeGreaterThanOrEqual(0);
    const schemaFilePath = agyInv.args[jsonSchemaIdx + 1]!;
    expect(fs.existsSync(schemaFilePath)).toBe(true);
    expect(fs.statSync(schemaFilePath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(schemaFilePath, 'utf8'))).toEqual(
      AI_PIPELINE_OUTPUT_JSON_SCHEMA,
    );
    expect(agyInv.args).toContain('--disable-slash-commands');
    expect(agyInv.args).toContain('--sandbox');
    expect(agyInv.args).not.toContain('--mode');
    expect(agyInv.args).toContain('--model');
    expect(agyInv.args).toContain('gemini-2.5-pro');
    expect(agyInv.args[agyInv.args.length - 1]).toBe(
      `--print=${samplePrompt}`,
    );
    agyInv.cleanup?.();
    expect(fs.existsSync(schemaFilePath)).toBe(false);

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

    // H1 end-to-end: fake agy script receives --output-format json, --json-schema <file>, --print=<prompt>
    // with immediate EOF stdin and emits an agy JSON envelope with structured_output and usage.*_tokens
    const validForAgy = makeValidAiPayload();
    const capturedSchemaPathFile = path.join(dir, 'captured-schema-path.txt');
    const fakeAgyScript = path.join(fakeLocalBin, 'agy');
    fs.writeFileSync(
      fakeAgyScript,
      `#!${process.execPath}
import fs from 'node:fs';
let stdinText = '';
for await (const chunk of process.stdin) stdinText += chunk;
const printArg = process.argv.find((arg) => arg.startsWith('--print='));
const fmtIdx = process.argv.indexOf('--output-format');
const schemaIdx = process.argv.indexOf('--json-schema');
const schemaPath = schemaIdx >= 0 ? process.argv[schemaIdx + 1] : '';
if (
  !printArg ||
  printArg.length <= '--print='.length ||
  stdinText.length !== 0 ||
  fmtIdx < 0 ||
  process.argv[fmtIdx + 1] !== 'json' ||
  !schemaPath ||
  !fs.existsSync(schemaPath)
) {
  process.stderr.write('invalid agy invocation');
  process.exit(2);
}
fs.writeFileSync(${JSON.stringify(capturedSchemaPathFile)}, schemaPath, 'utf8');
const parsedSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
if (parsedSchema.type !== 'object' || !parsedSchema.properties?.aiPlan) {
  process.stderr.write('invalid schema file content');
  process.exit(3);
}
const payload = ${JSON.stringify(validForAgy)};
process.stdout.write(JSON.stringify({
  conversation_id: 'conv-test-1',
  status: 'SUCCESS',
  response: JSON.stringify(payload),
  structured_output: payload,
  json_schema: parsedSchema,
  usage: { input_tokens: 1200, output_tokens: 340, total_tokens: 1540 },
}));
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
        tempDir: dir,
      },
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });
    const agyRes = await agyPipeline.run('manual');
    expect(agyRes.ok).toBe(true);
    expect(agyRes.run.provider).toBe('agy');
    // Temp schema file must be cleaned up in finally after agy execution finishes
    const usedSchemaPath = fs.readFileSync(capturedSchemaPathFile, 'utf8');
    expect(fs.existsSync(usedSchemaPath)).toBe(false);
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

  it('aligns AI_PIPELINE_OUTPUT_JSON_SCHEMA required fields and types with AiPipelineOutputSchema', () => {
    const validateAgainstJsonSchema = (
      schema: JsonSchemaObject,
      value: unknown,
      currentPath = '<root>',
    ): string[] => {
      const errors: string[] = [];

      if (Array.isArray(schema.anyOf)) {
        const branches = schema.anyOf as JsonSchemaObject[];
        const anyMatched = branches.some(
          (branch) =>
            validateAgainstJsonSchema(branch, value, currentPath).length === 0,
        );
        if (!anyMatched) {
          errors.push(`${currentPath}: failed anyOf constraint`);
        }
      }

      if (schema.type === 'null') {
        if (value !== null) {
          errors.push(`${currentPath}: expected null`);
        }
        return errors;
      }

      if (schema.type === 'boolean') {
        if (typeof value !== 'boolean') {
          errors.push(`${currentPath}: expected boolean`);
        }
        return errors;
      }

      if (schema.type === 'integer') {
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          errors.push(`${currentPath}: expected integer`);
          return errors;
        }
      } else if (schema.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          errors.push(`${currentPath}: expected number`);
          return errors;
        }
      } else if (schema.type === 'string') {
        if (typeof value !== 'string') {
          errors.push(`${currentPath}: expected string`);
          return errors;
        }
        if (
          typeof schema.minLength === 'number' &&
          value.length < schema.minLength
        ) {
          errors.push(`${currentPath}: minLength ${schema.minLength}`);
        }
        if (
          typeof schema.pattern === 'string' &&
          !new RegExp(schema.pattern).test(value)
        ) {
          errors.push(`${currentPath}: pattern ${schema.pattern}`);
        }
      } else if (schema.type === 'array') {
        if (!Array.isArray(value)) {
          errors.push(`${currentPath}: expected array`);
          return errors;
        }
        if (schema.items && typeof schema.items === 'object') {
          value.forEach((item, idx) => {
            errors.push(
              ...validateAgainstJsonSchema(
                schema.items as JsonSchemaObject,
                item,
                `${currentPath}[${idx}]`,
              ),
            );
          });
        }
        return errors;
      } else if (schema.type === 'object') {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          errors.push(`${currentPath}: expected object`);
          return errors;
        }
        const record = value as Record<string, unknown>;
        const properties =
          (schema.properties as Record<string, JsonSchemaObject> | undefined) ??
          {};
        if (Array.isArray(schema.required)) {
          for (const key of schema.required as string[]) {
            if (!(key in record) || record[key] === undefined) {
              errors.push(`${currentPath}.${key}: required`);
            }
          }
        }
        if (schema.additionalProperties === false) {
          for (const key of Object.keys(record)) {
            if (!(key in properties)) {
              errors.push(`${currentPath}.${key}: additionalProperty`);
            }
          }
        }
        for (const [key, propSchema] of Object.entries(properties)) {
          if (key in record && record[key] !== undefined) {
            errors.push(
              ...validateAgainstJsonSchema(
                propSchema,
                record[key],
                `${currentPath}.${key}`,
              ),
            );
          }
        }
      } else if (Array.isArray(schema.required)) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          errors.push(`${currentPath}: expected object for required`);
        } else {
          const record = value as Record<string, unknown>;
          for (const key of schema.required as string[]) {
            if (!(key in record) || record[key] === undefined) {
              errors.push(`${currentPath}.${key}: required`);
            }
          }
        }
      }

      if (
        typeof schema.minimum === 'number' &&
        typeof value === 'number' &&
        value < schema.minimum
      ) {
        errors.push(`${currentPath}: minimum ${schema.minimum}`);
      }
      if (
        typeof schema.maximum === 'number' &&
        typeof value === 'number' &&
        value > schema.maximum
      ) {
        errors.push(`${currentPath}: maximum ${schema.maximum}`);
      }
      if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        errors.push(`${currentPath}: enum mismatch`);
      }

      return errors;
    };

    // Inspect key structural declarations explicitly
    const rootProps = AI_PIPELINE_OUTPUT_JSON_SCHEMA.properties as Record<
      string,
      JsonSchemaObject
    >;
    const aiPlanSchema = rootProps.aiPlan!;
    const aiPlanProps = aiPlanSchema.properties as Record<
      string,
      JsonSchemaObject
    >;
    expect(aiPlanSchema.required).toEqual(
      expect.arrayContaining([
        'schemaVersion',
        'revision',
        'generatedAt',
        'basedOnLogDate',
        'summary',
        'sessionOverrides',
      ]),
    );
    expect(aiPlanProps.schemaVersion).toEqual({ type: 'integer', enum: [1] });

    const sessionOverrideSchema = aiPlanProps.sessionOverrides!
      .items as JsonSchemaObject;
    expect(sessionOverrideSchema.required).toEqual(
      expect.arrayContaining(['reason', 'exerciseOverrides']),
    );
    expect(sessionOverrideSchema.anyOf).toEqual([
      { required: ['targetDateISO'] },
      { required: ['dayKey'] },
      { required: ['templateId'] },
    ]);

    const exerciseOverrideSchema = (
      sessionOverrideSchema.properties as Record<string, JsonSchemaObject>
    ).exerciseOverrides!.items as JsonSchemaObject;
    expect(exerciseOverrideSchema.required).toEqual(
      expect.arrayContaining(['exerciseId', 'reason']),
    );

    const aiCoachSchema = rootProps.aiCoach!;
    const aiCoachProps = aiCoachSchema.properties as Record<
      string,
      JsonSchemaObject
    >;
    expect(aiCoachSchema.required).toEqual(
      expect.arrayContaining([
        'schemaVersion',
        'revision',
        'generatedAt',
        'basedOnLogDate',
        'headline',
        'sections',
        'actionItems',
        'handledRequestIds',
        'replyToRequests',
      ]),
    );
    const sectionsSchema = aiCoachProps.sections!;
    expect(sectionsSchema.required).toEqual(
      expect.arrayContaining(['training', 'recovery', 'nextFocus']),
    );
    expect(
      (sectionsSchema.properties as Record<string, JsonSchemaObject>).nutrition,
    ).toEqual({ type: 'string' });

    const weeklyAdjSchema = (
      aiCoachProps.cycleProposal!.properties as Record<string, JsonSchemaObject>
    ).weeklyAdjustments!;
    expect(weeklyAdjSchema.required).toEqual(
      expect.arrayContaining([
        'repRange',
        'rirTarget',
        'volumeBand',
        'hiitPerWeek',
        'dietAlignment',
      ]),
    );
    expect(
      (weeklyAdjSchema.properties as Record<string, JsonSchemaObject>)
        .hiitPerWeek,
    ).toEqual({ type: 'string', minLength: 1 });

    // Valid full sample passes both Zod and JSON Schema
    const fullSample = makeValidAiPayload();
    expect(AiPipelineOutputSchema.safeParse(fullSample).success).toBe(true);
    expect(
      validateAgainstJsonSchema(AI_PIPELINE_OUTPUT_JSON_SCHEMA, fullSample),
    ).toEqual([]);

    // Valid minimal sample (empty sessionOverrides, null basedOnLogDate, no cycleProposal)
    const minimalSample: AiPipelineOutput = {
      aiPlan: {
        schemaVersion: 1,
        revision: 'plan-minimal-1',
        generatedAt: '2026-04-14T10:00:00.000Z',
        basedOnLogDate: null,
        summary: '이번 주는 기존 루틴을 그대로 유지해요',
        sessionOverrides: [],
      },
      aiCoach: {
        schemaVersion: 1,
        revision: 'coach-minimal-1',
        generatedAt: '2026-04-14T10:00:00.000Z',
        basedOnLogDate: null,
        headline: '안정적인 리듬을 유지하고 있어요',
        sections: {
          training: '주요 리프트가 계획대로 진행되고 있어요',
          recovery: '회복 컨디션이 무난해요',
          nextFocus: '다음 세션도 호흡에 집중해요',
        },
        actionItems: [],
        handledRequestIds: [],
        replyToRequests: [],
      },
    };
    expect(AiPipelineOutputSchema.safeParse(minimalSample).success).toBe(true);
    expect(
      validateAgainstJsonSchema(AI_PIPELINE_OUTPUT_JSON_SCHEMA, minimalSample),
    ).toEqual([]);

    // Invalid: missing sessionOverrides[0].reason fails both Zod and JSON Schema
    const missingSessionReason = structuredClone(fullSample) as unknown as {
      aiPlan: { sessionOverrides: Array<Record<string, unknown>> };
    };
    delete missingSessionReason.aiPlan.sessionOverrides[0]!.reason;
    expect(AiPipelineOutputSchema.safeParse(missingSessionReason).success).toBe(
      false,
    );
    expect(
      validateAgainstJsonSchema(
        AI_PIPELINE_OUTPUT_JSON_SCHEMA,
        missingSessionReason,
      ).length,
    ).toBeGreaterThan(0);

    // Invalid: missing session locator (targetDateISO/dayKey/templateId) fails both
    const missingSessionLocator = structuredClone(fullSample) as unknown as {
      aiPlan: { sessionOverrides: Array<Record<string, unknown>> };
    };
    delete missingSessionLocator.aiPlan.sessionOverrides[0]!.targetDateISO;
    delete missingSessionLocator.aiPlan.sessionOverrides[0]!.dayKey;
    expect(
      AiPipelineOutputSchema.safeParse(missingSessionLocator).success,
    ).toBe(false);
    expect(
      validateAgainstJsonSchema(
        AI_PIPELINE_OUTPUT_JSON_SCHEMA,
        missingSessionLocator,
      ).length,
    ).toBeGreaterThan(0);

    // Invalid: numeric hiitPerWeek fails both Zod and JSON Schema
    const numericHiit = structuredClone(fullSample) as unknown as {
      aiCoach: { cycleProposal: { weeklyAdjustments: Record<string, unknown> } };
    };
    numericHiit.aiCoach.cycleProposal.weeklyAdjustments.hiitPerWeek = 2;
    expect(AiPipelineOutputSchema.safeParse(numericHiit).success).toBe(false);
    expect(
      validateAgainstJsonSchema(AI_PIPELINE_OUTPUT_JSON_SCHEMA, numericHiit)
        .length,
    ).toBeGreaterThan(0);
  });

  it('includes sessionOverrides reason requirement and valid JSON example in buildCoachingPrompt, and retries on missing sessionOverrides.0.reason', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const overview = db.getOverviewSnapshot({ recentLimit: 10 });
    const prompt = buildCoachingPrompt(
      overview,
      '2026-04-14',
      '2026-04-14T10:00:00.000Z',
    );

    // Prompt explicitly spells out required fields and contains a complete valid JSON example
    expect(prompt).toContain('sessionOverrides');
    expect(prompt).toContain('reason');
    expect(prompt).toContain('exerciseOverrides');
    expect(prompt).toContain('hiitPerWeek');
    expect(prompt).toContain('최소 완전한 출력 JSON 예시');
    expect(prompt.includes('\u00b7')).toBe(false);
    expect(prompt.includes('\u2014')).toBe(false);

    // The embedded minimal example in the prompt parses cleanly against AiPipelineOutputSchema
    const exampleStart = prompt.indexOf('최소 완전한 출력 JSON 예시');
    const snapshotStart = prompt.indexOf('입력 스냅샷 JSON:');
    expect(exampleStart).toBeGreaterThan(-1);
    expect(snapshotStart).toBeGreaterThan(exampleStart);
    const exampleBlock = prompt.slice(exampleStart, snapshotStart);
    const parsedExample = extractJsonFromCliOutput(exampleBlock);
    expect(AiPipelineOutputSchema.safeParse(parsedExample).success).toBe(true);

    // End-to-end retry when 1st attempt omits aiPlan.sessionOverrides.0.reason
    const validOutput = makeValidAiPayload();
    const missingReasonFirst = structuredClone(validOutput) as unknown as {
      aiPlan: { sessionOverrides: Array<Record<string, unknown>> };
    };
    delete missingReasonFirst.aiPlan.sessionOverrides[0]!.reason;

    const dir = makeTempDir();
    const stateFile = path.join(dir, 'reason-attempts.txt');
    const retryPromptFile = path.join(dir, 'reason-retry-prompt.txt');

    const fakeCli = writeFakeScript(
      dir,
      'fake-missing-reason-cli.mjs',
      `
import fs from 'node:fs';
let promptText = '';
for await (const chunk of process.stdin) promptText += chunk;
const statePath = ${JSON.stringify(stateFile)};
const attempt = fs.existsSync(statePath) ? Number(fs.readFileSync(statePath, 'utf8')) + 1 : 1;
fs.writeFileSync(statePath, String(attempt), 'utf8');
if (attempt === 1) {
  process.stdout.write(JSON.stringify(${JSON.stringify(missingReasonFirst)}));
} else {
  fs.writeFileSync(${JSON.stringify(retryPromptFile)}, promptText, 'utf8');
  process.stdout.write(JSON.stringify(${JSON.stringify(validOutput)}));
}
`,
    );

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

    const retryPrompt = fs.readFileSync(retryPromptFile, 'utf8');
    expect(retryPrompt).toContain('validationErrors');
    expect(retryPrompt).toContain('aiPlan.sessionOverrides.0.reason');
    expect(retryPrompt).toContain('누락된 필수 필드를 반드시 채우고');
    expect(retryPrompt).toContain('순수 JSON');

    const savedOverview = db.getOverviewSnapshot();
    expect(AiPlanSchema.safeParse(savedOverview.aiPlan).success).toBe(true);
    expect(AiCoachReportSchema.safeParse(savedOverview.aiCoach).success).toBe(
      true,
    );
    expect(db.countPendingOutbound()).toBe(2);

    db.close();
  });

  it('unwraps agy --output-format json envelopes (structured_output, response fallback, and non-SUCCESS errors)', () => {
    const valid = makeValidAiPayload();

    const fromStructured = extractJsonFromCliOutput(
      JSON.stringify({
        conversation_id: 'conv-1',
        status: 'SUCCESS',
        response: JSON.stringify(valid),
        structured_output: valid,
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
      }),
    );
    expect(fromStructured).toEqual(valid);

    const fromResponseFallback = extractJsonFromCliOutput(
      JSON.stringify({
        conversation_id: 'conv-2',
        status: 'SUCCESS',
        response: `\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``,
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
      }),
    );
    expect(fromResponseFallback).toEqual(valid);

    expect(() =>
      extractJsonFromCliOutput(
        JSON.stringify({
          conversation_id: '',
          status: 'ERROR',
          response: '',
          error: 'schema constraint failed',
        }),
      ),
    ).toThrow(/AI CLI returned status ERROR: schema constraint failed/);
  });

  it('cleans up temporary agy schema file even when CLI execution fails', async () => {
    const dir = makeTempDir();
    const fakeLocalBin = path.join(dir, '.local', 'bin');
    fs.mkdirSync(fakeLocalBin, { recursive: true });
    const capturedPathFile = path.join(dir, 'failed-schema-path.txt');

    fs.writeFileSync(
      path.join(fakeLocalBin, 'agy'),
      `#!${process.execPath}
import fs from 'node:fs';
const schemaIdx = process.argv.indexOf('--json-schema');
if (schemaIdx >= 0 && process.argv[schemaIdx + 1]) {
  fs.writeFileSync(${JSON.stringify(capturedPathFile)}, process.argv[schemaIdx + 1], 'utf8');
}
process.stderr.write('simulated agy failure');
process.exit(1);
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const db = new HubDatabase({ dbPath: ':memory:' });
    const pipeline = new AiPipeline({
      db,
      pathOptions: {
        homeDir: dir,
        currentPath: '',
        nodeExecPath: process.execPath,
        tempDir: dir,
      },
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const result = await pipeline.run('manual');
    expect(result.ok).toBe(false);
    const schemaPath = fs.readFileSync(capturedPathFile, 'utf8');
    expect(fs.existsSync(schemaPath)).toBe(false);

    db.close();
  });

  it('masks secrets, strips forbidden punctuation, and caps length in retry prompts and agy envelope errors', async () => {
    const midDot = '\u00b7';
    const emDash = '\u2014';

    // Direct buildRetryPrompt defensive masking, punctuation cleanup, and 350-char cap
    const longNoisyError = `Bearer secretDirectToken12345 ${midDot} sk-directLeak1234567890 ${emDash} ${'x'.repeat(500)}`;
    const directRetryPrompt = buildRetryPrompt('base prompt', longNoisyError, [
      longNoisyError,
    ]);
    expect(directRetryPrompt).not.toContain('secretDirectToken12345');
    expect(directRetryPrompt).not.toContain('sk-directLeak1234567890');
    expect(directRetryPrompt.includes(midDot)).toBe(false);
    expect(directRetryPrompt.includes(emDash)).toBe(false);
    expect(directRetryPrompt).toContain('[REDACTED]');
    const bulletLine = directRetryPrompt
      .split('\n')
      .find((line) => line.startsWith('- '));
    expect(bulletLine).toBeDefined();
    expect(bulletLine!.slice(2).length).toBeLessThanOrEqual(350);

    // unwrapAgyJsonEnvelope error masking, punctuation cleanup, and 400-char cap
    let caughtAgyErr: Error | null = null;
    try {
      extractJsonFromCliOutput(
        JSON.stringify({
          conversation_id: '',
          status: 'ERROR',
          response: '',
          error: `Bearer agyErrToken99999 ${midDot} bad ${emDash} ${'e'.repeat(600)}`,
        }),
      );
    } catch (err) {
      caughtAgyErr = err as Error;
    }
    expect(caughtAgyErr).not.toBeNull();
    expect(caughtAgyErr!.message).not.toContain('agyErrToken99999');
    expect(caughtAgyErr!.message.includes(midDot)).toBe(false);
    expect(caughtAgyErr!.message.includes(emDash)).toBe(false);
    expect(caughtAgyErr!.message).toContain('[REDACTED]');
    expect(caughtAgyErr!.message.length).toBeLessThanOrEqual(
      'AI CLI returned status ERROR: '.length + 400,
    );

    // End-to-end AiPipeline retry scrubbing hub credentials, Bearer token, and forbidden punctuation
    const validOutput = makeValidAiPayload();
    const hubDeviceToken = 'hub_device_cred_99887766';
    const hubBootstrapSecret = 'hub_bootstrap_cred_11223344';
    const credentials = new MemoryCredentialsStore({
      deviceToken: hubDeviceToken,
      bootstrapSecret: hubBootstrapSecret,
    });

    // Case A: SchemaValidationError echoes hub credential via invalid enum value
    const invalidEnumOutput = structuredClone(validOutput) as unknown as {
      aiPlan: { sessionOverrides: Array<Record<string, unknown>> };
    };
    invalidEnumOutput.aiPlan.sessionOverrides[0]!.dayKey = `${hubDeviceToken}`;

    const dbA = new HubDatabase({ dbPath: ':memory:' });
    dbA.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const capturedPromptsA: string[] = [];
    const pipelineA = new AiPipeline({
      db: dbA,
      credentials,
      cliRunner: async (inv) => {
        capturedPromptsA.push(inv.stdinInput ?? '');
        if (capturedPromptsA.length === 1) {
          return {
            stdout: JSON.stringify(invalidEnumOutput),
            stderr: '',
            exitCode: 0,
            signal: null,
            timedOut: false,
            aborted: false,
            durationMs: 5,
          };
        }
        return {
          stdout: JSON.stringify(validOutput),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      },
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const resA = await pipelineA.run('manual');
    expect(resA.ok).toBe(true);
    expect(resA.attempts).toBe(2);
    expect(capturedPromptsA[1]).not.toContain(hubDeviceToken);
    expect(capturedPromptsA[1]).toContain('[REDACTED]');
    expect(capturedPromptsA[1]!.includes(midDot)).toBe(false);
    expect(capturedPromptsA[1]!.includes(emDash)).toBe(false);
    dbA.close();

    // Case B: Attempt 1 error contains hub bootstrap secret, Bearer token, and forbidden punctuation
    const dbB = new HubDatabase({ dbPath: ':memory:' });
    dbB.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const capturedPromptsB: string[] = [];
    const pipelineB = new AiPipeline({
      db: dbB,
      credentials,
      cliRunner: async (inv) => {
        capturedPromptsB.push(inv.stdinInput ?? '');
        if (capturedPromptsB.length === 1) {
          return {
            stdout: '',
            stderr: `Upstream error ${midDot} Bearer leakRetryToken54321 ${emDash} ${hubBootstrapSecret}`,
            exitCode: 1,
            signal: null,
            timedOut: false,
            aborted: false,
            durationMs: 5,
          };
        }
        return {
          stdout: JSON.stringify(validOutput),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      },
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const resB = await pipelineB.run('manual');
    expect(resB.ok).toBe(true);
    expect(resB.attempts).toBe(2);
    expect(capturedPromptsB[1]).not.toContain('leakRetryToken54321');
    expect(capturedPromptsB[1]).not.toContain(hubBootstrapSecret);
    expect(capturedPromptsB[1]).toContain('[REDACTED]');
    expect(capturedPromptsB[1]!.includes(midDot)).toBe(false);
    expect(capturedPromptsB[1]!.includes(emDash)).toBe(false);
    dbB.close();
  });

  it('rejects empty agy SUCCESS envelope with an explicit empty-response error instead of SecretPayloadError', async () => {
    const emptySuccessEnvelope = JSON.stringify({
      conversation_id: 'c1',
      status: 'SUCCESS',
      response: '',
      structured_output: null,
      usage: { input_tokens: 1000, output_tokens: 0, total_tokens: 1000 },
    });

    expect(() => extractJsonFromCliOutput(emptySuccessEnvelope)).toThrow(
      /empty SUCCESS envelope/i,
    );
    try {
      extractJsonFromCliOutput(emptySuccessEnvelope);
    } catch (err) {
      expect(err).not.toBeInstanceOf(SecretPayloadError);
    }

    // End-to-end through AiPipeline confirms run error is empty-envelope error, not SecretPayloadError
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const pipeline = new AiPipeline({
      db,
      cliRunner: async () => ({
        stdout: emptySuccessEnvelope,
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 5,
      }),
      now: () => new Date('2026-04-14T10:00:00.000Z'),
    });

    const res = await pipeline.run('manual');
    expect(res.ok).toBe(false);
    expect(res.run.errorMessage).toMatch(/empty SUCCESS envelope/i);
    expect(res.run.errorMessage).not.toContain('forbidden secret material');
    expect(res.run.errorMessage).not.toContain('input_tokens');
    db.close();
  });

  it('prefers direct coaching JSON over leading non-agy status JSON logs', () => {
    const valid = makeValidAiPayload();
    const stdoutWithStatusLog = `{"status":"ok","response":"ready"}\n${JSON.stringify(valid)}`;
    expect(extractJsonFromCliOutput(stdoutWithStatusLog)).toEqual(valid);

    const fencedWithStatusLog = [
      '```json',
      '{"status":"ok","response":"ready"}',
      '```',
      '```json',
      JSON.stringify(valid),
      '```',
    ].join('\n');
    expect(extractJsonFromCliOutput(fencedWithStatusLog)).toEqual(valid);
  });
});

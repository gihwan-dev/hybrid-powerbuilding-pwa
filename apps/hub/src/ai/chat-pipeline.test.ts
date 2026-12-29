import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ISO_TIMESTAMP_PATTERN,
  type A2UISurface,
  type ChatMessage,
  type DailyMealTimeline,
  type DailyWorkoutPlan,
  type DietProfile,
  type DynamicFormSchemaDef,
  type DynamicRecord,
  type StoredSyncEvent,
} from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryCredentialsStore } from '../credentials';
import { HubDatabase } from '../db';
import { RelayBridge } from '../relay-bridge';
import {
  HUB_CHAT_AI_OUTPUT_JSON_SCHEMA,
  HubChatAiOutputSchema,
  type HubChatAiOutput,
} from './chat-output-json-schema';
import {
  AiChatPipeline,
  buildChatContextBundle,
  buildRecentDietHistoryContext,
} from './chat-pipeline';
import { AiPipeline } from './pipeline';
import { AiRunQueue } from './queue';
import {
  SAFETY_GATE_COACH_NOTICE_PREFIX,
  SAFETY_GATE_PROTECTION_BADGE,
  applyWorkoutProposalSafetyGate,
  evaluateJointPainRisk14d,
} from './safety-gate';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftlog-chat-ai-test-'));
  tempDirs.push(dir);
  return dir;
}

function recordUserChatMessage(
  db: HubDatabase,
  message: ChatMessage,
  nowIso: string = message.createdAt,
): void {
  db.recordLocalEvent(
    {
      eventId: `evt_in_${message.messageId}`,
      entityType: 'chat_message',
      entityKey: message.messageId,
      payload: message as unknown as Record<string, unknown>,
      clientUpdatedAt: nowIso,
    },
    'mobile-1',
    nowIso,
  );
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

describe('Hub AiChatPipeline, A2UI proposals, dynamic joint pain safety gate, and chat queue', () => {
  it('invokes agy with 0o600 HUB_CHAT_AI_OUTPUT_JSON_SCHEMA, returns diet_profile + meal_timeline proposals for ambiguous diet requests, and cleans up temp schema file', async () => {
    const dir = makeTempDir();
    const fakeLocalBin = path.join(dir, '.local', 'bin');
    fs.mkdirSync(fakeLocalBin, { recursive: true });

    const dietProfile: DietProfile = {
      goalSummary: '점심 닭가슴살과 저녁 일반식 균형 감량 목표',
      dailyCalories: 2150,
      carbsG: 220,
      proteinG: 165,
      fatG: 62,
      preferredFoods: ['닭가슴살', '현미밥', '그릭요거트'],
      avoidedFoods: ['야식 튀김류'],
      mealTimes: ['08:00', '12:30', '16:30', '19:30'],
      notes: '운동 전 탄수화물을 충분히 배분해요',
      updatedAt: '2026-12-29T09:00:00.000Z',
    };

    const mealTimeline: DailyMealTimeline = {
      dateISO: '2026-12-29',
      revision: 1,
      targetCalories: 2150,
      targetCarbsG: 220,
      targetProteinG: 165,
      targetFatG: 62,
      slots: [
        {
          slotId: 'slot_breakfast',
          timeHHMM: '08:00',
          label: '아침',
          items: [
            {
              name: '그릭요거트와 오트밀',
              amountText: '1볼',
              calories: 450,
              carbsG: 55,
              proteinG: 32,
              fatG: 11,
            },
          ],
          status: 'upcoming',
          adjustedBy: 'ai',
        },
        {
          slotId: 'slot_lunch',
          timeHHMM: '12:30',
          label: '점심',
          items: [
            {
              name: '닭가슴살 현미 도시락',
              amountText: '1식',
              calories: 650,
              carbsG: 70,
              proteinG: 55,
              fatG: 14,
            },
          ],
          status: 'upcoming',
          adjustedBy: 'ai',
        },
      ],
      updatedAt: '2026-12-29T09:00:00.000Z',
      reason: '목표 체지방 감량에 맞춘 4끼 시간표 구성이에요',
    };

    const expectedOutput: HubChatAiOutput = {
      replyText:
        '살을 천천히 빼면서도 근손실을 줄일 수 있도록 하루 2150kcal 식단 프로필과 오늘 시간표를 함께 준비했어요.',
      proposals: [
        {
          kind: 'diet_profile',
          proposalId: 'prop_diet_prof_1',
          summary: '하루 2150kcal, 단백질 165g 목표 프로필',
          profile: dietProfile,
        },
        {
          kind: 'meal_timeline',
          proposalId: 'prop_meal_tl_1',
          summary: '오늘 08:00, 12:30 중심 식단 시간표',
          timeline: mealTimeline,
        },
      ],
    };

    const capturedSchemaPathFile = path.join(dir, 'captured-chat-schema.txt');
    const capturedModeFile = path.join(dir, 'captured-chat-mode.txt');
    const fakeAgyPath = path.join(fakeLocalBin, 'agy');
    fs.writeFileSync(
      fakeAgyPath,
      `#!${process.execPath}
import fs from 'node:fs';
let stdinText = '';
for await (const chunk of process.stdin) stdinText += chunk;
const schemaIdx = process.argv.indexOf('--json-schema');
const fmtIdx = process.argv.indexOf('--output-format');
const printArg = process.argv.find((arg) => arg.startsWith('--print='));
const schemaPath = schemaIdx >= 0 ? process.argv[schemaIdx + 1] : '';
if (
  !printArg ||
  stdinText.length !== 0 ||
  fmtIdx < 0 ||
  process.argv[fmtIdx + 1] !== 'json' ||
  !schemaPath ||
  !fs.existsSync(schemaPath)
) {
  process.stderr.write('invalid agy chat invocation');
  process.exit(2);
}
fs.writeFileSync(${JSON.stringify(capturedSchemaPathFile)}, schemaPath, 'utf8');
fs.writeFileSync(${JSON.stringify(capturedModeFile)}, String(fs.statSync(schemaPath).mode & 0o777), 'utf8');
const parsedSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
if (!parsedSchema.properties?.replyText || !parsedSchema.properties?.proposals) {
  process.stderr.write('missing chat schema properties');
  process.exit(3);
}
const payload = ${JSON.stringify(expectedOutput)};
process.stdout.write(JSON.stringify({
  conversation_id: 'conv-chat-diet-1',
  status: 'SUCCESS',
  structured_output: payload,
  response: JSON.stringify(payload),
}));
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const pushedBatches: Array<Array<{ entityType: string; entityKey: string }>> = [];
    const relayFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/sync/pull') {
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          events: Array<{ eventId: string; entityType: string; entityKey: string }>;
        };
        pushedBatches.push(body.events);
        const acks = body.events.map((ev, idx) => ({
          eventId: ev.eventId,
          serverSeq: idx + 1,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: acks.length,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'hub_chat_test_token_123456',
    });
    const relayBridge = new RelayBridge({
      db,
      credentials,
      relayUrl: 'https://relay.example.test',
      fetchImpl: relayFetch,
    });

    const userMessage: ChatMessage = {
      messageId: 'msg_user_diet_1',
      role: 'user',
      text: '요즘 체지방을 조금 빼고 싶은데 닭가슴살 좋아하고 저녁엔 일반식 먹어요. 식단 잡아줘요',
      createdAt: '2026-12-29T08:55:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMessage);

    const chatPipeline = new AiChatPipeline({
      db,
      credentials,
      relayBridge,
      pathOptions: {
        homeDir: dir,
        currentPath: '',
        nodeExecPath: process.execPath,
        tempDir: dir,
      },
      now: () => new Date('2026-12-29T09:00:00.000Z'),
    });

    const result = await chatPipeline.replyToUserMessage(userMessage.messageId);
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.safetyTriggered).toBe(false);
    expect(result.output?.proposals.map((p) => p.kind)).toEqual([
      'diet_profile',
      'meal_timeline',
    ]);
    expect(result.assistantMessage?.inReplyToMessageId).toBe(
      userMessage.messageId,
    );

    // Temp schema file was written with 0o600 and deleted in finally
    const capturedPath = fs.readFileSync(capturedSchemaPathFile, 'utf8').trim();
    expect(Number(fs.readFileSync(capturedModeFile, 'utf8'))).toBe(0o600);
    expect(fs.existsSync(capturedPath)).toBe(false);
    expect(HUB_CHAT_AI_OUTPUT_JSON_SCHEMA.properties).toHaveProperty('proposals');

    // User message status updated to completed and assistant message persisted
    const updatedUserSnap = db.getSnapshot('chat_message', userMessage.messageId);
    expect(updatedUserSnap?.payload?.status).toBe('completed');
    expect(db.hasRepliedToChatMessage(userMessage.messageId)).toBe(true);

    // Both assistant reply and completed status pushed to Relay
    const allPushed = pushedBatches.flat();
    expect(
      allPushed.some(
        (ev) =>
          ev.entityType === 'chat_message' &&
          ev.entityKey === result.assistantMessage?.messageId,
      ),
    ).toBe(true);
    expect(
      allPushed.some(
        (ev) =>
          ev.entityType === 'chat_message' &&
          ev.entityKey === userMessage.messageId,
      ),
    ).toBe(true);

    // Duplicate call is skipped cleanly without calling CLI again
    const duplicate = await chatPipeline.replyToUserMessage(
      userMessage.messageId,
    );
    expect(duplicate.ok).toBe(true);
    expect(duplicate.skipped).toBe(true);
    expect(duplicate.attempts).toBe(0);

    relayBridge.stop();
    db.close();
  });

  it('produces dynamic_form_schema + a2ui_surface proposals for shoulder pain tracking requests', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const shoulderSchema: DynamicFormSchemaDef = {
      schemaId: 'shoulder_pain_tracker',
      version: 1,
      title: '어깨 컨디션 기록',
      description: '프레스 전후 어깨 불편감을 추적해요',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: '2026-12-29T09:10:00.000Z',
      updatedAt: '2026-12-29T09:10:00.000Z',
      fields: [
        {
          key: 'shoulderPainNrs',
          label: '어깨 통증 강도',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulders',
        },
        {
          key: 'overheadDiscomfort',
          label: '머리 위로 들 때 불편함',
          type: 'boolean',
          defaultValue: false,
        },
      ],
    };

    const shoulderSurface: A2UISurface = {
      surfaceId: 'checkin_form',
      revision: 1,
      title: '어깨 통증 빠른 체크인',
      createdBy: 'ai',
      updatedAt: '2026-12-29T09:10:00.000Z',
      schemaId: shoulderSchema.schemaId,
      nodes: [
        {
          id: 'shoulder_card',
          type: 'SectionCard',
          props: { title: '어깨 통증 기록', badge: '맞춤 입력' },
          children: [
            {
              id: 'input_shoulder_nrs',
              type: 'NrsScale',
              props: { fieldKey: 'shoulderPainNrs', label: '어깨 통증 강도' },
            },
            {
              id: 'input_overhead',
              type: 'ToggleSwitch',
              props: {
                fieldKey: 'overheadDiscomfort',
                label: '머리 위로 들 때 불편함',
              },
            },
            {
              id: 'submit_shoulder',
              type: 'SubmitFormButton',
              props: { label: '기록 저장', action: 'save_dynamic_record' },
            },
          ],
        },
      ],
    };

    const mockOutput: HubChatAiOutput = {
      replyText:
        '어깨 통증 점수를 매일 기록할 수 있게 전용 체크인 폼과 화면 카드를 만들었어요. 적용 버튼을 누르면 바로 사용할 수 있어요.',
      proposals: [
        {
          kind: 'dynamic_form_schema',
          proposalId: 'prop_schema_shoulder_1',
          summary: '어깨 통증 NRS 데이터 수집 스키마',
          schema: shoulderSchema,
        },
        {
          kind: 'a2ui_surface',
          proposalId: 'prop_surface_shoulder_1',
          summary: '체크인 화면 어깨 통증 입력 카드',
          surface: shoulderSurface,
        },
      ],
    };

    const userMsg: ChatMessage = {
      messageId: 'msg_shoulder_req_1',
      role: 'user',
      text: '요즘 어깨가 가끔 뻐근해서 매일 어깨 통증 점수를 기록하고 싶어요',
      createdAt: '2026-12-29T09:05:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const chatPipeline = new AiChatPipeline({
      db,
      cliRunner: async () => ({
        stdout: JSON.stringify(mockOutput),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 12,
      }),
      now: () => new Date('2026-12-29T09:10:00.000Z'),
    });

    const result = await chatPipeline.replyToUserMessage(userMsg.messageId);
    expect(result.ok).toBe(true);
    expect(result.output?.proposals).toHaveLength(2);
    expect(result.output?.proposals[0]?.kind).toBe('dynamic_form_schema');
    expect(result.output?.proposals[1]?.kind).toBe('a2ui_surface');
    expect(HubChatAiOutputSchema.safeParse(result.output).success).toBe(true);

    db.close();
  });

  it('triggers 14-day safety gate on dynamic shoulder pain NRS >= 6, strips suggestedWeightKg, adds protection badge, and prepends non-diagnostic safety guidance', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });

    const shoulderSchema: DynamicFormSchemaDef = {
      schemaId: 'shoulder_pain_tracker',
      version: 1,
      title: '어깨 통증 기록',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:00:00.000Z',
      fields: [
        {
          key: 'shoulderPainNrs',
          label: '어깨 통증 NRS',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulders',
        },
      ],
    };

    const acuteShoulderRecord: DynamicRecord = {
      recordId: 'dyn_shoulder_acute_1',
      schemaId: 'shoulder_pain_tracker',
      schemaVersion: 1,
      dateISO: '2026-12-28',
      recordedAt: '2026-12-28T20:00:00.000Z',
      values: { shoulderPainNrs: 7 },
      note: '벤치프레스 후 우측 어깨 통증',
    };

    db.recordLocalEvent(
      {
        eventId: 'evt_schema_shoulder_1',
        entityType: 'dynamic_form_schema',
        entityKey: shoulderSchema.schemaId,
        payload: shoulderSchema as unknown as Record<string, unknown>,
        clientUpdatedAt: '2026-12-20T09:00:00.000Z',
      },
      'mobile-1',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_rec_shoulder_1',
        entityType: 'dynamic_record',
        entityKey: `${acuteShoulderRecord.schemaId}:${acuteShoulderRecord.dateISO}`,
        payload: acuteShoulderRecord as unknown as Record<string, unknown>,
        clientUpdatedAt: acuteShoulderRecord.recordedAt,
      },
      'mobile-1',
    );

    // Direct evaluateJointPainRisk14d verification
    const risk = evaluateJointPainRisk14d([], '2026-12-29', {
      schemas: [shoulderSchema as unknown as Record<string, unknown>],
      records: [acuteShoulderRecord as unknown as Record<string, unknown>],
    });
    expect(risk.triggered).toBe(true);
    expect(risk.acuteHighPainAreas).toHaveLength(1);
    expect(risk.acuteHighPainAreas[0]?.area).toBe('shoulder');
    expect(risk.acuteHighPainAreas[0]?.maxScore).toBe(7);

    // Direct applyWorkoutProposalSafetyGate verification
    const riskyPlan: DailyWorkoutPlan = {
      dateISO: '2026-12-29',
      revision: 1,
      title: '상체 프레스 세션',
      focusSummary: '벤치프레스와 오버헤드 프레스 중심',
      estimatedMinutes: 55,
      cyclePhase: 'strength',
      safetyBadges: [],
      generatedBy: 'ai',
      generatedAt: '2026-12-29T09:00:00.000Z',
      reason: '직전 기록을 바탕으로 고중량 증량을 시도해요',
      exercises: [
        {
          exerciseId: 'bench_top',
          name: '바벨 벤치프레스',
          muscleGroup: 'chest',
          sets: 4,
          repsRange: '5',
          targetRir: 1,
          suggestedWeightKg: 105,
          restSeconds: 180,
          alternatives: ['덤벨 플로어 프레스'],
        },
      ],
    };

    const directGated = applyWorkoutProposalSafetyGate(
      {
        kind: 'workout_plan',
        proposalId: 'prop_wk_1',
        summary: '오늘 상체 프레스 운동',
        plan: riskyPlan,
      },
      risk,
    );
    expect(directGated.triggered).toBe(true);
    expect(directGated.removedSuggestedWeights).toBe(1);
    expect(directGated.proposal.plan.exercises[0]?.suggestedWeightKg).toBeUndefined();
    expect(directGated.proposal.plan.safetyBadges).toContain(
      SAFETY_GATE_PROTECTION_BADGE,
    );
    expect(directGated.proposal.plan.reason.startsWith(SAFETY_GATE_COACH_NOTICE_PREFIX)).toBe(
      true,
    );

    // End-to-end through AiChatPipeline
    const userMsg: ChatMessage = {
      messageId: 'msg_workout_with_pain_1',
      role: 'user',
      text: '오늘 상체 운동 만들어 주세요',
      createdAt: '2026-12-29T09:00:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const chatPipeline = new AiChatPipeline({
      db,
      cliRunner: async () => ({
        stdout: JSON.stringify({
          replyText: '오늘 상체 프레스 루틴을 구성했어요.',
          proposals: [
            {
              kind: 'workout_plan',
              proposalId: 'prop_wk_chat_1',
              summary: '오늘 상체 운동',
              plan: riskyPlan,
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
      now: () => new Date('2026-12-29T09:01:00.000Z'),
    });

    const result = await chatPipeline.replyToUserMessage(userMsg.messageId);
    expect(result.ok).toBe(true);
    expect(result.safetyTriggered).toBe(true);
    expect(result.removedSuggestedWeights).toBe(1);
    expect(
      result.output?.replyText.startsWith(SAFETY_GATE_COACH_NOTICE_PREFIX),
    ).toBe(true);

    const wkProposal = result.output?.proposals[0];
    expect(wkProposal?.kind).toBe('workout_plan');
    if (wkProposal?.kind === 'workout_plan') {
      expect(wkProposal.plan.exercises[0]?.suggestedWeightKg).toBeUndefined();
      expect(wkProposal.plan.safetyBadges).toContain(
        SAFETY_GATE_PROTECTION_BADGE,
      );
      expect(
        wkProposal.plan.reason.startsWith(SAFETY_GATE_COACH_NOTICE_PREFIX),
      ).toBe(true);
    }

    // Persistent 2-week dynamic moderate pain (NRS >= 3 across >= 7 days) also triggers
    const persistentRisk = evaluateJointPainRisk14d([], '2026-12-29', {
      schemas: [shoulderSchema as unknown as Record<string, unknown>],
      records: [
        {
          schemaId: 'shoulder_pain_tracker',
          schemaVersion: 1,
          dateISO: '2026-12-18',
          recordedAt: '2026-12-18T10:00:00.000Z',
          values: { shoulderPainNrs: 4 },
        },
        {
          schemaId: 'shoulder_pain_tracker',
          schemaVersion: 1,
          dateISO: '2026-12-27',
          recordedAt: '2026-12-27T10:00:00.000Z',
          values: { shoulderPainNrs: 3 },
        },
      ],
    });
    expect(persistentRisk.triggered).toBe(true);
    expect(persistentRisk.persistentModerateAreas).toHaveLength(1);
    expect(persistentRisk.persistentModerateAreas[0]?.area).toBe('shoulder');

    db.close();
  });

  it('masks secrets and sanitizes forbidden punctuation across retry attempts and supports generateTodayPlans', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    const credentials = new MemoryCredentialsStore({
      deviceToken: 'super_secret_device_tok_987654321',
    });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    const userMsg: ChatMessage = {
      messageId: 'msg_retry_test_1',
      role: 'user',
      text: '오늘 컨디션 어때요?',
      createdAt: '2026-12-29T10:00:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    const capturedPrompts: string[] = [];
    let callCount = 0;

    const chatPipeline = new AiChatPipeline({
      db,
      credentials,
      cliRunner: async (inv) => {
        callCount += 1;
        capturedPrompts.push(inv.stdinInput ?? '');
        if (callCount === 1) {
          // 1st attempt leaks secret token and fails schema (empty replyText)
          return {
            stdout: JSON.stringify({
              replyText: 'github_pat_1234567890abcdefghij',
              proposals: [],
            }),
            stderr: '',
            exitCode: 0,
            signal: null,
            timedOut: false,
            aborted: false,
            durationMs: 5,
          };
        }
        // 2nd attempt succeeds with forbidden punctuation that must be sanitized
        return {
          stdout: JSON.stringify({
            replyText: '수면과 회복이 안정적이에요 \u00b7 오늘도 가볍게 시작해요 \u2014 화이팅이에요',
            proposals: [],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      },
      now: () => new Date('2026-12-29T10:01:00.000Z'),
    });

    const retryResult = await chatPipeline.replyToUserMessage(userMsg.messageId);
    expect(retryResult.ok).toBe(true);
    expect(retryResult.attempts).toBe(2);
    expect(capturedPrompts).toHaveLength(2);
    expect(capturedPrompts[1]).not.toContain('github_pat_1234567890abcdefghij');
    expect(retryResult.output?.replyText).not.toContain('\u00b7');
    expect(retryResult.output?.replyText).not.toContain('\u2014');

    // Now test generateTodayPlans('2026-12-29', 'both')
    const todayPipeline = new AiChatPipeline({
      db,
      credentials,
      cliRunner: async () => ({
        stdout: JSON.stringify({
          replyText: '오늘의 운동과 식단 시간표를 모두 생성했어요.',
          proposals: [
            {
              kind: 'workout_plan',
              proposalId: 'prop_today_w_1',
              summary: '하체 볼륨 운동',
              plan: {
                dateISO: '2026-12-29',
                revision: 1,
                title: '하체 근비대 세션',
                focusSummary: '스쿼트와 RDL 중심',
                estimatedMinutes: 50,
                safetyBadges: [],
                generatedBy: 'ai',
                generatedAt: '2026-12-29T10:05:00.000Z',
                reason: '회복 상태가 좋아 기본 볼륨으로 진행해요',
                exercises: [
                  {
                    exerciseId: 'squat_1',
                    name: '백 스쿼트',
                    muscleGroup: 'quads',
                    sets: 3,
                    repsRange: '6~8',
                    targetRir: 2,
                    suggestedWeightKg: 110,
                    restSeconds: 180,
                    alternatives: ['핵 스쿼트'],
                  },
                ],
              },
            },
            {
              kind: 'meal_timeline',
              proposalId: 'prop_today_m_1',
              summary: '오늘 3끼 식단 시간표',
              timeline: {
                dateISO: '2026-12-29',
                revision: 1,
                targetCalories: 2400,
                targetCarbsG: 280,
                targetProteinG: 170,
                targetFatG: 65,
                slots: [
                  {
                    slotId: 'slot_1',
                    timeHHMM: '08:30',
                    label: '아침',
                    items: [
                      {
                        name: '달걀 오트밀',
                        amountText: '1식',
                        calories: 550,
                        carbsG: 55,
                        proteinG: 35,
                        fatG: 18,
                      },
                    ],
                    status: 'upcoming',
                    adjustedBy: 'ai',
                  },
                ],
                updatedAt: '2026-12-29T10:05:00.000Z',
              },
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
      now: () => new Date('2026-12-29T10:05:00.000Z'),
    });

    const todayResult = await todayPipeline.generateTodayPlans(
      '2026-12-29',
      'both',
    );
    expect(todayResult.ok).toBe(true);
    expect(todayResult.workoutPlan?.dateISO).toBe('2026-12-29');
    expect(todayResult.mealTimeline?.dateISO).toBe('2026-12-29');

    const v3State = db.getV3StateSnapshot();
    expect(v3State.dailyWorkoutPlans['2026-12-29']).toBeDefined();
    expect(v3State.dailyMealTimelines['2026-12-29']).toBeDefined();

    db.close();
  });

  it('AiRunQueue triggers chat replies on short debounce even when autoAiEnabled is false, serializes with coaching runs, deduplicates, and aborts cleanly on stop', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
      autoAiEnabled: false,
      debounceMs: 15_000,
    });

    const executionOrder: string[] = [];
    let releaseCoaching: (() => void) | null = null;

    const aiPipeline = new AiPipeline({
      db,
      cliRunner: async () => {
        executionOrder.push('coaching:start');
        await new Promise<void>((resolve) => {
          releaseCoaching = resolve;
        });
        executionOrder.push('coaching:end');
        return {
          stdout: JSON.stringify({
            aiPlan: {
              schemaVersion: 1,
              revision: 'plan-serial-1',
              generatedAt: '2026-12-29T11:00:00.000Z',
              basedOnLogDate: '2026-12-29',
              summary: '순차 실행 테스트',
              sessionOverrides: [],
            },
            aiCoach: {
              schemaVersion: 1,
              revision: 'coach-serial-1',
              generatedAt: '2026-12-29T11:00:00.000Z',
              basedOnLogDate: '2026-12-29',
              headline: '순차 실행 테스트',
              sections: {
                training: '좋아요',
                recovery: '좋아요',
                nextFocus: '좋아요',
              },
              actionItems: [],
              handledRequestIds: [],
              replyToRequests: [],
            },
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 15,
        };
      },
      now: () => new Date('2026-12-29T11:00:00.000Z'),
    });

    let chatCliCalls = 0;
    const chatPipeline = new AiChatPipeline({
      db,
      cliRunner: async () => {
        chatCliCalls += 1;
        executionOrder.push('chat:start');
        executionOrder.push('chat:end');
        return {
          stdout: JSON.stringify({
            replyText: '자동 코칭이 꺼져 있어도 채팅에는 바로 답변해 드려요.',
            proposals: [],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      },
      now: () => new Date('2026-12-29T11:00:05.000Z'),
    });

    const queue = new AiRunQueue({
      db,
      pipeline: aiPipeline,
      chatPipeline,
      chatDebounceMs: 25,
    });

    // Start manual coaching run first so it holds the single-concurrency lock
    const coachingPromise = queue.startManualAsync('manual-test');
    await new Promise((r) => setTimeout(r, 10));

    // Incoming pending user chat message arrives while coaching run is active
    const incomingChatMsg: ChatMessage = {
      messageId: 'msg_queue_serial_1',
      role: 'user',
      text: '오늘 저녁 식단 추천해 주세요',
      createdAt: '2026-12-29T11:00:01.000Z',
      status: 'pending',
    };
    const incomingEvent: StoredSyncEvent = {
      serverSeq: 10,
      eventId: 'evt_chat_in_10',
      deviceId: 'mobile-1',
      entityType: 'chat_message',
      entityKey: incomingChatMsg.messageId,
      payload: incomingChatMsg as unknown as Record<string, unknown>,
      deleted: false,
      clientUpdatedAt: incomingChatMsg.createdAt,
      receivedAt: incomingChatMsg.createdAt,
    };
    db.applyPulledEvents([incomingEvent]);
    queue.onIncomingEvents([incomingEvent]);

    // Wait past short chat debounce while coaching is still running
    await new Promise((r) => setTimeout(r, 50));
    expect(executionOrder).toEqual(['coaching:start']);

    // Release coaching run -> chat task automatically runs right after
    releaseCoaching!();
    await coachingPromise;
    await new Promise((r) => setTimeout(r, 40));
    await queue.waitForIdle();

    expect(executionOrder).toEqual([
      'coaching:start',
      'coaching:end',
      'chat:start',
      'chat:end',
    ]);
    expect(chatCliCalls).toBe(1);
    expect(db.hasRepliedToChatMessage(incomingChatMsg.messageId)).toBe(true);

    // Re-delivering the same event does NOT trigger a duplicate reply
    queue.onIncomingEvents([incomingEvent]);
    await new Promise((r) => setTimeout(r, 50));
    await queue.waitForIdle();
    expect(chatCliCalls).toBe(1);

    await queue.stopAndWait();
    await expect(queue.runManual('after-stop')).rejects.toThrow(/stopped/i);
    await expect(queue.startManualAsync('after-stop')).rejects.toThrow(
      /stopped/i,
    );
    db.close();
  });

  it('enforces ISO timestamp patterns in HUB_CHAT_AI_OUTPUT_JSON_SCHEMA, sanitizes before slicing in safety gate, and joins waiters for activeChatMessageId', async () => {
    // [L-1] Verify ISO timestamp pattern across all 5 v3 schemas in HUB_CHAT_AI_OUTPUT_JSON_SCHEMA
    const proposalsProp = HUB_CHAT_AI_OUTPUT_JSON_SCHEMA.properties as Record<
      string,
      { items?: { anyOf?: Array<{ properties?: Record<string, { properties?: Record<string, { pattern?: string }> }> }> } }
    >;
    const variants = proposalsProp.proposals?.items?.anyOf ?? [];
    const byPayloadKey = (key: string) =>
      variants.find((variant) => variant.properties && key in variant.properties)
        ?.properties?.[key]?.properties;

    expect(byPayloadKey('plan')?.generatedAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );
    expect(byPayloadKey('timeline')?.updatedAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );
    expect(byPayloadKey('profile')?.updatedAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );
    expect(byPayloadKey('schema')?.createdAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );
    expect(byPayloadKey('schema')?.updatedAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );
    expect(byPayloadKey('surface')?.updatedAt?.pattern).toBe(
      ISO_TIMESTAMP_PATTERN.source,
    );

    // [L-3] Long note and reason filled with middle dots sanitize cleanly BEFORE slicing without exceeding max length
    const risk = evaluateJointPainRisk14d([], '2026-12-29', {
      schemas: [
        {
          schemaId: 'shoulder_pain',
          version: 1,
          title: '어깨 통증',
          targetSurfaceId: 'checkin_form',
          createdBy: 'ai',
          createdAt: '2026-12-20T09:00:00.000Z',
          updatedAt: '2026-12-20T09:00:00.000Z',
          fields: [
            {
              key: 'shoulderPainNrs',
              label: '어깨 통증',
              type: 'nrs_0_10',
              safetyTag: 'joint_pain',
              bodyRegion: 'shoulders',
            },
          ],
        },
      ],
      records: [
        {
          recordId: 'dyn_am',
          schemaId: 'shoulder_pain',
          schemaVersion: 1,
          dateISO: '2026-12-29',
          recordedAt: '2026-12-29T08:00:00.000Z',
          values: { shoulderPainNrs: 7 },
        },
        {
          recordId: 'dyn_pm',
          schemaId: 'shoulder_pain',
          schemaVersion: 1,
          dateISO: '2026-12-29',
          recordedAt: '2026-12-29T18:00:00.000Z',
          values: { shoulderPainNrs: 2 },
        },
      ],
    });
    expect(risk.triggered).toBe(true);

    const dottedNote = '가\u00b7나'.repeat(95);
    const dottedReason = '운\u00b7동'.repeat(120);
    const gated = applyWorkoutProposalSafetyGate(
      {
        kind: 'workout_plan',
        proposalId: 'prop_sanitize_order',
        summary: '정제 순서 테스트',
        plan: {
          dateISO: '2026-12-29',
          revision: 1,
          title: '상체 테스트',
          focusSummary: '안전 게이트 테스트',
          estimatedMinutes: 40,
          safetyBadges: [],
          generatedBy: 'ai',
          generatedAt: '2026-12-29T09:00:00.000Z',
          reason: dottedReason,
          exercises: [
            {
              exerciseId: 'bench_1',
              name: '벤치프레스',
              muscleGroup: 'chest',
              sets: 3,
              repsRange: '8',
              targetRir: 2,
              suggestedWeightKg: 100,
              restSeconds: 120,
              note: dottedNote,
              alternatives: [],
            },
          ],
        },
      },
      risk,
    );
    expect(gated.triggered).toBe(true);
    expect(gated.proposal.plan.reason.length).toBeLessThanOrEqual(400);
    expect(gated.proposal.plan.reason).not.toContain('\u00b7');
    expect((gated.proposal.plan.exercises[0]?.note ?? '').length).toBeLessThanOrEqual(300);
    expect(gated.proposal.plan.exercises[0]?.note ?? '').not.toContain('\u00b7');

    // [L-4] Duplicate enqueueChatMessage while activeChatMessageId is running joins waiters without re-running CLI
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const userMsg: ChatMessage = {
      messageId: 'msg_join_active_1',
      role: 'user',
      text: '중복 호출 합류 테스트',
      createdAt: '2026-12-29T11:30:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    let cliInvocations = 0;
    let releaseChat!: () => void;
    let markStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const aiPipeline = new AiPipeline({ db });
    const chatPipeline = new AiChatPipeline({
      db,
      cliRunner: async () => {
        cliInvocations += 1;
        markStarted();
        await new Promise<void>((resolve) => {
          releaseChat = resolve;
        });
        return {
          stdout: JSON.stringify({
            replyText: '단일 실행 결과를 함께 받아요.',
            proposals: [],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 10,
        };
      },
      now: () => new Date('2026-12-29T11:30:05.000Z'),
    });

    const queue = new AiRunQueue({ db, pipeline: aiPipeline, chatPipeline });
    const firstPromise = queue.enqueueChatMessage(userMsg.messageId, {
      immediate: true,
    });
    await startedPromise;

    const secondPromise = queue.enqueueChatMessage(userMsg.messageId, {
      immediate: true,
    });
    releaseChat();

    const [firstResult, secondResult] = await Promise.all([
      firstPromise,
      secondPromise,
    ]);
    expect(cliInvocations).toBe(1);
    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect(secondResult.assistantMessage?.messageId).toBe(
      firstResult.assistantMessage?.messageId,
    );

    await queue.stopAndWait();
    db.close();
  });

  it('injects recent 14-day diet history + weight trend into chat and generateTodayPlans prompts, applies memoryUpdates, and tracks sanitized activitySteps', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    // Seed 2 daily_meal_timeline entries + 1 legacy diet_log + 2 body_checkin weights within 14d
    const tl1: DailyMealTimeline = {
      dateISO: '2026-12-27',
      revision: 1,
      targetCalories: 2200,
      targetCarbsG: 240,
      targetProteinG: 170,
      targetFatG: 60,
      slots: [
        {
          slotId: 's_b',
          timeHHMM: '08:00',
          label: '아침',
          items: [
            {
              name: '그릭요거트',
              amountText: '200g',
              calories: 400,
              carbsG: 40,
              proteinG: 30,
              fatG: 10,
            },
          ],
          status: 'completed',
        },
        {
          slotId: 's_l',
          timeHHMM: '12:30',
          label: '점심',
          items: [
            {
              name: '닭가슴살 도시락',
              amountText: '1식',
              calories: 650,
              carbsG: 70,
              proteinG: 55,
              fatG: 15,
            },
          ],
          status: 'skipped',
          adjustedBy: 'manual',
        },
        {
          slotId: 's_d',
          timeHHMM: '19:00',
          label: '저녁',
          items: [
            {
              name: '닭가슴살 도시락',
              amountText: '1식',
              calories: 750,
              carbsG: 80,
              proteinG: 65,
              fatG: 18,
            },
          ],
          status: 'adjusted',
          adjustedBy: 'ai',
        },
      ],
      updatedAt: '2026-12-27T20:00:00.000Z',
    };
    db.recordLocalEvent(
      {
        eventId: 'evt_tl_27',
        entityType: 'daily_meal_timeline',
        entityKey: '2026-12-27',
        payload: tl1 as unknown as Record<string, unknown>,
        clientUpdatedAt: '2026-12-27T20:00:00.000Z',
      },
      'client-1',
      '2026-12-27T20:00:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_diet_log_25',
        entityType: 'diet_log',
        entityKey: '2026-12-25',
        payload: {
          dateISO: '2026-12-25',
          planId: 'carb_low',
          meals: {
            lunch: {
              done: true,
              picks: {},
              custom: {
                name: '연어 포케',
                kcal: 620,
                carbG: 58,
                proteinG: 42,
                fatG: 20,
              },
            },
          },
        },
        clientUpdatedAt: '2026-12-25T13:00:00.000Z',
      },
      'client-1',
      '2026-12-25T13:00:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_bc_1',
        entityType: 'body_checkin',
        entityKey: '2026-12-20',
        payload: {
          dateISO: '2026-12-20',
          bodyCheckIn: { weightKg: 76.4 },
          jointPain: [],
          updatedAt: '2026-12-20T07:00:00.000Z',
        },
        clientUpdatedAt: '2026-12-20T07:00:00.000Z',
      },
      'client-1',
      '2026-12-20T07:00:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_bc_2',
        entityType: 'body_checkin',
        entityKey: '2026-12-28',
        payload: {
          dateISO: '2026-12-28',
          bodyCheckIn: { weightKg: 75.8 },
          jointPain: [],
          updatedAt: '2026-12-28T07:00:00.000Z',
        },
        clientUpdatedAt: '2026-12-28T07:00:00.000Z',
      },
      'client-1',
      '2026-12-28T07:00:00.000Z',
    );

    const userMsg: ChatMessage = {
      messageId: 'msg_diet_hist_1',
      role: 'user',
      text: '최근 식단 패턴 보고 내일 아침 식단 방향 알려줘. 참고로 우유는 소화가 잘 안 돼.',
      createdAt: '2026-12-29T08:00:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    let capturedPrompt = '';
    const chatPipeline = new AiChatPipeline({
      db,
      cliRunner: async (inv, opts) => {
        capturedPrompt = inv.stdinInput ?? '';
        // Simulate stream-json thinking line containing a secret that must be masked
        opts?.onStdoutLine?.(
          JSON.stringify({
            type: 'thinking',
            text: '14일 식단 분석 중 sk-secret12345678901234567890 \u00b7 확인',
          }),
        );
        return {
          stdout: JSON.stringify({
            replyText:
              '최근 14일 식단과 체중 -0.6kg 추세를 반영해 유당 없는 아침 구성을 추천드려요.',
            proposals: [],
            memoryUpdates: [
              {
                op: 'upsert',
                category: 'diet_habit',
                content: '우유 등 유당 식품은 소화가 불편해 피하는 편임',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 25,
        };
      },
      now: () => new Date('2026-12-29T08:01:00.000Z'),
    });

    const result = await chatPipeline.replyToUserMessage(userMsg.messageId, {
      dateISO: '2026-12-29',
    });

    expect(result.ok).toBe(true);
    // Verify 14-day diet history + weight trend were injected into prompt
    expect(capturedPrompt).toContain('recentDietHistory14d');
    expect(capturedPrompt).toContain('닭가슴살 도시락');
    expect(capturedPrompt).toContain('연어 포케');
    expect(capturedPrompt).toContain('-0.6kg');

    // Verify memoryUpdates applied to coach_memory
    const memories = db.listCoachMemories();
    expect(memories).toHaveLength(1);
    expect(memories[0]?.category).toBe('diet_habit');
    expect(memories[0]?.content).toContain('유당');

    // Verify activitySteps persisted on assistant message and secrets/punctuation sanitized
    const steps = result.assistantMessage?.activitySteps ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.some((s) => s.kind === 'context')).toBe(true);
    expect(steps.some((s) => s.kind === 'safety_gate')).toBe(true);
    expect(steps.some((s) => s.kind === 'memory')).toBe(true);
    const serializedSteps = JSON.stringify(steps);
    expect(serializedSteps).not.toContain('sk-secret12345678901234567890');
    expect(serializedSteps).not.toContain('\u00b7');

    const activeSnapshot = chatPipeline.getActiveChatActivity();
    expect(activeSnapshot?.status).toBe('done');
    expect(activeSnapshot?.steps.length).toBeGreaterThanOrEqual(4);

    db.close();
  });

  it('M1 (round 3): excludes upcoming-only daily_meal_timeline from 14-day adherence average and loggedDayCount', () => {
    const db = new HubDatabase({ dbPath: ':memory:' });

    // Yesterday: 100% completed (2000 / 2000 kcal, 160 / 160g protein)
    const yesterdayTimeline: DailyMealTimeline = {
      dateISO: '2026-12-28',
      revision: 1,
      targetCalories: 2000,
      targetCarbsG: 200,
      targetProteinG: 160,
      targetFatG: 60,
      slots: [
        {
          slotId: 'y_breakfast',
          timeHHMM: '08:00',
          label: '아침',
          items: [
            {
              name: '오트밀 그릭요거트',
              amountText: '1볼',
              calories: 1000,
              carbsG: 100,
              proteinG: 80,
              fatG: 30,
            },
          ],
          status: 'completed',
        },
        {
          slotId: 'y_dinner',
          timeHHMM: '19:00',
          label: '저녁',
          items: [
            {
              name: '소고기 현미밥',
              amountText: '1식',
              calories: 1000,
              carbsG: 100,
              proteinG: 80,
              fatG: 30,
            },
          ],
          status: 'completed',
        },
      ],
      updatedAt: '2026-12-28T20:00:00.000Z',
    };

    // Today 06:30 auto-generated: all slots are upcoming
    const todayUpcomingTimeline: DailyMealTimeline = {
      dateISO: '2026-12-29',
      revision: 1,
      targetCalories: 2000,
      targetCarbsG: 200,
      targetProteinG: 160,
      targetFatG: 60,
      slots: [
        {
          slotId: 't_breakfast',
          timeHHMM: '08:00',
          label: '아침',
          items: [
            {
              name: '계란 토스트',
              amountText: '1식',
              calories: 600,
              carbsG: 60,
              proteinG: 40,
              fatG: 20,
            },
          ],
          status: 'upcoming',
          adjustedBy: 'ai',
        },
        {
          slotId: 't_lunch',
          timeHHMM: '12:30',
          label: '점심',
          items: [
            {
              name: '닭가슴살 샐러드',
              amountText: '1식',
              calories: 700,
              carbsG: 70,
              proteinG: 60,
              fatG: 20,
            },
          ],
          status: 'upcoming',
          adjustedBy: 'ai',
        },
      ],
      updatedAt: '2026-12-29T06:30:00.000Z',
    };

    db.recordLocalEvent(
      {
        eventId: 'evt_tl_28_full',
        entityType: 'daily_meal_timeline',
        entityKey: '2026-12-28',
        payload: yesterdayTimeline as unknown as Record<string, unknown>,
        clientUpdatedAt: '2026-12-28T20:00:00.000Z',
      },
      'client-1',
      '2026-12-28T20:00:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_tl_29_upcoming',
        entityType: 'daily_meal_timeline',
        entityKey: '2026-12-29',
        payload: todayUpcomingTimeline as unknown as Record<string, unknown>,
        clientUpdatedAt: '2026-12-29T06:30:00.000Z',
      },
      'client-1',
      '2026-12-29T06:30:00.000Z',
    );

    const history = buildRecentDietHistoryContext(db, '2026-12-29', 14);
    expect(history.loggedDayCount).toBe(1);
    expect(history.averageCaloriesAdherencePct).toBe(100);
    expect(history.averageProteinAdherencePct).toBe(100);
    expect(history.dailySummaries).toHaveLength(1);
    expect(history.dailySummaries[0]?.dateISO).toBe('2026-12-28');
    expect(history.slotPatterns.ai).toBe(0);

    db.close();
  });

  it('normalizes chat proposal revisions, timestamps, and duplicate proposalIds above existing Hub snapshots', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });

    // Seed existing meal timeline at revision 4 and an older assistant message with proposalId "prop_meal_dup"
    db.recordLocalEvent(
      {
        eventId: 'evt_seed_meal_r4',
        entityType: 'daily_meal_timeline',
        entityKey: '2026-12-29',
        payload: {
          dateISO: '2026-12-29',
          revision: 4,
          targetCalories: 2200,
          targetCarbsG: 230,
          targetProteinG: 160,
          targetFatG: 65,
          updatedAt: '2026-12-29T08:00:00.000Z',
          slots: [
            {
              slotId: 'breakfast',
              timeHHMM: '08:00',
              label: '아침',
              status: 'completed',
              items: [
                {
                  name: '현미밥',
                  amountText: '150g',
                  calories: 230,
                  carbsG: 50,
                  proteinG: 5,
                  fatG: 1,
                },
              ],
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T08:00:00.000Z',
      },
      'client-1',
      '2026-12-29T08:00:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_prev_assistant',
        entityType: 'chat_message',
        entityKey: 'msg_ai_prev_dup',
        payload: {
          messageId: 'msg_ai_prev_dup',
          role: 'assistant',
          text: '이전 제안이에요.',
          createdAt: '2026-12-29T07:55:00.000Z',
          status: 'completed',
          proposals: [
            {
              kind: 'meal_timeline',
              proposalId: 'prop_meal_dup',
              summary: '이전 식단 제안',
              timeline: {
                dateISO: '2026-12-29',
                revision: 3,
                targetCalories: 2200,
                targetCarbsG: 230,
                targetProteinG: 160,
                targetFatG: 65,
                updatedAt: '2026-12-29T07:55:00.000Z',
                slots: [],
              },
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T07:55:00.000Z',
      },
      'hub-1',
      '2026-12-29T07:55:00.000Z',
    );

    const userMsg: ChatMessage = {
      messageId: 'msg_user_norm_1',
      role: 'user',
      text: '저녁만 귀리 오트밀로 바꿔줘',
      createdAt: '2026-12-29T08:05:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    const chatPipeline = new AiChatPipeline({
      db,
      now: () => new Date('2026-12-29T08:06:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          replyText: '저녁만 귀리 오트밀로 바꾼 새 식단표예요.',
          proposals: [
            {
              kind: 'meal_timeline',
              proposalId: 'prop_meal_dup',
              summary: '저녁 귀리 대체 제안',
              timeline: {
                dateISO: '2026-12-29',
                revision: 2,
                targetCalories: 2180,
                targetCarbsG: 220,
                targetProteinG: 160,
                targetFatG: 62,
                updatedAt: '2026-12-29T07:50:00.000Z',
                slots: [
                  {
                    slotId: 'dinner',
                    timeHHMM: '21:00',
                    label: '저녁',
                    status: 'upcoming',
                    items: [
                      {
                        name: '귀리 오트밀',
                        amountText: '50g',
                        calories: 190,
                        carbsG: 34,
                        proteinG: 7,
                        fatG: 3,
                      },
                    ],
                  },
                ],
              },
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 12,
      }),
    });

    const result = await chatPipeline.replyToUserMessage(userMsg.messageId, {
      dateISO: '2026-12-29',
    });
    expect(result.ok).toBe(true);
    const prop = result.assistantMessage?.proposals?.[0];
    expect(prop?.kind).toBe('meal_timeline');
    if (prop?.kind === 'meal_timeline') {
      expect(prop.proposalId).not.toBe('prop_meal_dup');
      expect(prop.proposalId.startsWith('prop_meal_dup_')).toBe(true);
      expect(prop.timeline.revision).toBe(5);
      expect(Date.parse(prop.timeline.updatedAt)).toBeGreaterThan(
        Date.parse('2026-12-29T08:00:00.000Z'),
      );
    }

    // H3: also normalizes stale timestamps even without an existing snapshot and deduplicates cycleHistory proposalIds
    db.recordLocalEvent(
      {
        eventId: 'evt_profile_cycle_hist',
        entityType: 'profile_snapshot',
        entityKey: 'current',
        payload: {
          cycleHistory: [
            {
              id: 'cyc_old_1',
              phase: 'cut_retention',
              startDateISO: '2026-11-01',
              endDateISO: '2026-12-01',
              plannedWeeks: 4,
              completedWeeks: 4,
              startedBy: 'ai_proposal',
              proposalId: 'cycle_prop_reused',
              reason: '이전 사이클',
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T07:00:00.000Z',
      },
      'client-1',
      '2026-12-29T07:00:00.000Z',
    );

    const userMsg2: ChatMessage = {
      messageId: 'msg_user_norm_2',
      role: 'user',
      text: '새 식단 목표와 다음 사이클 방향 제안해줘',
      createdAt: '2026-12-29T08:10:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg2);

    const chatPipeline2 = new AiChatPipeline({
      db,
      now: () => new Date('2026-12-29T08:11:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          replyText: '새 식단 목표와 사이클 방향을 준비했어요.',
          proposals: [
            {
              kind: 'diet_profile',
              proposalId: 'prop_diet_fresh_1',
              summary: '신규 식단 목표',
              profile: {
                goalSummary: '유지 및 근비대',
                dailyCalories: 2350,
                carbsG: 260,
                proteinG: 165,
                fatG: 65,
                preferredFoods: ['현미밥'],
                avoidedFoods: [],
                mealTimes: ['08:00', '12:30', '19:30'],
                updatedAt: '2025-01-01T00:00:00.000Z', // Stale LLM timestamp with NO existing diet_profile snapshot
              },
            },
            {
              kind: 'cycle_direction',
              proposalId: 'prop_cycle_card_1',
              summary: '근비대 사이클 제안',
              proposal: {
                proposalId: 'cycle_prop_reused', // Collides with profile_snapshot.cycleHistory!
                createdAt: '2026-12-29T08:11:00.000Z',
                recommendedPhase: 'hypertrophy',
                plannedWeeks: 5,
                title: '근비대 5주 블록',
                rationaleMetrics: ['회복 양호'],
                weeklyAdjustments: {
                  repRange: '8~12회',
                  rirTarget: 'RIR 2',
                  volumeBand: '주 12~16세트',
                  hiitPerWeek: '주 1회',
                  dietAlignment: '2350 kcal 유지',
                },
                alternatives: [],
                expiresAt: '2027-01-05',
              },
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
    });

    const result2 = await chatPipeline2.replyToUserMessage(userMsg2.messageId, {
      dateISO: '2026-12-29',
    });
    expect(result2.ok).toBe(true);
    const dietProp = result2.assistantMessage?.proposals?.[0];
    const cycleProp = result2.assistantMessage?.proposals?.[1];
    expect(dietProp?.kind).toBe('diet_profile');
    if (dietProp?.kind === 'diet_profile') {
      expect(Date.parse(dietProp.profile.updatedAt)).toBeGreaterThanOrEqual(
        Date.parse('2026-12-29T08:11:00.000Z'),
      );
    }
    expect(cycleProp?.kind).toBe('cycle_direction');
    if (cycleProp?.kind === 'cycle_direction') {
      expect(cycleProp.proposal.proposalId).not.toBe('cycle_prop_reused');
      expect(
        cycleProp.proposal.proposalId.startsWith('cycle_prop_reused_'),
      ).toBe(true);
    }

    db.close();
  });

  it('supports 7th proposal kind workout_log_completion in HUB_CHAT_AI_OUTPUT_JSON_SCHEMA, prompt guidance, monotonic normalization, non-mutating safety gate, and next-turn workout context', async () => {
    // 1. Verify JSON schema includes all 7 proposal variants including workout_log_completion
    const proposalsProp = HUB_CHAT_AI_OUTPUT_JSON_SCHEMA.properties as Record<
      string,
      {
        items?: {
          anyOf?: Array<{
            additionalProperties?: boolean;
            properties?: Record<
              string,
              {
                enum?: string[];
                additionalProperties?: boolean;
                properties?: Record<
                  string,
                  {
                    pattern?: string;
                    items?: {
                      additionalProperties?: boolean;
                      properties?: Record<string, { pattern?: string }>;
                    };
                  }
                >;
              }
            >;
          }>;
        };
      }
    >;
    const variants = proposalsProp.proposals?.items?.anyOf ?? [];
    expect(variants).toHaveLength(7);

    const completionVariant = variants.find((v) =>
      v.properties?.kind?.enum?.includes('workout_log_completion'),
    );
    expect(completionVariant).toBeDefined();
    expect(completionVariant?.additionalProperties).toBe(false);
    expect(completionVariant?.properties?.completion?.additionalProperties).toBe(
      false,
    );
    expect(
      completionVariant?.properties?.completion?.properties?.updatedAt?.pattern,
    ).toBe(ISO_TIMESTAMP_PATTERN.source);

    // 2. Seed existing workout_session + joint pain risk (NRS 7) + existing proposalId
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    db.recordLocalEvent(
      {
        eventId: 'evt_existing_workout_1',
        entityType: 'workout_session',
        entityKey: 'pt_prev_1',
        payload: {
          id: 'pt_prev_1',
          dateISO: '2026-12-29',
          dayKey: 'tue',
          cycleWeek: 2,
          title: '오전 세션',
          updatedAt: '2026-12-29T10:30:00.000Z',
          exercises: [
            {
              exerciseId: 'pullup',
              exerciseName: '풀업',
              role: 'accessory',
              usedAlternative: false,
              sets: [
                {
                  setNumber: 1,
                  weightKg: 0,
                  actualReps: 10,
                  rir: 2,
                  completed: true,
                },
              ],
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T10:30:00.000Z',
      },
      'client-1',
      '2026-12-29T10:30:00.000Z',
    );
    db.recordLocalEvent(
      {
        eventId: 'evt_pain_shoulder_1',
        entityType: 'body_checkin',
        entityKey: '2026-12-29',
        payload: {
          dateISO: '2026-12-29',
          updatedAt: '2026-12-29T07:00:00.000Z',
          jointPain: [{ area: 'shoulder', score: 7 }],
        },
        clientUpdatedAt: '2026-12-29T07:00:00.000Z',
      },
      'client-1',
      '2026-12-29T07:00:00.000Z',
    );

    // Existing assistant message with colliding proposalId
    db.recordLocalEvent(
      {
        eventId: 'evt_prev_prop_msg',
        entityType: 'chat_message',
        entityKey: 'msg_ai_prev_pt',
        payload: {
          messageId: 'msg_ai_prev_pt',
          role: 'assistant',
          text: '이전 응답',
          createdAt: '2026-12-29T09:00:00.000Z',
          status: 'completed',
          proposals: [
            {
              kind: 'workout_log_completion',
              proposalId: 'prop_pt_dup',
              summary: '이전 완료 제안',
              completion: {
                dateISO: '2026-12-28',
                title: '이전 PT',
                sessionKind: 'pt',
                mergeMode: 'replace',
                exercises: [
                  {
                    exerciseId: 'cable_row',
                    name: '케이블 로우',
                    muscleGroup: 'back',
                    sets: [{ setNumber: 1, weightKg: 35, reps: 12 }],
                  },
                ],
                updatedAt: '2026-12-28T11:00:00.000Z',
              },
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T09:00:00.000Z',
      },
      'hub-primary',
      '2026-12-29T09:00:00.000Z',
    );

    const userMsg: ChatMessage = {
      messageId: 'msg_user_pt_log',
      role: 'user',
      text: '방금 등 PT 끝냈어. 스트레이트 암 풀다운 20kg 20회, 25kg 10회, 30kg 10회, 35kg 10회 2세트 완료 반영해줘.',
      createdAt: '2026-12-29T10:20:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsg);

    let capturedPrompt = '';
    const chatPipeline = new AiChatPipeline({
      db,
      now: () => new Date('2026-12-29T10:25:00.000Z'),
      cliRunner: async (inv) => {
        capturedPrompt = inv.stdinInput ?? '';
        return {
          stdout: JSON.stringify({
            replyText: '등 PT 5종목 19세트를 완료 기록 카드로 정리했어요.',
            proposals: [
              {
                kind: 'workout_log_completion',
                proposalId: 'prop_pt_dup', // Intentionally collides with earlier message
                summary: '등 PT 5종목 19세트 완료 기록을 오늘 운동에 반영해요.',
                completion: {
                  dateISO: '2026-12-29',
                  title: '등 PT 완료 기록',
                  sessionKind: 'pt',
                  mergeMode: 'replace',
                  durationMinutes: 60,
                  overallNotes: '견갑 하강과 지면 지지 집중',
                  exercises: [
                    {
                      exerciseId: 'straight_arm_pulldown',
                      name: '스트레이트 암 풀다운',
                      muscleGroup: 'back',
                      note: '팔 진행 방향 발 같이 누르기',
                      sets: [
                        { setNumber: 1, weightKg: 20, reps: 20 },
                        { setNumber: 2, weightKg: 25, reps: 10 },
                        { setNumber: 3, weightKg: 30, reps: 10 },
                        { setNumber: 4, weightKg: 35, reps: 10 },
                        { setNumber: 5, weightKg: 35, reps: 10 },
                      ],
                    },
                    {
                      exerciseId: 'lat_pulldown',
                      name: '랫 풀다운',
                      muscleGroup: 'back',
                      sets: [
                        { setNumber: 1, weightKg: 40, reps: 12 },
                        { setNumber: 2, weightKg: 45, reps: 10 },
                        { setNumber: 3, weightKg: 50, reps: 10 },
                        { setNumber: 4, weightKg: 50, reps: 10 },
                      ],
                    },
                    {
                      exerciseId: 'seated_cable_row',
                      name: '시티드 케이블 로우',
                      muscleGroup: 'back',
                      sets: [
                        { setNumber: 1, weightKg: 45, reps: 12 },
                        { setNumber: 2, weightKg: 50, reps: 10 },
                        { setNumber: 3, weightKg: 55, reps: 10 },
                        { setNumber: 4, weightKg: 55, reps: 10 },
                      ],
                    },
                    {
                      exerciseId: 'one_arm_db_row',
                      name: '원암 덤벨 로우',
                      muscleGroup: 'back',
                      sets: [
                        { setNumber: 1, weightKg: 22, reps: 10 },
                        { setNumber: 2, weightKg: 24, reps: 10 },
                        { setNumber: 3, weightKg: 24, reps: 10 },
                      ],
                    },
                    {
                      exerciseId: 'assisted_pullup',
                      name: '어시스트 풀업',
                      muscleGroup: 'back',
                      sets: [
                        { setNumber: 1, weightKg: 0, reps: 12 },
                        { setNumber: 2, weightKg: 0, reps: 10 },
                        { setNumber: 3, weightKg: 0, reps: 10 },
                      ],
                    },
                  ],
                  updatedAt: '2026-12-29T10:00:00.000Z', // Older than existing 10:30Z workout_session
                },
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 12,
        };
      },
    });

    const result = await chatPipeline.replyToUserMessage(userMsg.messageId, {
      dateISO: '2026-12-29',
    });
    expect(result.ok).toBe(true);
    expect(result.safetyTriggered).toBe(true);
    expect(result.removedSuggestedWeights).toBe(0);
    // Prompt explains workout_log_completion vs workout_plan clearly
    expect(capturedPrompt).toContain('workout_log_completion');
    expect(capturedPrompt).toContain('mergeMode');
    // Safety notice prepended to replyText without mutating completed workout weights
    expect(result.assistantMessage?.text).toContain('안전 안내(자동 적용)');

    const normalized = result.assistantMessage?.proposals?.[0];
    expect(normalized?.kind).toBe('workout_log_completion');
    if (normalized?.kind === 'workout_log_completion') {
      // Deduplicated proposalId
      expect(normalized.proposalId).not.toBe('prop_pt_dup');
      expect(normalized.proposalId.startsWith('prop_pt_dup_')).toBe(true);
      // Monotonic updatedAt strictly above existing 10:30Z snapshot
      expect(Date.parse(normalized.completion.updatedAt)).toBeGreaterThan(
        Date.parse('2026-12-29T10:30:00.000Z'),
      );
      // Completed weights/sets preserved intact despite joint pain safety gate
      expect(normalized.completion.exercises).toHaveLength(5);
      const totalSets = normalized.completion.exercises.reduce(
        (sum, ex) => sum + ex.sets.length,
        0,
      );
      expect(totalSets).toBe(19);
      expect(normalized.completion.exercises[0]?.sets[4]?.weightKg).toBe(35);
    }

    // 3. After applying the PT workout_session to Hub DB, next chat context reads all 5 exercises & 19 sets
    db.recordLocalEvent(
      {
        eventId: 'evt_applied_pt_5ex',
        entityType: 'workout_session',
        entityKey: 'pt_workout_20261229_applied',
        payload: {
          id: 'pt_workout_20261229_applied',
          dateISO: '2026-12-29',
          dayKey: 'tue',
          cycleWeek: 2,
          title: '등 PT 완료 기록',
          sessionKind: 'pt',
          updatedAt: '2026-12-29T10:31:00.000Z',
          exercises: [
            {
              exerciseId: 'straight_arm_pulldown',
              exerciseName: '스트레이트 암 풀다운',
              role: 'accessory',
              muscleGroup: 'back',
              usedAlternative: false,
              sets: Array.from({ length: 5 }, (_, idx) => ({
                setNumber: idx + 1,
                weightKg: 20 + idx * 5,
                actualReps: 10,
                rir: 2,
                completed: true,
              })),
            },
          ],
        },
        clientUpdatedAt: '2026-12-29T10:31:00.000Z',
      },
      'hub-primary',
      '2026-12-29T10:31:00.000Z',
    );
    const nextBundle = buildChatContextBundle(
      db,
      '2026-12-29',
      '2026-12-29T11:00:00.000Z',
    );
    expect(
      nextBundle.recentWorkouts.some(
        (w) => w.id === 'pt_workout_20261229_applied' && w.title === '등 PT 완료 기록',
      ),
    ).toBe(true);

    // 4. [L2] normalizeChatProposalsForReply considers both deleted tombstones and max(payload.updatedAt, snap.updatedAt)
    db.recordLocalEvent(
      {
        eventId: 'evt_tombstone_workout_later',
        entityType: 'workout_session',
        entityKey: 'pt_workout_20261229_applied',
        payload: null,
        deleted: true,
        clientUpdatedAt: '2026-12-29T12:00:00.000Z',
      },
      'hub-primary',
      '2026-12-29T12:00:00.000Z',
    );

    const userMsgAfterTombstone: ChatMessage = {
      messageId: 'msg_user_after_tombstone',
      role: 'user',
      text: '등 PT 기록 다시 반영해줘',
      createdAt: '2026-12-29T11:50:00.000Z',
      status: 'pending',
    };
    recordUserChatMessage(db, userMsgAfterTombstone);

    const chatPipelineAfterTombstone = new AiChatPipeline({
      db,
      now: () => new Date('2026-12-29T11:55:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          replyText: '등 PT 기록을 다시 정리했어요.',
          proposals: [
            {
              kind: 'workout_log_completion',
              proposalId: 'prop_after_tombstone',
              summary: '등 PT 재반영',
              completion: {
                dateISO: '2026-12-29',
                title: '등 PT 완료 기록',
                sessionKind: 'pt',
                mergeMode: 'replace',
                exercises: [
                  {
                    exerciseId: 'lat_pulldown',
                    name: '랫 풀다운',
                    muscleGroup: 'back',
                    sets: [{ setNumber: 1, weightKg: 45, reps: 10 }],
                  },
                ],
                updatedAt: '2026-12-29T11:40:00.000Z',
              },
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
    });

    const afterTombstoneRes = await chatPipelineAfterTombstone.replyToUserMessage(
      userMsgAfterTombstone.messageId,
      { dateISO: '2026-12-29' },
    );
    expect(afterTombstoneRes.ok).toBe(true);
    const reissued = afterTombstoneRes.assistantMessage?.proposals?.[0];
    expect(reissued?.kind).toBe('workout_log_completion');
    if (reissued?.kind === 'workout_log_completion') {
      expect(Date.parse(reissued.completion.updatedAt)).toBeGreaterThan(
        Date.parse('2026-12-29T12:00:00.000Z'),
      );
    }

    db.close();
  });
});

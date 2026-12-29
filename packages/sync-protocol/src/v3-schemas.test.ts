import { describe, expect, it } from 'vitest';
import {
  A2UI_ACTION_TYPES,
  A2UI_COMPONENT_TYPES,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  A2UISurfaceSchema,
  AiActivityStepSchema,
  ChatMessageSchema,
  ChatProposalSchema,
  ChatSessionSummarySchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  DietProfileSchema,
  DynamicFormSchemaDefSchema,
  DynamicRecordSchema,
  WorkoutLogCompletionSchema,
  WorkoutSessionSyncSchema,
  canRoleWriteEntity,
  type A2UINode,
} from './index';

const NOW_ISO = '2026-12-28T09:00:00.000Z';

describe('v3 sync entity ownership', () => {
  it('allows hub and client writes for v3 entities while keeping ai_plan and ai_coach hub-only', () => {
    const v3Entities = [
      'chat_message',
      'daily_workout_plan',
      'daily_meal_timeline',
      'diet_profile',
      'a2ui_surface',
      'dynamic_form_schema',
      'dynamic_record',
      'coach_memory',
      'chat_session_summary',
    ] as const;

    for (const entityType of v3Entities) {
      expect(canRoleWriteEntity('hub', entityType)).toBe(true);
      expect(canRoleWriteEntity('client', entityType)).toBe(true);
    }

    expect(canRoleWriteEntity('client', 'ai_plan')).toBe(false);
    expect(canRoleWriteEntity('client', 'ai_coach')).toBe(false);
    expect(canRoleWriteEntity('hub', 'ai_plan')).toBe(true);
    expect(canRoleWriteEntity('hub', 'ai_coach')).toBe(true);
  });
});

describe('DynamicFormSchemaDefSchema & DynamicRecordSchema', () => {
  const validFormSchema = {
    schemaId: 'shoulder_pain_checkin',
    version: 1,
    title: '어깨 통증 체크인',
    description: '운동 전 어깨 상태를 빠르게 기록해요',
    targetSurfaceId: 'checkin_form' as const,
    createdBy: 'ai' as const,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    fields: [
      {
        key: 'shoulderPainNrs',
        label: '어깨 통증 NRS',
        type: 'nrs_0_10' as const,
        required: true,
        safetyTag: 'joint_pain' as const,
        bodyRegion: 'shoulder',
      },
      {
        key: 'sleepHours',
        label: '수면 시간',
        type: 'number' as const,
        unit: '시간',
        min: 0,
        max: 16,
        step: 0.5,
        safetyTag: 'sleep' as const,
      },
      {
        key: 'conditionMood',
        label: '컨디션 상태',
        type: 'enum' as const,
        options: [
          { value: 'fresh', label: '가뿐해요' },
          { value: 'tired', label: '조금 피곤해요' },
        ],
      },
    ],
  };

  it('validates a well-formed dynamic form schema and enforces field count and identifier rules', () => {
    expect(DynamicFormSchemaDefSchema.parse(validFormSchema).schemaId).toBe(
      'shoulder_pain_checkin',
    );

    expect(
      DynamicFormSchemaDefSchema.safeParse({
        ...validFormSchema,
        schemaId: 'Invalid_ID',
      }).success,
    ).toBe(false);

    expect(
      DynamicFormSchemaDefSchema.safeParse({
        ...validFormSchema,
        fields: [
          ...validFormSchema.fields,
          {
            key: 'shoulderPainNrs',
            label: '중복 키',
            type: 'number',
          },
        ],
      }).success,
    ).toBe(false);

    const tooManyFields = Array.from({ length: 21 }, (_, idx) => ({
      key: `field_${idx}`,
      label: `항목 ${idx}`,
      type: 'number' as const,
    }));
    expect(
      DynamicFormSchemaDefSchema.safeParse({
        ...validFormSchema,
        fields: tooManyFields,
      }).success,
    ).toBe(false);

    expect(
      DynamicFormSchemaDefSchema.safeParse({
        ...validFormSchema,
        fields: [
          {
            key: 'constructor',
            label: '오염 키',
            type: 'text',
          },
        ],
      }).success,
    ).toBe(false);

    // Rejects secret-like field keys up front (round-2 L-1)
    for (const secretKey of ['deviceToken', 'pat', 'bootstrapSecret', 'apiKey']) {
      expect(
        DynamicFormSchemaDefSchema.safeParse({
          ...validFormSchema,
          fields: [
            {
              key: secretKey,
              label: '비밀 필드',
              type: 'text',
            },
          ],
        }).success,
      ).toBe(false);
    }
  });

  it('validates DynamicRecordSchema and blocks prototype pollution keys and secrets', () => {
    const validRecord = {
      schemaId: 'shoulder_pain_checkin',
      schemaVersion: 1,
      dateISO: '2026-12-28',
      recordedAt: NOW_ISO,
      values: {
        shoulderPainNrs: 4,
        sleepHours: 7.5,
        conditionMood: 'fresh',
        tags: ['stretch', 'ice'],
        fasted: true,
      },
      note: '워밍업 후 통증 감소',
    };

    expect(DynamicRecordSchema.parse(validRecord).values.shoulderPainNrs).toBe(4);

    const parsedProtoPayload = JSON.parse(
      '{"__proto__": {"polluted": true}, "shoulderPainNrs": 4}',
    ) as Record<string, unknown>;
    expect(
      DynamicRecordSchema.safeParse({
        ...validRecord,
        values: parsedProtoPayload,
      }).success,
    ).toBe(false);

    expect(
      DynamicRecordSchema.safeParse({
        ...validRecord,
        values: { constructor: 'bad', prototype: 'bad' },
      }).success,
    ).toBe(false);

    expect(
      DynamicRecordSchema.safeParse({
        ...validRecord,
        note: 'github_pat_11ABCDEF0123456789_secretValue999',
      }).success,
    ).toBe(false);
  });
});

describe('A2UISurfaceSchema', () => {
  it('exposes exactly 18 whitelisted component types and 7 action types', () => {
    expect(A2UI_COMPONENT_TYPES).toHaveLength(18);
    expect(A2UI_ACTION_TYPES).toHaveLength(7);
    expect(A2UI_MAX_DEPTH).toBe(4);
    expect(A2UI_MAX_NODES).toBe(40);
  });

  it('accepts a valid surface up to depth 4 and rejects depth 5', () => {
    const depth4Node: A2UINode = {
      id: 'd1',
      type: 'SectionCard',
      props: { title: '오늘 상태' },
      children: [
        {
          id: 'd2',
          type: 'Stack',
          children: [
            {
              id: 'd3',
              type: 'Grid2Col',
              children: [
                {
                  id: 'd4',
                  type: 'HeroMetric',
                  props: { label: '체중', value: '75.2', unit: 'kg' },
                },
              ],
            },
          ],
        },
      ],
    };

    const validSurface = {
      surfaceId: 'today_top' as const,
      revision: 1,
      title: '오늘의 요약',
      createdBy: 'ai' as const,
      updatedAt: NOW_ISO,
      nodes: [depth4Node],
    };

    expect(A2UISurfaceSchema.safeParse(validSurface).success).toBe(true);

    const depth5Node: A2UINode = {
      id: 'd1',
      type: 'SectionCard',
      children: [
        {
          id: 'd2',
          type: 'Stack',
          children: [
            {
              id: 'd3',
              type: 'Grid2Col',
              children: [
                {
                  id: 'd4',
                  type: 'Collapsible',
                  children: [
                    {
                      id: 'd5',
                      type: 'NoteText',
                      props: { text: '깊이 초과' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(
      A2UISurfaceSchema.safeParse({
        ...validSurface,
        nodes: [depth5Node],
      }).success,
    ).toBe(false);
  });

  it('rejects surfaces exceeding 40 total nodes, unknown component types, or unwhitelisted actions', () => {
    const fortyOneNodes: A2UINode[] = Array.from({ length: 41 }, (_, idx) => ({
      id: `n_${idx}`,
      type: 'NoteText',
      props: { text: `메모 ${idx}` },
    }));

    expect(
      A2UISurfaceSchema.safeParse({
        surfaceId: 'coach_inline',
        revision: 1,
        createdBy: 'ai',
        updatedAt: NOW_ISO,
        nodes: fortyOneNodes,
      }).success,
    ).toBe(false);

    expect(
      A2UISurfaceSchema.safeParse({
        surfaceId: 'coach_inline',
        revision: 1,
        createdBy: 'ai',
        updatedAt: NOW_ISO,
        nodes: [{ id: 'bad', type: 'RawHtmlScript', props: {} }],
      }).success,
    ).toBe(false);

    expect(
      A2UISurfaceSchema.safeParse({
        surfaceId: 'coach_inline',
        revision: 1,
        createdBy: 'ai',
        updatedAt: NOW_ISO,
        nodes: [
          {
            id: 'act',
            type: 'IntentActionButton',
            props: { label: '위험 액션', action: 'run_shell_command' },
          },
        ],
      }).success,
    ).toBe(false);

    const protoProps = JSON.parse('{"__proto__": {"evil": 1}}') as Record<
      string,
      unknown
    >;
    expect(
      A2UISurfaceSchema.safeParse({
        surfaceId: 'coach_inline',
        revision: 1,
        createdBy: 'ai',
        updatedAt: NOW_ISO,
        nodes: [{ id: 'proto', type: 'NoteText', props: protoProps }],
      }).success,
    ).toBe(false);

    // Rejects prototype/reserved node ids and input fieldKeys (round-2 H-1)
    for (const badId of ['__proto__', 'constructor', 'prototype', '_form']) {
      expect(
        A2UISurfaceSchema.safeParse({
          surfaceId: 'checkin_form',
          revision: 1,
          createdBy: 'ai',
          updatedAt: NOW_ISO,
          nodes: [{ id: badId, type: 'NoteText', props: { text: '테스트' } }],
        }).success,
      ).toBe(false);
    }

    for (const badFieldKey of ['__proto__', 'constructor', 'prototype', '_form', 'deviceToken']) {
      expect(
        A2UISurfaceSchema.safeParse({
          surfaceId: 'checkin_form',
          revision: 1,
          createdBy: 'ai',
          updatedAt: NOW_ISO,
          nodes: [
            {
              id: 'input_node',
              type: 'NumberStepper',
              props: { fieldKey: badFieldKey, label: '위험 입력' },
            },
          ],
        }).success,
      ).toBe(false);
    }
  });
});

describe('DailyWorkoutPlanSchema, DailyMealTimelineSchema, DietProfileSchema, ChatMessageSchema', () => {
  it('validates workout plan, meal timeline, diet profile, and chat message with discriminated proposals', () => {
    const plan = DailyWorkoutPlanSchema.parse({
      dateISO: '2026-12-28',
      revision: 1,
      title: '상체 푸시 중심 세션',
      focusSummary: '어깨 부담을 줄인 중량 유지 루틴',
      estimatedMinutes: 55,
      cyclePhase: 'hypertrophy',
      safetyBadges: ['어깨 보호 모드'],
      generatedBy: 'ai',
      generatedAt: NOW_ISO,
      reason: '최근 어깨 피로 누적을 반영해 인클라인 각도를 낮췄어요',
      exercises: [
        {
          exerciseId: 'db_bench_press',
          name: '덤벨 벤치프레스',
          muscleGroup: 'chest',
          sets: 4,
          repsRange: '8~10',
          targetRir: 2,
          suggestedWeightKg: 32,
          restSeconds: 120,
          note: '견갑 안정 유지',
          alternatives: ['머신 체스트 프레스'],
        },
      ],
    });
    expect(plan.exercises).toHaveLength(1);

    const timeline = DailyMealTimelineSchema.parse({
      dateISO: '2026-12-28',
      revision: 1,
      targetCalories: 2600,
      targetCarbsG: 310,
      targetProteinG: 185,
      targetFatG: 65,
      slots: [
        {
          slotId: 'breakfast',
          timeHHMM: '08:00',
          label: '아침',
          status: 'completed',
          items: [
            {
              name: '오트밀 + 단백질 쉐이크',
              amountText: '오트밀 80g, 웨이 1스쿱',
              calories: 480,
              carbsG: 56,
              proteinG: 34,
              fatG: 11,
            },
          ],
        },
      ],
      updatedAt: NOW_ISO,
      reason: '운동일 탄수화물 우선 배분',
    });
    expect(timeline.slots[0]?.timeHHMM).toBe('08:00');

    const profile = DietProfileSchema.parse({
      goalSummary: '린 매스업 유지',
      dailyCalories: 2600,
      carbsG: 310,
      proteinG: 185,
      fatG: 65,
      preferredFoods: ['닭가슴살', '현미밥', '그릭요거트'],
      avoidedFoods: ['튀김류'],
      mealTimes: ['08:00', '12:30', '16:30', '20:00'],
      updatedAt: NOW_ISO,
    });
    expect(profile.mealTimes).toHaveLength(4);

    const chat = ChatMessageSchema.parse({
      messageId: 'msg-1',
      role: 'assistant',
      text: '오늘 루틴과 식단 시간표를 업데이트했어요.',
      createdAt: NOW_ISO,
      status: 'completed',
      proposals: [
        {
          kind: 'workout_plan',
          proposalId: 'prop-w1',
          summary: '상체 푸시 루틴 제안',
          plan,
        },
        {
          kind: 'meal_timeline',
          proposalId: 'prop-m1',
          summary: '오늘 식단 시간표 제안',
          timeline,
        },
        {
          kind: 'diet_profile',
          proposalId: 'prop-d1',
          summary: '식단 프로필 조정',
          profile,
        },
      ],
    });
    expect(chat.proposals).toHaveLength(3);
  });

  it('rejects embedded secrets inside DailyWorkoutPlanSchema, DailyMealTimelineSchema, and DietProfileSchema', () => {
    const fakeSecret = 'github_pat_11ABCDEF0123456789_secretValue999';

    expect(
      DailyWorkoutPlanSchema.safeParse({
        dateISO: '2026-12-28',
        revision: 1,
        title: '상체 루틴',
        focusSummary: '집중',
        estimatedMinutes: 50,
        safetyBadges: [],
        generatedBy: 'ai',
        generatedAt: NOW_ISO,
        reason: `누출 테스트 ${fakeSecret}`,
        exercises: [],
      }).success,
    ).toBe(false);

    expect(
      DailyMealTimelineSchema.safeParse({
        dateISO: '2026-12-28',
        revision: 1,
        targetCalories: 2400,
        targetCarbsG: 280,
        targetProteinG: 170,
        targetFatG: 65,
        slots: [],
        updatedAt: NOW_ISO,
        reason: `토큰 ${fakeSecret}`,
      }).success,
    ).toBe(false);

    expect(
      DietProfileSchema.safeParse({
        goalSummary: '유지',
        dailyCalories: 2400,
        carbsG: 280,
        proteinG: 170,
        fatG: 65,
        preferredFoods: [],
        avoidedFoods: [],
        mealTimes: [],
        notes: `비밀키 ${fakeSecret}`,
        updatedAt: NOW_ISO,
      }).success,
    ).toBe(false);
  });
});

describe('CoachMemoryItemSchema, ChatSessionSummarySchema & AiActivityStepSchema', () => {
  it('validates coach_memory and rejects secrets, prototype keys, and overly long content', () => {
    const valid = CoachMemoryItemSchema.parse({
      memoryId: 'mem_1',
      category: 'diet_habit',
      content: '평일 점심은 닭가슴살 도시락을 선호하고 야식은 피함',
      source: 'ai',
      pinned: true,
      updatedAt: NOW_ISO,
    });
    expect(valid.memoryId).toBe('mem_1');

    expect(
      CoachMemoryItemSchema.safeParse({
        ...valid,
        memoryId: '__proto__',
      }).success,
    ).toBe(false);

    expect(
      CoachMemoryItemSchema.safeParse({
        ...valid,
        content: '토큰 github_pat_11ABCDEF0123456789_secretValue999',
      }).success,
    ).toBe(false);

    expect(
      CoachMemoryItemSchema.safeParse({
        ...valid,
        content: '가'.repeat(241),
      }).success,
    ).toBe(false);
  });

  it('validates chat_session_summary and enforces summaryId="current", max length, and secret/proto blocks', () => {
    const valid = ChatSessionSummarySchema.parse({
      summaryId: 'current',
      summaryText: '무릎 통증 NRS 3 이하로 관리하며 감량 식단 2150kcal 유지 중',
      coveredUntilMessageId: 'msg_10',
      coveredMessageCount: 10,
      compactedAt: NOW_ISO,
      updatedAt: NOW_ISO,
      compactionCount: 1,
    });
    expect(valid.compactionCount).toBe(1);

    expect(
      ChatSessionSummarySchema.safeParse({
        ...valid,
        summaryId: 'other',
      }).success,
    ).toBe(false);

    expect(
      ChatSessionSummarySchema.safeParse({
        ...valid,
        coveredUntilMessageId: 'constructor',
      }).success,
    ).toBe(false);

    expect(
      ChatSessionSummarySchema.safeParse({
        ...valid,
        summaryText: 'a'.repeat(1601),
      }).success,
    ).toBe(false);

    expect(
      ChatSessionSummarySchema.safeParse({
        ...valid,
        summaryText: '비밀키 sk-secret123456789012345678901234',
      }).success,
    ).toBe(false);
  });

  it('validates AiActivityStepSchema and ChatMessageSchema.activitySteps while blocking secrets', () => {
    const step = AiActivityStepSchema.parse({
      stepId: 'step_ctx',
      kind: 'context',
      label: '최근 14일 식단 이력 및 체중 추세 조회',
      detail: '식단 14일치, 코치 메모리 4건 반영',
      status: 'done',
      startedAt: NOW_ISO,
      finishedAt: '2026-12-28T09:00:01.200Z',
      durationMs: 1200,
    });
    expect(step.durationMs).toBe(1200);

    const msgWithSteps = ChatMessageSchema.parse({
      messageId: 'msg_ai_steps_1',
      role: 'assistant',
      text: '오늘 식단을 조정했어요.',
      createdAt: NOW_ISO,
      status: 'completed',
      activitySteps: [step],
    });
    expect(msgWithSteps.activitySteps).toHaveLength(1);

    expect(
      AiActivityStepSchema.safeParse({
        ...step,
        detail: '누출 github_pat_11ABCDEF0123456789_secretValue999',
      }).success,
    ).toBe(false);
  });

  it('M-1: blocks raw JSON.parse __proto__ keys before Zod stripping on CoachMemoryItemSchema, ChatSessionSummarySchema, and AiActivityStepSchema', () => {
    const protoMemory = JSON.parse(
      `{"__proto__":{"polluted":true},"memoryId":"mem_proto","category":"preference","content":"닭가슴살 선호","source":"user","pinned":false,"updatedAt":"${NOW_ISO}"}`,
    ) as unknown;
    expect(CoachMemoryItemSchema.safeParse(protoMemory).success).toBe(false);

    const protoSummary = JSON.parse(
      `{"__proto__":{"polluted":true},"summaryId":"current","summaryText":"요약","coveredUntilMessageId":"msg_1","coveredMessageCount":1,"compactedAt":"${NOW_ISO}","updatedAt":"${NOW_ISO}","compactionCount":1}`,
    ) as unknown;
    expect(ChatSessionSummarySchema.safeParse(protoSummary).success).toBe(false);

    const protoStep = JSON.parse(
      `{"__proto__":{"polluted":true},"stepId":"step_1","kind":"context","label":"조회","status":"done","startedAt":"${NOW_ISO}"}`,
    ) as unknown;
    expect(AiActivityStepSchema.safeParse(protoStep).success).toBe(false);
  });
});

describe('WorkoutLogCompletionSchema, ChatProposalSchema (7th kind), and WorkoutSessionSyncSchema', () => {
  const validCompletionProposal = {
    kind: 'workout_log_completion' as const,
    proposalId: 'prop_pt_back_20261228',
    summary: '등 PT 2종목 7세트 완료 기록을 오늘 운동에 반영해요.',
    completion: {
      dateISO: '2026-12-28',
      title: '등 PT 완료 기록',
      sessionKind: 'pt' as const,
      mergeMode: 'replace' as const,
      durationMinutes: 60,
      overallNotes: '견갑 하강과 지면 압력 유지 집중',
      exercises: [
        {
          exerciseId: 'straight_arm_pulldown',
          name: '스트레이트 암 풀다운',
          muscleGroup: 'back',
          note: '팔 진행 방향 발 같이 누르기',
          sets: [
            { setNumber: 1, weightKg: 20, reps: 20, isWarmup: true },
            { setNumber: 2, weightKg: 25, reps: 10 },
            { setNumber: 3, weightKg: 30, reps: 10 },
            { setNumber: 4, weightKg: 35, reps: 10, rir: 2 },
            { setNumber: 5, weightKg: 35, reps: 10, rir: 1.5 },
          ],
        },
        {
          exerciseId: 'assisted_pullup',
          name: '어시스트 풀업',
          muscleGroup: 'back',
          sets: [
            { setNumber: 1, weightKg: 0, reps: 12 },
            { setNumber: 2, weightKg: 0, reps: 10 },
          ],
        },
      ],
      updatedAt: NOW_ISO,
    },
  };

  it('validates workout_log_completion proposal inside ChatProposalSchema and ChatMessageSchema', () => {
    const parsedProposal = ChatProposalSchema.parse(validCompletionProposal);
    expect(parsedProposal.kind).toBe('workout_log_completion');
    if (parsedProposal.kind === 'workout_log_completion') {
      expect(parsedProposal.completion.exercises).toHaveLength(2);
      expect(parsedProposal.completion.exercises[1]?.sets[0]?.weightKg).toBe(0);
    }

    const msg = ChatMessageSchema.parse({
      messageId: 'msg_ai_pt_1',
      role: 'assistant',
      text: '오늘 등 PT 완료 기록을 정리했어요.',
      createdAt: NOW_ISO,
      status: 'completed',
      proposals: [validCompletionProposal],
    });
    expect(msg.proposals).toHaveLength(1);
    expect(msg.proposals?.[0]?.kind).toBe('workout_log_completion');
  });

  it('blocks prototype pollution keys, secret values, and invalid exercise/set shapes', () => {
    const protoCompletion = JSON.parse(
      `{"__proto__":{"polluted":true},"dateISO":"2026-12-28","title":"등 PT","sessionKind":"pt","mergeMode":"replace","exercises":[{"exerciseId":"lat_pulldown","name":"랫 풀다운","muscleGroup":"back","sets":[{"setNumber":1,"weightKg":40,"reps":10}]}],"updatedAt":"${NOW_ISO}"}`,
    ) as unknown;
    expect(WorkoutLogCompletionSchema.safeParse(protoCompletion).success).toBe(
      false,
    );

    expect(
      ChatProposalSchema.safeParse({
        ...validCompletionProposal,
        proposalId: 'constructor',
      }).success,
    ).toBe(false);

    expect(
      ChatProposalSchema.safeParse({
        ...validCompletionProposal,
        completion: {
          ...validCompletionProposal.completion,
          exercises: [
            {
              exerciseId: 'prototype',
              name: '위험 키',
              muscleGroup: 'back',
              sets: [{ setNumber: 1, weightKg: 20, reps: 10 }],
            },
          ],
        },
      }).success,
    ).toBe(false);

    const fakeToken = 'sk' + '-test123456789012345678901234';
    expect(
      ChatProposalSchema.safeParse({
        ...validCompletionProposal,
        completion: {
          ...validCompletionProposal.completion,
          overallNotes: `누출 ${fakeToken}`,
        },
      }).success,
    ).toBe(false);

    expect(
      ChatProposalSchema.safeParse({
        ...validCompletionProposal,
        summary: `요약 ${fakeToken}`,
      }).success,
    ).toBe(false);

    expect(
      WorkoutLogCompletionSchema.safeParse({
        ...validCompletionProposal.completion,
        exercises: [],
      }).success,
    ).toBe(false);

    expect(
      WorkoutLogCompletionSchema.safeParse({
        ...validCompletionProposal.completion,
        exercises: [
          {
            exerciseId: 'INVALID SLUG!',
            name: '잘못된 슬러그',
            muscleGroup: 'back',
            sets: [{ setNumber: 1, weightKg: 20, reps: 10 }],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('validates WorkoutSessionSyncSchema and rejects prototype pollution or secret keys', () => {
    const validSession = WorkoutSessionSyncSchema.parse({
      id: 'pt_workout_20261228_abc123',
      dateISO: '2026-12-28',
      dayKey: 'mon',
      cycleWeek: 2,
      title: '등 PT 완료 기록',
      sessionKind: 'pt',
      durationMinutes: 55,
      note: '트레이너 큐잉 메모',
      updatedAt: NOW_ISO,
      exercises: [
        {
          exerciseId: 'lat_pulldown',
          exerciseName: '랫 풀다운',
          role: 'accessory',
          muscleGroup: 'back',
          note: '견갑 하강 집중',
          usedAlternative: false,
          sets: [
            {
              setNumber: 1,
              weightKg: 40,
              actualReps: 12,
              rir: 2,
              completed: true,
            },
          ],
        },
      ],
    });
    expect(validSession.id).toBe('pt_workout_20261228_abc123');

    const protoSession = JSON.parse(
      `{"__proto__":{"polluted":true},"id":"pt_1","dateISO":"2026-12-28","dayKey":"mon","cycleWeek":1,"title":"테스트","exercises":[{"exerciseId":"ex_1","exerciseName":"로우","role":"accessory","usedAlternative":false,"sets":[{"setNumber":1,"weightKg":30,"actualReps":10,"rir":null,"completed":true}]}]}`,
    ) as unknown;
    expect(WorkoutSessionSyncSchema.safeParse(protoSession).success).toBe(
      false,
    );

    const fakePat = 'github_' + 'pat_11ABCDEF0123456789_secretValue999';
    expect(
      WorkoutSessionSyncSchema.safeParse({
        ...validSession,
        note: `토큰 ${fakePat}`,
      }).success,
    ).toBe(false);
  });
});

import type {
  A2UINode,
  A2UISurface,
  ChatMessage,
  DynamicFormSchemaDef,
} from '@liftlog/sync-protocol';
import { toast } from 'sonner';
import {
  hubLocalClient,
  useHubDetectionStore,
  type HubTodayPlanScope,
} from '../../services/hub-local-client';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';

function createClientMessageId(): string {
  const rand =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `msg_${Date.now()}_${rand}`;
}

let activeChatPollTimer: ReturnType<typeof setInterval> | null = null;
let activeChatPollGeneration = 0;

let activeGeneratePollTimer: ReturnType<typeof setInterval> | null = null;
let activeGeneratePollGeneration = 0;

export function stopHubChatPolling(): void {
  activeChatPollGeneration += 1;
  if (activeChatPollTimer !== null) {
    clearInterval(activeChatPollTimer);
    activeChatPollTimer = null;
  }
}

export function stopHubGeneratePolling(): void {
  activeGeneratePollGeneration += 1;
  if (activeGeneratePollTimer !== null) {
    clearInterval(activeGeneratePollTimer);
    activeGeneratePollTimer = null;
  }
}

export function stopAllHubPolling(): void {
  stopHubChatPolling();
  stopHubGeneratePolling();
}

function isNewerRevision(
  remoteRev: number,
  remoteTs: string,
  localRev: number | undefined,
  localTs: string | undefined,
): boolean {
  if (localRev === undefined) return true;
  if (remoteRev > localRev) return true;
  if (remoteRev < localRev) return false;
  return Boolean(localTs && remoteTs > localTs);
}

export async function syncLocalHubChatAndV3State(
  baseUrl: string,
): Promise<void> {
  const [chatRes, v3State] = await Promise.all([
    hubLocalClient.getChatMessages(baseUrl, 80),
    hubLocalClient.getV3State(baseUrl, 50),
  ]);

  const store = useWorkoutStore.getState();

  for (const msg of chatRes.messages) {
    store.appendChatMessage(msg);
  }
  for (const plan of Object.values(v3State.dailyWorkoutPlans)) {
    const localPlan = useWorkoutStore.getState().dailyWorkoutPlans[plan.dateISO];
    if (
      isNewerRevision(
        plan.revision,
        plan.generatedAt,
        localPlan?.revision,
        localPlan?.generatedAt,
      )
    ) {
      store.upsertDailyWorkoutPlan(plan);
    }
  }
  for (const timeline of Object.values(v3State.dailyMealTimelines)) {
    const localTimeline =
      useWorkoutStore.getState().dailyMealTimelines[timeline.dateISO];
    if (
      isNewerRevision(
        timeline.revision,
        timeline.updatedAt,
        localTimeline?.revision,
        localTimeline?.updatedAt,
      )
    ) {
      store.upsertDailyMealTimeline(timeline);
    }
  }
  if (v3State.dietProfile) {
    const localProfile = useWorkoutStore.getState().dietProfile;
    if (
      !localProfile ||
      v3State.dietProfile.updatedAt > localProfile.updatedAt
    ) {
      store.setDietProfile(v3State.dietProfile);
    }
  }
  for (const schema of Object.values(v3State.dynamicFormSchemas)) {
    const localSchema =
      useWorkoutStore.getState().dynamicFormSchemas[schema.schemaId];
    if (
      isNewerRevision(
        schema.version,
        schema.updatedAt,
        localSchema?.version,
        localSchema?.updatedAt,
      )
    ) {
      store.upsertDynamicFormSchema(schema);
    }
  }
  for (const surface of Object.values(v3State.a2uiSurfaces)) {
    const localSurface =
      useWorkoutStore.getState().a2uiSurfaces[surface.surfaceId];
    if (
      isNewerRevision(
        surface.revision,
        surface.updatedAt,
        localSurface?.revision,
        localSurface?.updatedAt,
      )
    ) {
      store.upsertA2uiSurface(surface);
    }
  }
  for (const record of v3State.recentDynamicRecords ?? []) {
    const localRecords = useWorkoutStore.getState().dynamicRecords;
    const matched = record.recordId
      ? localRecords.find((item) => item.recordId === record.recordId)
      : localRecords.find(
          (item) =>
            item.schemaId === record.schemaId &&
            item.dateISO === record.dateISO &&
            item.recordedAt === record.recordedAt,
        );
    if (!matched || record.recordedAt > matched.recordedAt) {
      store.saveDynamicRecord(record);
    }
  }

  // Resume hub reply polling if a pending user message still awaits an assistant reply (e.g. after ChatPanel remount)
  if (activeChatPollTimer === null) {
    const repliedUserIds = new Set<string>();
    for (const msg of chatRes.messages) {
      if (msg.role === 'assistant' && msg.inReplyToMessageId) {
        repliedUserIds.add(msg.inReplyToMessageId);
      }
    }
    const pendingUserMsg = [...chatRes.messages]
      .reverse()
      .find(
        (msg) =>
          msg.role === 'user' &&
          msg.status === 'pending' &&
          !repliedUserIds.has(msg.messageId),
      );
    if (pendingUserMsg) {
      startHubReplyPolling(baseUrl, pendingUserMsg.messageId);
    }
  }
}

function startHubReplyPolling(baseUrl: string, userMessageId: string): void {
  stopHubChatPolling();
  const generation = activeChatPollGeneration;
  let attempts = 0;
  const maxAttempts = 45;

  activeChatPollTimer = setInterval(() => {
    if (generation !== activeChatPollGeneration) return;
    attempts += 1;
    if (attempts > maxAttempts) {
      stopHubChatPolling();
      return;
    }

    void hubLocalClient
      .getChatMessages(baseUrl, 50)
      .then((res) => {
        if (generation !== activeChatPollGeneration) return;
        const store = useWorkoutStore.getState();
        let replyFound = false;
        let targetStatus: ChatMessage['status'] | undefined;

        for (const msg of res.messages) {
          store.appendChatMessage(msg);
          if (msg.messageId === userMessageId) {
            targetStatus = msg.status;
          }
          if (
            msg.role === 'assistant' &&
            msg.inReplyToMessageId === userMessageId
          ) {
            replyFound = true;
          }
        }

        if (replyFound || targetStatus === 'completed') {
          stopHubChatPolling();
          void syncLocalHubChatAndV3State(baseUrl).catch(() => {});
          return;
        }

        if (targetStatus === 'failed') {
          stopHubChatPolling();
          toast.error('AI 코치 응답 생성에 실패했어요. 다시 보내기를 눌러 주세요');
        }
      })
      .catch(() => {
        // Ignore transient poll errors
      });
  }, 2_000);
}

function startHubGeneratePolling(params: {
  baseUrl: string;
  dateISO: string;
  scope: HubTodayPlanScope;
  prevWorkoutRev: number;
  prevWorkoutGeneratedAt: string | undefined;
  prevMealRev: number;
  prevMealUpdatedAt: string | undefined;
}): void {
  stopHubGeneratePolling();
  const generation = activeGeneratePollGeneration;
  let attempts = 0;
  const maxAttempts = 45; // up to 90s at 2s interval

  activeGeneratePollTimer = setInterval(() => {
    if (generation !== activeGeneratePollGeneration) return;
    attempts += 1;
    if (attempts > maxAttempts) {
      stopHubGeneratePolling();
      return;
    }

    void hubLocalClient
      .getV3State(params.baseUrl, 50)
      .then((v3State) => {
        if (generation !== activeGeneratePollGeneration) return;
        const store = useWorkoutStore.getState();
        const nextWorkout = v3State.dailyWorkoutPlans[params.dateISO];
        const nextMeal = v3State.dailyMealTimelines[params.dateISO];

        const workoutReady =
          Boolean(nextWorkout) &&
          (nextWorkout!.revision > params.prevWorkoutRev ||
            (params.prevWorkoutGeneratedAt !== undefined &&
              nextWorkout!.generatedAt > params.prevWorkoutGeneratedAt));
        const mealReady =
          Boolean(nextMeal) &&
          (nextMeal!.revision > params.prevMealRev ||
            (params.prevMealUpdatedAt !== undefined &&
              nextMeal!.updatedAt > params.prevMealUpdatedAt));

        if (nextWorkout && workoutReady) {
          store.upsertDailyWorkoutPlan(nextWorkout);
        }
        if (nextMeal && mealReady) {
          store.upsertDailyMealTimeline(nextMeal);
        }

        const done =
          (params.scope === 'workout' && workoutReady) ||
          (params.scope === 'meal' && mealReady) ||
          (params.scope === 'both' && workoutReady && mealReady);

        if (done) {
          stopHubGeneratePolling();
          toast.success(
            params.scope === 'workout'
              ? '오늘의 맞춤 운동이 준비됐어요'
              : params.scope === 'meal'
                ? '오늘의 식단 시간표가 준비됐어요'
                : '오늘의 운동과 식단 시간표가 준비됐어요',
          );
        }
      })
      .catch(() => {
        // Ignore transient poll errors
      });
  }, 2_000);
}

export interface SendCoachChatParams {
  text: string;
  dateISO?: string;
  contextHint?: string;
}

export async function sendCoachChatMessage(
  params: SendCoachChatParams,
): Promise<ChatMessage | null> {
  const trimmed = params.text.trim();
  if (!trimmed) return null;

  const dateISO = params.dateISO ?? getLocalTodayIso();
  const { detected, baseUrl } = useHubDetectionStore.getState();
  const store = useWorkoutStore.getState();

  if (detected && baseUrl) {
    // Do NOT insert a temporary client ID into Relay-synced store before Hub confirms authoritative messageId
    try {
      const response = await hubLocalClient.sendChatMessage(baseUrl, {
        text: trimmed,
        dateISO,
        ...(params.contextHint ? { contextHint: params.contextHint } : {}),
        async: true,
      });

      const serverMsg = response.message;
      const savedServerMsg = serverMsg
        ? store.appendChatMessage(serverMsg)
        : null;

      if (response.assistantMessage) {
        store.appendChatMessage(response.assistantMessage);
      } else if (savedServerMsg && savedServerMsg.status !== 'failed') {
        startHubReplyPolling(baseUrl, savedServerMsg.messageId);
      }

      return savedServerMsg;
    } catch {
      toast.error('로컬 허브에 메시지를 보내지 못했어요');
      return null;
    }
  }

  const pendingMessage: ChatMessage = {
    messageId: createClientMessageId(),
    role: 'user',
    text: trimmed,
    createdAt: new Date().toISOString(),
    status: 'pending',
  };
  const saved = store.appendChatMessage(pendingMessage);
  if (!saved) {
    toast.error('민감한 토큰이나 허용되지 않는 형식이 포함되어 전송할 수 없어요');
    return null;
  }
  return saved;
}

export interface GenerateTodayPlansResult {
  ok: boolean;
  mode: 'local_hub' | 'chat_fallback' | 'failed';
}

export async function requestGenerateTodayPlans(
  scope: HubTodayPlanScope,
  dateISO: string = getLocalTodayIso(),
): Promise<GenerateTodayPlansResult> {
  const { detected, baseUrl } = useHubDetectionStore.getState();
  const store = useWorkoutStore.getState();

  if (detected && baseUrl) {
    const prevWorkout = store.dailyWorkoutPlans[dateISO];
    const prevMeal = store.dailyMealTimelines[dateISO];
    const prevWorkoutRev = prevWorkout?.revision ?? 0;
    const prevMealRev = prevMeal?.revision ?? 0;
    try {
      const res = await hubLocalClient.generateTodayPlans(baseUrl, {
        dateISO,
        scope,
        async: true,
      });
      if (res.workoutPlan) {
        store.upsertDailyWorkoutPlan(res.workoutPlan);
      }
      if (res.mealTimeline) {
        store.upsertDailyMealTimeline(res.mealTimeline);
      }

      const needsPolling =
        (res.accepted === true || res.status === 'queued') &&
        ((scope === 'workout' && !res.workoutPlan) ||
          (scope === 'meal' && !res.mealTimeline) ||
          (scope === 'both' && (!res.workoutPlan || !res.mealTimeline)));

      if (needsPolling) {
        startHubGeneratePolling({
          baseUrl,
          dateISO,
          scope,
          prevWorkoutRev,
          prevWorkoutGeneratedAt: prevWorkout?.generatedAt,
          prevMealRev,
          prevMealUpdatedAt: prevMeal?.updatedAt,
        });
      }

      toast.success(
        scope === 'workout'
          ? 'Mac 허브에서 오늘 운동 생성을 요청했어요'
          : scope === 'meal'
            ? 'Mac 허브에서 오늘 식단 시간표 생성을 요청했어요'
            : 'Mac 허브에서 오늘 운동과 식단 생성을 요청했어요',
      );
      return { ok: true, mode: 'local_hub' };
    } catch {
      toast.error('허브 생성 요청에 실패했어요. AI 코치 채팅으로 요청할게요');
    }
  }

  const prompt =
    scope === 'workout'
      ? `${dateISO} 오늘 컨디션과 최근 기록에 맞춰 오늘의 운동 루틴을 새로 만들어줘`
      : scope === 'meal'
        ? `${dateISO} 목표에 맞춰 오늘의 식단 시간표를 짜줘. 칼로리나 탄단지를 쉽게 맞춰줘`
        : `${dateISO} 오늘의 운동 루틴과 식단 시간표를 함께 만들어줘`;

  const sent = await sendCoachChatMessage({
    text: prompt,
    dateISO,
    contextHint: `generate_today:${scope}`,
  });
  if (sent) {
    toast.success('AI 코치에게 생성을 요청했어요');
    return { ok: true, mode: 'chat_fallback' };
  }
  return { ok: false, mode: 'failed' };
}

export function buildDefaultSurfaceForSchema(
  schema: DynamicFormSchemaDef,
): A2UISurface {
  const inputNodes: A2UINode[] = schema.fields.map((field) => {
    if (field.type === 'nrs_0_10') {
      return {
        id: field.key,
        type: 'NrsScale',
        props: {
          fieldKey: field.key,
          label: field.label,
        },
      };
    }
    if (field.type === 'enum') {
      return {
        id: field.key,
        type: 'SegmentedChoice',
        props: {
          fieldKey: field.key,
          label: field.label,
          options: field.options ?? [],
        },
      };
    }
    if (field.type === 'multi_enum') {
      return {
        id: field.key,
        type: 'ChipMultiSelect',
        props: {
          fieldKey: field.key,
          label: field.label,
          options: field.options ?? [],
        },
      };
    }
    if (field.type === 'boolean') {
      return {
        id: field.key,
        type: 'ToggleSwitch',
        props: {
          fieldKey: field.key,
          label: field.label,
        },
      };
    }
    if (field.type === 'text' || field.type === 'time') {
      return {
        id: field.key,
        type: 'TextAreaField',
        props: {
          fieldKey: field.key,
          label: field.label,
          placeholder: field.placeholder ?? '',
          rows: 2,
        },
      };
    }
    return {
      id: field.key,
      type: 'NumberStepper',
      props: {
        fieldKey: field.key,
        label: field.label,
        unit: field.unit ?? '',
        min: field.min ?? 0,
        max: field.max ?? 999,
        step: field.step ?? 1,
      },
    };
  });

  return {
    surfaceId: schema.targetSurfaceId,
    revision: schema.version,
    title: schema.title,
    createdBy: 'ai',
    updatedAt: new Date().toISOString(),
    schemaId: schema.schemaId,
    nodes: [
      {
        id: `card_${schema.schemaId}`,
        type: 'SectionCard',
        props: {
          title: schema.title,
          subtitle: schema.description ?? 'AI 코치가 추가한 맞춤 입력 항목이에요',
          badge: '커스텀 폼',
        },
        children: [
          ...inputNodes,
          {
            id: `submit_${schema.schemaId}`,
            type: 'SubmitFormButton',
            props: {
              label: '커스텀 항목 저장하기',
              action: 'save_dynamic_record',
            },
          },
        ],
      },
    ],
  };
}

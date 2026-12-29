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

let activePollTimer: ReturnType<typeof setInterval> | null = null;

export function stopHubChatPolling(): void {
  if (activePollTimer !== null) {
    clearInterval(activePollTimer);
    activePollTimer = null;
  }
}

export async function syncLocalHubChatAndV3State(baseUrl: string): Promise<void> {
  const store = useWorkoutStore.getState();
  const [chatRes, v3State] = await Promise.all([
    hubLocalClient.getChatMessages(baseUrl, 80),
    hubLocalClient.getV3State(baseUrl, 50),
  ]);

  for (const msg of chatRes.messages) {
    store.appendChatMessage(msg);
  }
  for (const plan of Object.values(v3State.dailyWorkoutPlans)) {
    store.upsertDailyWorkoutPlan(plan);
  }
  for (const timeline of Object.values(v3State.dailyMealTimelines)) {
    store.upsertDailyMealTimeline(timeline);
  }
  if (v3State.dietProfile) {
    store.setDietProfile(v3State.dietProfile);
  }
  for (const schema of Object.values(v3State.dynamicFormSchemas)) {
    store.upsertDynamicFormSchema(schema);
  }
  for (const surface of Object.values(v3State.a2uiSurfaces)) {
    store.upsertA2uiSurface(surface);
  }
}

function startHubReplyPolling(baseUrl: string, userMessageId: string): void {
  stopHubChatPolling();
  let attempts = 0;
  const maxAttempts = 45;

  activePollTimer = setInterval(() => {
    attempts += 1;
    if (attempts > maxAttempts) {
      stopHubChatPolling();
      return;
    }

    void hubLocalClient
      .getChatMessages(baseUrl, 50)
      .then((res) => {
        const store = useWorkoutStore.getState();
        let replyFound = false;
        for (const msg of res.messages) {
          store.appendChatMessage(msg);
          if (
            msg.role === 'assistant' &&
            msg.inReplyToMessageId === userMessageId
          ) {
            replyFound = true;
          }
        }
        if (replyFound) {
          stopHubChatPolling();
          void syncLocalHubChatAndV3State(baseUrl).catch(() => {});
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
    const optimisticId = createClientMessageId();
    const optimisticMessage: ChatMessage = {
      messageId: optimisticId,
      role: 'user',
      text: trimmed,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    store.appendChatMessage(optimisticMessage);

    try {
      const response = await hubLocalClient.sendChatMessage(baseUrl, {
        text: trimmed,
        dateISO,
        ...(params.contextHint ? { contextHint: params.contextHint } : {}),
        async: true,
      });

      const serverMsg = response.message;
      if (serverMsg && serverMsg.messageId !== optimisticId) {
        useWorkoutStore.setState((prev) => ({
          chatMessages: prev.chatMessages.filter(
            (m) => m.messageId !== optimisticId,
          ),
        }));
        store.appendChatMessage(serverMsg);
      } else if (serverMsg) {
        store.appendChatMessage(serverMsg);
      }

      if (response.assistantMessage) {
        store.appendChatMessage(response.assistantMessage);
      } else if (serverMsg) {
        startHubReplyPolling(baseUrl, serverMsg.messageId);
      }

      return serverMsg ?? optimisticMessage;
    } catch {
      store.appendChatMessage({
        ...optimisticMessage,
        status: 'failed',
      });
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
  return store.appendChatMessage(pendingMessage);
}

export async function requestGenerateTodayPlans(
  scope: HubTodayPlanScope,
  dateISO: string = getLocalTodayIso(),
): Promise<boolean> {
  const { detected, baseUrl } = useHubDetectionStore.getState();
  const store = useWorkoutStore.getState();

  if (detected && baseUrl) {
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
      toast.success(
        scope === 'workout'
          ? 'Mac 허브에서 오늘 운동 생성을 요청했어요'
          : scope === 'meal'
            ? 'Mac 허브에서 오늘 식단 시간표 생성을 요청했어요'
            : 'Mac 허브에서 오늘 운동과 식단 생성을 요청했어요',
      );
      return true;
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
    return true;
  }
  return false;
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

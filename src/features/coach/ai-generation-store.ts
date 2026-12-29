import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { HubAiRunRecord } from '../../services/hub-local-client';

export type AiGenerationScope = 'workout' | 'meal' | 'chat';

export interface AiGenerationTask {
  active: boolean;
  startedAtMs: number;
  message: string;
  dateISO?: string;
  pendingMessageId?: string;
  contextHint?: string;
}

export interface StartAiTaskOptions {
  startedAtMs?: number;
  dateISO?: string;
  pendingMessageId?: string;
  contextHint?: string;
}

export interface AiGenerationStoreState {
  workout: AiGenerationTask | null;
  meal: AiGenerationTask | null;
  chat: AiGenerationTask | null;
  startTask: (
    scope: AiGenerationScope,
    message: string,
    options?: StartAiTaskOptions,
  ) => void;
  attachPendingMessageId: (
    scopes: readonly AiGenerationScope[],
    pendingMessageId: string,
  ) => void;
  finishTask: (scope: AiGenerationScope) => void;
  finishTasksByMessageId: (messageId: string) => void;
  syncFromHubActiveRun: (run: HubAiRunRecord | null) => void;
  reset: () => void;
}

export const DEFAULT_AI_TASK_MESSAGES: Record<AiGenerationScope, string> = {
  workout: 'AI가 오늘 운동을 만들고 있어요',
  meal: 'AI가 식단 시간표를 만들고 있어요',
  chat: 'AI 코치가 계획을 구성하고 있어요',
};

export const useAiGenerationStore = create<AiGenerationStoreState>()((set) => ({
  workout: null,
  meal: null,
  chat: null,

  startTask: (scope, message, options) =>
    set({
      [scope]: {
        active: true,
        startedAtMs: options?.startedAtMs ?? Date.now(),
        message,
        ...(options?.dateISO ? { dateISO: options.dateISO } : {}),
        ...(options?.pendingMessageId
          ? { pendingMessageId: options.pendingMessageId }
          : {}),
        ...(options?.contextHint ? { contextHint: options.contextHint } : {}),
      },
    }),

  attachPendingMessageId: (scopes, pendingMessageId) =>
    set((state) => {
      const patch: Partial<Record<AiGenerationScope, AiGenerationTask | null>> =
        {};
      for (const scope of scopes) {
        const current = state[scope];
        if (current?.active) {
          patch[scope] = {
            ...current,
            pendingMessageId,
          };
        }
      }
      return patch;
    }),

  finishTask: (scope) =>
    set((state) => (state[scope] === null ? state : { [scope]: null })),

  finishTasksByMessageId: (messageId) =>
    set((state) => {
      const patch: Partial<Record<AiGenerationScope, AiGenerationTask | null>> =
        {};
      let changed = false;
      for (const scope of ['workout', 'meal', 'chat'] as const) {
        if (state[scope]?.pendingMessageId === messageId) {
          patch[scope] = null;
          changed = true;
        }
      }
      return changed ? patch : state;
    }),

  syncFromHubActiveRun: (run) =>
    set((state) => {
      if (!run || run.status !== 'running') {
        return state;
      }

      const parsedStart = Date.parse(run.startedAt);
      const startedAtMs = Number.isFinite(parsedStart)
        ? parsedStart
        : Date.now();
      const patch: Partial<Record<AiGenerationScope, AiGenerationTask>> = {};

      if (run.trigger.startsWith('today_plans:')) {
        const [, rawScope, rawDate] = run.trigger.split(':');
        if (
          (rawScope === 'workout' || rawScope === 'both') &&
          !state.workout?.active
        ) {
          patch.workout = {
            active: true,
            startedAtMs,
            message: DEFAULT_AI_TASK_MESSAGES.workout,
            ...(rawDate ? { dateISO: rawDate } : {}),
          };
        }
        if (
          (rawScope === 'meal' || rawScope === 'both') &&
          !state.meal?.active
        ) {
          patch.meal = {
            active: true,
            startedAtMs,
            message: DEFAULT_AI_TASK_MESSAGES.meal,
            ...(rawDate ? { dateISO: rawDate } : {}),
          };
        }
      } else if (run.trigger.startsWith('chat:')) {
        const msgId = run.trigger.slice('chat:'.length).trim() || undefined;
        if (!state.chat?.active) {
          patch.chat = {
            active: true,
            startedAtMs,
            message: DEFAULT_AI_TASK_MESSAGES.chat,
            ...(msgId ? { pendingMessageId: msgId } : {}),
          };
        }
      } else if (!state.chat?.active) {
        patch.chat = {
          active: true,
          startedAtMs,
          message: 'AI 코치가 최신 기록을 분석하고 있어요',
        };
      }

      return Object.keys(patch).length > 0 ? patch : state;
    }),

  reset: () => set({ workout: null, meal: null, chat: null }),
}));

export function useElapsedSeconds(startedAtMs: number | null): number {
  const [elapsed, setElapsed] = useState<number>(() =>
    startedAtMs === null
      ? 0
      : Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
  );

  useEffect(() => {
    if (startedAtMs === null) {
      setElapsed(0);
      return undefined;
    }

    const update = () => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    };

    update();
    const timer = setInterval(update, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [startedAtMs]);

  return elapsed;
}

import type {
  A2UISurface,
  A2UISurfaceId,
  ChatProposal,
  DynamicFormSchemaDef,
} from '@liftlog/sync-protocol';
import {
  CheckCircle2,
  Compass,
  Dumbbell,
  LayoutGrid,
  RotateCcw,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { toast } from 'sonner';
import { triggerHapticSuccess } from '../../components/ui';
import { CYCLE_PHASE_META } from '../../domain/mesocycle';
import type { WeightSessionLog } from '../../domain/types';
import { useWorkoutStore } from '../../store/workout-store';
import {
  buildDefaultSurfaceForSchema,
  deleteV3EntityFromLocalHub,
  persistV3EntityToLocalHub,
} from './chat-service';
import {
  formatCompletedExerciseSetsSummary,
  nextMonotonicIsoTimestamp,
  prepareA2uiSurfaceForApply,
  prepareDietProfileForApply,
  prepareDynamicFormSchemaForApply,
  prepareMealTimelineForApply,
  prepareWorkoutLogCompletionForApply,
  prepareWorkoutPlanForApply,
  resolveProposalApplyStatus,
  summarizeWorkoutLogCompletion,
} from './proposal-apply';

const SURFACE_LABELS: Record<A2UISurfaceId, string> = {
  today_top: '오늘 홈 상단',
  checkin_form: '신체 체크인 폼',
  meal_timeline_top: '식단 시간표 상단',
  meal_adjust: '식단 조정 시트',
  workout_feedback: '운동 완료 피드백',
  dashboard_widgets: '대시보드 위젯',
  coach_inline: 'AI 코치 인라인',
};

const SLOT_STATUS_LABEL = {
  upcoming: '예정',
  completed: '완료',
  skipped: '건너뜀',
  adjusted: '조정됨',
} as const;

export interface ProposalCardProps {
  proposal: ChatProposal;
  siblingProposals?: readonly ChatProposal[];
  onRetryPrompt?: (prompt: string) => void;
}

export function ProposalCard({
  proposal,
  siblingProposals = [],
  onRetryPrompt,
}: ProposalCardProps) {
  const dailyWorkoutPlans = useWorkoutStore((s) => s.dailyWorkoutPlans);
  const dailyMealTimelines = useWorkoutStore((s) => s.dailyMealTimelines);
  const dietProfile = useWorkoutStore((s) => s.dietProfile);
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const cycleHistory = useWorkoutStore((s) => s.cycleHistory);
  const a2uiSurfaces = useWorkoutStore((s) => s.a2uiSurfaces);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const appliedProposals = useWorkoutStore((s) => s.appliedProposals);

  const upsertDailyWorkoutPlan = useWorkoutStore((s) => s.upsertDailyWorkoutPlan);
  const removeDailyWorkoutPlan = useWorkoutStore((s) => s.removeDailyWorkoutPlan);
  const upsertDailyMealTimeline = useWorkoutStore((s) => s.upsertDailyMealTimeline);
  const removeDailyMealTimeline = useWorkoutStore((s) => s.removeDailyMealTimeline);
  const setDietProfile = useWorkoutStore((s) => s.setDietProfile);
  const acceptCycleProposal = useWorkoutStore((s) => s.acceptCycleProposal);
  const applyRelayStatePatch = useWorkoutStore((s) => s.applyRelayStatePatch);
  const upsertDynamicFormSchema = useWorkoutStore((s) => s.upsertDynamicFormSchema);
  const removeDynamicFormSchema = useWorkoutStore((s) => s.removeDynamicFormSchema);
  const upsertA2uiSurface = useWorkoutStore((s) => s.upsertA2uiSurface);
  const removeA2uiSurface = useWorkoutStore((s) => s.removeA2uiSurface);
  const applyWorkoutLogCompletionTransaction = useWorkoutStore(
    (s) => s.applyWorkoutLogCompletionTransaction,
  );
  const restoreWorkoutLogsTransaction = useWorkoutStore(
    (s) => s.restoreWorkoutLogsTransaction,
  );
  const recordAppliedProposal = useWorkoutStore((s) => s.recordAppliedProposal);
  const removeAppliedProposal = useWorkoutStore((s) => s.removeAppliedProposal);

  // Derive applied/superseded state from explicit appliedProposals records + exact legacy match.
  // Never-applied proposals ALWAYS remain 'available' regardless of revision/timestamp differences.
  const applyStatus = resolveProposalApplyStatus(proposal, {
    dailyWorkoutPlans,
    dailyMealTimelines,
    dietProfile,
    activeCycle,
    cycleHistory,
    a2uiSurfaces,
    dynamicFormSchemas,
    weightLogs,
    appliedProposals,
  });

  const applied = applyStatus !== 'available';
  const appliedRecord = appliedProposals[proposal.proposalId];

  const handleUndoWorkoutLogCompletion = (params: {
    appliedSessionId: string;
    appliedUpdatedAt: string;
    previousWeightLogs: readonly WeightSessionLog[];
  }) => {
    const nowState = useWorkoutStore.getState();
    const currentLog = nowState.weightLogs.find(
      (log) => log.id === params.appliedSessionId,
    );
    if (
      !currentLog ||
      !currentLog.updatedAt ||
      currentLog.updatedAt !== params.appliedUpdatedAt
    ) {
      toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
      return;
    }

    const undoTs = nextMonotonicIsoTimestamp(
      currentLog.updatedAt,
      ...params.previousWeightLogs.map((log) => log.updatedAt),
    );

    if (params.previousWeightLogs.length > 0) {
      const restoredLogs: WeightSessionLog[] = params.previousWeightLogs.map(
        (prevLog) => ({
          ...prevLog,
          updatedAt: nextMonotonicIsoTimestamp(undoTs, prevLog.updatedAt),
        }),
      );
      const restoredIds = new Set(restoredLogs.map((log) => log.id));
      const idsToDelete = restoredIds.has(params.appliedSessionId)
        ? []
        : [params.appliedSessionId];

      restoreWorkoutLogsTransaction({
        removeSessionIds: idsToDelete,
        restoreLogs: restoredLogs,
      });
      for (const idToDelete of idsToDelete) {
        deleteV3EntityFromLocalHub('workout_session', idToDelete, undoTs);
      }
      for (const restored of restoredLogs) {
        persistV3EntityToLocalHub(
          'workout_session',
          restored.id,
          restored,
          restored.updatedAt,
        );
      }
    } else {
      restoreWorkoutLogsTransaction({
        removeSessionIds: [params.appliedSessionId],
      });
      deleteV3EntityFromLocalHub(
        'workout_session',
        params.appliedSessionId,
        undoTs,
      );
    }

    removeAppliedProposal(proposal.proposalId);
    toast('완료된 운동 기록을 되돌렸어요');
  };

  const handleApply = () => {
    if (applied) return;
    const stateBefore = useWorkoutStore.getState();

    switch (proposal.kind) {
      case 'workout_plan': {
        const prevPlan = stateBefore.dailyWorkoutPlans[proposal.plan.dateISO];
        const prepared = prepareWorkoutPlanForApply(prevPlan, proposal.plan);
        const saved = upsertDailyWorkoutPlan(prepared);
        if (!saved) {
          toast.error('운동 계획을 적용하지 못했어요');
          return;
        }
        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'workout_plan',
          entityKey: saved.dateISO,
          appliedAt: saved.generatedAt,
          appliedRevision: saved.revision,
          appliedUpdatedAt: saved.generatedAt,
        });
        persistV3EntityToLocalHub(
          'daily_workout_plan',
          saved.dateISO,
          saved,
          saved.generatedAt,
        );
        triggerHapticSuccess();
        toast.success('오늘 운동으로 적용했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              const current =
                useWorkoutStore.getState().dailyWorkoutPlans[saved.dateISO];
              if (
                !current ||
                current.revision !== saved.revision ||
                current.generatedAt !== saved.generatedAt
              ) {
                toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                return;
              }
              if (prevPlan) {
                const restored = upsertDailyWorkoutPlan({
                  ...prevPlan,
                  revision: current.revision + 1,
                  generatedAt: nextMonotonicIsoTimestamp(
                    current.generatedAt,
                    prevPlan.generatedAt,
                  ),
                });
                if (restored) {
                  persistV3EntityToLocalHub(
                    'daily_workout_plan',
                    restored.dateISO,
                    restored,
                    restored.generatedAt,
                  );
                }
              } else {
                removeDailyWorkoutPlan(saved.dateISO);
                deleteV3EntityFromLocalHub(
                  'daily_workout_plan',
                  saved.dateISO,
                  nextMonotonicIsoTimestamp(current.generatedAt),
                );
              }
              removeAppliedProposal(proposal.proposalId);
              toast('이전 운동 계획으로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'workout_log_completion': {
        const prepared = prepareWorkoutLogCompletionForApply(
          stateBefore.weightLogs,
          proposal.completion,
          stateBefore.currentCycleWeek,
        );
        const saved = applyWorkoutLogCompletionTransaction({
          dateISO: proposal.completion.dateISO,
          nextLog: prepared.nextLog,
          removeSessionIds: prepared.removeSessionIds,
        });
        if (!saved || !saved.updatedAt) {
          toast.error('완료된 운동 기록을 반영하지 못했어요');
          return;
        }
        const savedUpdatedAt = saved.updatedAt;
        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'workout_log_completion',
          entityKey: saved.id,
          appliedAt: savedUpdatedAt,
          appliedUpdatedAt: savedUpdatedAt,
          appliedSessionId: saved.id,
          previousWeightLogs: prepared.previousLogsForDate,
        });
        persistV3EntityToLocalHub(
          'workout_session',
          saved.id,
          saved,
          savedUpdatedAt,
        );
        for (const removedId of prepared.removeSessionIds) {
          deleteV3EntityFromLocalHub(
            'workout_session',
            removedId,
            savedUpdatedAt,
          );
        }
        triggerHapticSuccess();
        toast.success('운동 완료 기록으로 반영했어요', {
          action: {
            label: '되돌리기',
            onClick: () =>
              handleUndoWorkoutLogCompletion({
                appliedSessionId: saved.id,
                appliedUpdatedAt: savedUpdatedAt,
                previousWeightLogs: prepared.previousLogsForDate,
              }),
          },
        });
        return;
      }

      case 'meal_timeline': {
        const prevTimeline =
          stateBefore.dailyMealTimelines[proposal.timeline.dateISO];
        const prepared = prepareMealTimelineForApply(
          prevTimeline,
          proposal.timeline,
        );
        const saved = upsertDailyMealTimeline(prepared);
        if (!saved) {
          toast.error('식단 시간표를 적용하지 못했어요');
          return;
        }
        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'meal_timeline',
          entityKey: saved.dateISO,
          appliedAt: saved.updatedAt,
          appliedRevision: saved.revision,
          appliedUpdatedAt: saved.updatedAt,
        });
        persistV3EntityToLocalHub(
          'daily_meal_timeline',
          saved.dateISO,
          saved,
          saved.updatedAt,
        );
        triggerHapticSuccess();
        toast.success('오늘 식단 시간표에 적용했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              const current =
                useWorkoutStore.getState().dailyMealTimelines[saved.dateISO];
              if (
                !current ||
                current.revision !== saved.revision ||
                current.updatedAt !== saved.updatedAt
              ) {
                toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                return;
              }
              if (prevTimeline) {
                const restored = upsertDailyMealTimeline({
                  ...prevTimeline,
                  revision: current.revision + 1,
                  updatedAt: nextMonotonicIsoTimestamp(
                    current.updatedAt,
                    prevTimeline.updatedAt,
                  ),
                });
                if (restored) {
                  persistV3EntityToLocalHub(
                    'daily_meal_timeline',
                    restored.dateISO,
                    restored,
                    restored.updatedAt,
                  );
                }
              } else {
                removeDailyMealTimeline(saved.dateISO);
                deleteV3EntityFromLocalHub(
                  'daily_meal_timeline',
                  saved.dateISO,
                  nextMonotonicIsoTimestamp(current.updatedAt),
                );
              }
              removeAppliedProposal(proposal.proposalId);
              toast('이전 식단 시간표로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'diet_profile': {
        const prevProfile = stateBefore.dietProfile;
        const prepared = prepareDietProfileForApply(
          prevProfile,
          proposal.profile,
        );
        const saved = setDietProfile(prepared);
        if (!saved) {
          toast.error('식단 목표를 저장하지 못했어요');
          return;
        }
        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'diet_profile',
          entityKey: 'current',
          appliedAt: saved.updatedAt,
          appliedUpdatedAt: saved.updatedAt,
        });
        persistV3EntityToLocalHub(
          'diet_profile',
          'current',
          saved,
          saved.updatedAt,
        );
        triggerHapticSuccess();
        toast.success('식단 목표 프로필을 저장했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              const current = useWorkoutStore.getState().dietProfile;
              if (!current || current.updatedAt !== saved.updatedAt) {
                toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                return;
              }
              if (prevProfile) {
                const restored = setDietProfile({
                  ...prevProfile,
                  updatedAt: nextMonotonicIsoTimestamp(
                    current.updatedAt,
                    prevProfile.updatedAt,
                  ),
                });
                if (restored) {
                  persistV3EntityToLocalHub(
                    'diet_profile',
                    'current',
                    restored,
                    restored.updatedAt,
                  );
                }
              } else {
                setDietProfile(null);
                deleteV3EntityFromLocalHub(
                  'diet_profile',
                  'current',
                  nextMonotonicIsoTimestamp(current.updatedAt),
                );
              }
              removeAppliedProposal(proposal.proposalId);
              toast('이전 식단 목표로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'cycle_direction': {
        const prevActiveCycle = stateBefore.activeCycle;
        const prevHistory = stateBefore.cycleHistory;
        const prevDismissed = stateBefore.dismissedCycleProposalIds;
        const created = acceptCycleProposal(proposal.proposal);
        if (!created) {
          toast.error('사이클을 적용하지 못했어요');
          return;
        }
        const appliedAtIso = nextMonotonicIsoTimestamp();
        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'cycle_direction',
          entityKey: 'current',
          appliedAt: appliedAtIso,
          appliedCycleId: created.id,
        });
        persistV3EntityToLocalHub(
          'active_cycle',
          'current',
          created,
          appliedAtIso,
        );
        triggerHapticSuccess();
        toast.success(
          `${CYCLE_PHASE_META[created.phase].label} ${created.plannedWeeks}주 사이클을 적용했어요`,
          {
            action: {
              label: '되돌리기',
              onClick: () => {
                const current = useWorkoutStore.getState().activeCycle;
                if (!current || current.id !== created.id) {
                  toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                  return;
                }
                applyRelayStatePatch(() => ({
                  activeCycle: prevActiveCycle,
                  cycleHistory: prevHistory,
                  dismissedCycleProposalIds: prevDismissed,
                }));
                const undoTs = nextMonotonicIsoTimestamp(appliedAtIso);
                if (prevActiveCycle) {
                  persistV3EntityToLocalHub(
                    'active_cycle',
                    'current',
                    prevActiveCycle,
                    undoTs,
                  );
                } else {
                  deleteV3EntityFromLocalHub('active_cycle', 'current', undoTs);
                }
                removeAppliedProposal(proposal.proposalId);
                toast('이전 사이클로 되돌렸어요');
              },
            },
          },
        );
        return;
      }

      case 'dynamic_form_schema': {
        const prevSchema =
          stateBefore.dynamicFormSchemas[proposal.schema.schemaId];
        const targetSurfaceId = proposal.schema.targetSurfaceId;

        const preparedSchema = prepareDynamicFormSchemaForApply(
          prevSchema,
          proposal.schema,
        );
        const savedSchema = upsertDynamicFormSchema(preparedSchema);
        if (!savedSchema) {
          toast.error('커스텀 폼 정의를 추가하지 못했어요');
          return;
        }

        const companionSurfaceProposal = siblingProposals.find(
          (item): item is Extract<ChatProposal, { kind: 'a2ui_surface' }> =>
            item.kind === 'a2ui_surface' &&
            item.surface.schemaId === proposal.schema.schemaId &&
            item.surface.surfaceId === proposal.schema.targetSurfaceId,
        );
        const effectiveSurfaceId: A2UISurfaceId =
          companionSurfaceProposal?.surface.surfaceId ?? targetSurfaceId;
        const effectivePrevSurface = stateBefore.a2uiSurfaces[effectiveSurfaceId];
        const rawSurfaceToApply = companionSurfaceProposal
          ? companionSurfaceProposal.surface
          : !effectivePrevSurface ||
              effectivePrevSurface.schemaId !== savedSchema.schemaId
            ? buildDefaultSurfaceForSchema(savedSchema)
            : null;
        const surfaceToApply = rawSurfaceToApply
          ? prepareA2uiSurfaceForApply(effectivePrevSurface, rawSurfaceToApply)
          : null;

        let savedSurface: A2UISurface | null = null;
        if (surfaceToApply) {
          savedSurface = upsertA2uiSurface(surfaceToApply);
          if (!savedSurface) {
            // Rollback schema on companion surface failure
            if (prevSchema) {
              upsertDynamicFormSchema(prevSchema);
            } else {
              removeDynamicFormSchema(proposal.schema.schemaId);
            }
            toast.error('화면 구성을 추가하지 못해 변경을 취소했어요');
            return;
          }
        }

        const resolvedSurfaceId: A2UISurfaceId =
          savedSurface?.surfaceId ?? effectiveSurfaceId;

        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'dynamic_form_schema',
          entityKey: savedSchema.schemaId,
          appliedAt: savedSchema.updatedAt,
          appliedRevision: savedSchema.version,
          appliedUpdatedAt: savedSchema.updatedAt,
          ...(companionSurfaceProposal && savedSurface
            ? { linkedProposalId: companionSurfaceProposal.proposalId }
            : {}),
        });
        persistV3EntityToLocalHub(
          'dynamic_form_schema',
          savedSchema.schemaId,
          savedSchema,
          savedSchema.updatedAt,
        );

        if (savedSurface) {
          if (companionSurfaceProposal) {
            recordAppliedProposal({
              proposalId: companionSurfaceProposal.proposalId,
              kind: 'a2ui_surface',
              entityKey: savedSurface.surfaceId,
              appliedAt: savedSurface.updatedAt,
              appliedRevision: savedSurface.revision,
              appliedUpdatedAt: savedSurface.updatedAt,
              linkedProposalId: proposal.proposalId,
            });
          }
          persistV3EntityToLocalHub(
            'a2ui_surface',
            savedSurface.surfaceId,
            savedSurface,
            savedSurface.updatedAt,
          );
        }

        triggerHapticSuccess();
        toast.success(
          savedSurface
            ? `${SURFACE_LABELS[resolvedSurfaceId]}에 항목을 추가했어요`
            : `${SURFACE_LABELS[resolvedSurfaceId]} 폼 정의를 업데이트했어요 (기존 화면 구성 유지)`,
          {
            action: {
              label: '되돌리기',
              onClick: () => {
                const nowState = useWorkoutStore.getState();
                const currentSchema =
                  nowState.dynamicFormSchemas[savedSchema.schemaId];
                const currentSurface = nowState.a2uiSurfaces[resolvedSurfaceId];
                const schemaChanged =
                  !currentSchema ||
                  currentSchema.version !== savedSchema.version ||
                  currentSchema.updatedAt !== savedSchema.updatedAt;
                const surfaceChanged =
                  savedSurface !== null &&
                  (!currentSurface ||
                    currentSurface.revision !== savedSurface.revision ||
                    currentSurface.updatedAt !== savedSurface.updatedAt);
                if (schemaChanged || surfaceChanged) {
                  toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                  return;
                }

                if (prevSchema) {
                  const restoredSchema = upsertDynamicFormSchema({
                    ...prevSchema,
                    version: currentSchema.version + 1,
                    updatedAt: nextMonotonicIsoTimestamp(
                      currentSchema.updatedAt,
                      prevSchema.updatedAt,
                    ),
                  });
                  if (restoredSchema) {
                    persistV3EntityToLocalHub(
                      'dynamic_form_schema',
                      restoredSchema.schemaId,
                      restoredSchema,
                      restoredSchema.updatedAt,
                    );
                  }
                } else {
                  removeDynamicFormSchema(savedSchema.schemaId);
                  deleteV3EntityFromLocalHub(
                    'dynamic_form_schema',
                    savedSchema.schemaId,
                    nextMonotonicIsoTimestamp(currentSchema.updatedAt),
                  );
                }

                if (savedSurface && currentSurface) {
                  if (effectivePrevSurface) {
                    const restoredSurface = upsertA2uiSurface({
                      ...effectivePrevSurface,
                      revision: currentSurface.revision + 1,
                      updatedAt: nextMonotonicIsoTimestamp(
                        currentSurface.updatedAt,
                        effectivePrevSurface.updatedAt,
                      ),
                    });
                    if (restoredSurface) {
                      persistV3EntityToLocalHub(
                        'a2ui_surface',
                        restoredSurface.surfaceId,
                        restoredSurface,
                        restoredSurface.updatedAt,
                      );
                    }
                  } else {
                    removeA2uiSurface(resolvedSurfaceId);
                    deleteV3EntityFromLocalHub(
                      'a2ui_surface',
                      resolvedSurfaceId,
                      nextMonotonicIsoTimestamp(currentSurface.updatedAt),
                    );
                  }
                }

                removeAppliedProposal(proposal.proposalId);
                if (companionSurfaceProposal && savedSurface) {
                  removeAppliedProposal(companionSurfaceProposal.proposalId);
                }
                toast('화면 구성을 이전 상태로 되돌렸어요');
              },
            },
          },
        );
        return;
      }

      case 'a2ui_surface': {
        const surfaceId = proposal.surface.surfaceId;
        const prevSurface = stateBefore.a2uiSurfaces[surfaceId];

        const linkedSchemaProposal = proposal.surface.schemaId
          ? siblingProposals.find(
              (
                item,
              ): item is Extract<ChatProposal, { kind: 'dynamic_form_schema' }> =>
                item.kind === 'dynamic_form_schema' &&
                item.schema.schemaId === proposal.surface.schemaId,
            )
          : undefined;
        let prevLinkedSchema: DynamicFormSchemaDef | undefined;
        let savedLinkedSchema: DynamicFormSchemaDef | null = null;

        if (linkedSchemaProposal) {
          prevLinkedSchema =
            stateBefore.dynamicFormSchemas[linkedSchemaProposal.schema.schemaId];
          const preparedLinkedSchema = prepareDynamicFormSchemaForApply(
            prevLinkedSchema,
            linkedSchemaProposal.schema,
          );
          savedLinkedSchema = upsertDynamicFormSchema(preparedLinkedSchema);
          if (!savedLinkedSchema) {
            toast.error('연결된 폼 정의를 추가하지 못했어요');
            return;
          }
        }

        const preparedSurface = prepareA2uiSurfaceForApply(
          prevSurface,
          proposal.surface,
        );
        const savedSurface = upsertA2uiSurface(preparedSurface);
        if (!savedSurface) {
          // Rollback linked schema when surface validation/save fails
          if (savedLinkedSchema && linkedSchemaProposal) {
            if (prevLinkedSchema) {
              upsertDynamicFormSchema(prevLinkedSchema);
            } else {
              removeDynamicFormSchema(linkedSchemaProposal.schema.schemaId);
            }
          }
          toast.error('화면 구성을 적용하지 못했어요');
          return;
        }

        recordAppliedProposal({
          proposalId: proposal.proposalId,
          kind: 'a2ui_surface',
          entityKey: savedSurface.surfaceId,
          appliedAt: savedSurface.updatedAt,
          appliedRevision: savedSurface.revision,
          appliedUpdatedAt: savedSurface.updatedAt,
          ...(linkedSchemaProposal && savedLinkedSchema
            ? { linkedProposalId: linkedSchemaProposal.proposalId }
            : {}),
        });
        persistV3EntityToLocalHub(
          'a2ui_surface',
          savedSurface.surfaceId,
          savedSurface,
          savedSurface.updatedAt,
        );

        if (linkedSchemaProposal && savedLinkedSchema) {
          recordAppliedProposal({
            proposalId: linkedSchemaProposal.proposalId,
            kind: 'dynamic_form_schema',
            entityKey: savedLinkedSchema.schemaId,
            appliedAt: savedLinkedSchema.updatedAt,
            appliedRevision: savedLinkedSchema.version,
            appliedUpdatedAt: savedLinkedSchema.updatedAt,
            linkedProposalId: proposal.proposalId,
          });
          persistV3EntityToLocalHub(
            'dynamic_form_schema',
            savedLinkedSchema.schemaId,
            savedLinkedSchema,
            savedLinkedSchema.updatedAt,
          );
        }

        triggerHapticSuccess();
        toast.success(`${SURFACE_LABELS[surfaceId]}에 바로 추가했어요`, {
          action: {
            label: '되돌리기',
            onClick: () => {
              const nowState = useWorkoutStore.getState();
              const currentSurface = nowState.a2uiSurfaces[surfaceId];
              const currentLinkedSchema = savedLinkedSchema
                ? nowState.dynamicFormSchemas[savedLinkedSchema.schemaId]
                : undefined;
              const surfaceChanged =
                !currentSurface ||
                currentSurface.revision !== savedSurface.revision ||
                currentSurface.updatedAt !== savedSurface.updatedAt;
              const schemaChanged =
                savedLinkedSchema !== null &&
                (!currentLinkedSchema ||
                  currentLinkedSchema.version !== savedLinkedSchema.version ||
                  currentLinkedSchema.updatedAt !== savedLinkedSchema.updatedAt);
              if (surfaceChanged || schemaChanged) {
                toast('이후에 변경된 내용이 있어 되돌릴 수 없어요');
                return;
              }

              if (prevSurface) {
                const restoredSurface = upsertA2uiSurface({
                  ...prevSurface,
                  revision: currentSurface.revision + 1,
                  updatedAt: nextMonotonicIsoTimestamp(
                    currentSurface.updatedAt,
                    prevSurface.updatedAt,
                  ),
                });
                if (restoredSurface) {
                  persistV3EntityToLocalHub(
                    'a2ui_surface',
                    restoredSurface.surfaceId,
                    restoredSurface,
                    restoredSurface.updatedAt,
                  );
                }
              } else {
                removeA2uiSurface(surfaceId);
                deleteV3EntityFromLocalHub(
                  'a2ui_surface',
                  surfaceId,
                  nextMonotonicIsoTimestamp(currentSurface.updatedAt),
                );
              }

              if (savedLinkedSchema && currentLinkedSchema) {
                if (prevLinkedSchema) {
                  const restoredSchema = upsertDynamicFormSchema({
                    ...prevLinkedSchema,
                    version: currentLinkedSchema.version + 1,
                    updatedAt: nextMonotonicIsoTimestamp(
                      currentLinkedSchema.updatedAt,
                      prevLinkedSchema.updatedAt,
                    ),
                  });
                  if (restoredSchema) {
                    persistV3EntityToLocalHub(
                      'dynamic_form_schema',
                      restoredSchema.schemaId,
                      restoredSchema,
                      restoredSchema.updatedAt,
                    );
                  }
                } else {
                  removeDynamicFormSchema(savedLinkedSchema.schemaId);
                  deleteV3EntityFromLocalHub(
                    'dynamic_form_schema',
                    savedLinkedSchema.schemaId,
                    nextMonotonicIsoTimestamp(currentLinkedSchema.updatedAt),
                  );
                }
              }

              removeAppliedProposal(proposal.proposalId);
              if (linkedSchemaProposal && savedLinkedSchema) {
                removeAppliedProposal(linkedSchemaProposal.proposalId);
              }
              toast('화면 구성을 이전 상태로 되돌렸어요');
            },
          },
        });
      }
    }
  };

  const renderBody = () => {
    switch (proposal.kind) {
      case 'workout_plan': {
        const { plan } = proposal;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <Dumbbell className="h-3.5 w-3.5" aria-hidden="true" />
                <span>오늘 운동 제안</span>
              </span>
              <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                예상 {plan.estimatedMinutes}분, {plan.exercises.length}개 종목
              </span>
            </div>
            <div>
              <p className="text-[15px] font-bold text-[#191F28]">{plan.title}</p>
              <p className="mt-0.5 text-[13px] text-[#6B7684]">
                {plan.focusSummary}
              </p>
            </div>
            {plan.safetyBadges.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {plan.safetyBadges.map((badge) => (
                  <span
                    key={badge}
                    className="rounded-full bg-[#FFF4E5] px-2.5 py-0.5 text-[11px] font-bold text-[#B45309]"
                  >
                    {badge}
                  </span>
                ))}
              </div>
            ) : null}
            <ul className="space-y-1.5 rounded-[14px] bg-[#F2F4F6] p-3 text-[13px]">
              {plan.exercises.slice(0, 5).map((ex) => (
                <li
                  key={ex.exerciseId}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="truncate font-semibold text-[#191F28]">
                    {ex.name}
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-[12px] font-medium text-[#6B7684] tabular-nums">
                    {ex.sets}세트 {ex.repsRange}
                  </span>
                </li>
              ))}
            </ul>
          </>
        );
      }

      case 'workout_log_completion': {
        const { completion } = proposal;
        const stats = summarizeWorkoutLogCompletion(completion);
        const hasExistingForDate = weightLogs.some(
          (log) => log.dateISO === completion.dateISO,
        );
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F8F0] px-2.5 py-1 text-[11px] font-bold text-[#03B26C]">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>운동 완료 기록 반영</span>
                </span>
                {completion.sessionKind === 'pt' ? (
                  <span className="inline-flex items-center rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#0064FF]">
                    PT
                  </span>
                ) : null}
              </div>
              <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                {completion.dateISO}
                {completion.durationMinutes
                  ? `, ${completion.durationMinutes}분`
                  : ''}
              </span>
            </div>

            <div>
              <p className="text-[15px] font-bold text-[#191F28]">
                {completion.title}
              </p>
              <p className="mt-0.5 text-[13px] text-[#6B7684]">
                {proposal.summary}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
              <span className="rounded-full bg-[#F2F4F6] px-2.5 py-0.5 text-[11px] font-bold text-[#191F28]">
                {stats.exerciseCount}개 종목
              </span>
              <span className="rounded-full bg-[#F2F4F6] px-2.5 py-0.5 text-[11px] font-bold text-[#191F28]">
                {stats.setCount}세트
              </span>
              <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                총 볼륨 {stats.totalVolumeKg.toLocaleString()} kg
              </span>
              {hasExistingForDate && !applied ? (
                completion.mergeMode === 'append' ? (
                  <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                    기존 기록에 추가
                  </span>
                ) : (
                  <span className="rounded-full bg-[#FFF4E5] px-2.5 py-0.5 text-[11px] font-bold text-[#B45309]">
                    기존 기록 덮어쓰기
                  </span>
                )
              ) : !hasExistingForDate &&
                !applied &&
                completion.mergeMode === 'append' ? (
                <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                  기존 기록에 추가
                </span>
              ) : null}
            </div>

            <ul className="divide-y divide-[#E5E8EB]/70 rounded-[14px] bg-[#F2F4F6] px-3 py-1.5 text-[13px]">
              {completion.exercises.map((ex, idx) => (
                <li key={`${ex.exerciseId}-${idx}`} className="space-y-0.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-semibold text-[#191F28]">
                      {ex.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-[11px] font-bold text-[#4E5968] tabular-nums">
                      {ex.sets.length}세트
                    </span>
                  </div>
                  <p className="break-words text-[12px] font-medium text-[#4E5968] tabular-nums">
                    {formatCompletedExerciseSetsSummary(ex.sets)}
                  </p>
                  {ex.note ? (
                    <p className="break-words text-[11px] text-[#6B7684]">
                      메모: {ex.note}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>

            {completion.overallNotes ? (
              <p className="rounded-[12px] bg-[#F8FAFC] px-3 py-2 text-[12px] font-medium text-[#4E5968]">
                {completion.overallNotes}
              </p>
            ) : null}
          </>
        );
      }

      case 'meal_timeline': {
        const { timeline } = proposal;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <UtensilsCrossed className="h-3.5 w-3.5" aria-hidden="true" />
                <span>식단 시간표 재분배 제안</span>
              </span>
              <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                목표 {Math.round(timeline.targetCalories).toLocaleString()} kcal
              </span>
            </div>
            <p className="text-[13px] font-medium text-[#4E5968]">
              {proposal.summary}
            </p>
            <div className="divide-y divide-[#E5E8EB]/70 rounded-[14px] bg-[#F2F4F6] px-3 py-1.5 text-[13px]">
              {timeline.slots.map((slot) => {
                const slotKcal = Math.round(
                  slot.items.reduce((sum, item) => sum + item.calories, 0),
                );
                const itemsText =
                  slot.status === 'skipped'
                    ? '건너뜀'
                    : slot.items.map((item) => item.name).join(', ') || '메뉴 미정';
                return (
                  <div
                    key={slot.slotId}
                    className="flex items-start justify-between gap-2 py-2"
                  >
                    <span className="shrink-0 whitespace-nowrap font-semibold text-[#6B7684] tabular-nums">
                      {slot.timeHHMM} {slot.label}
                    </span>
                    <span className="min-w-0 break-words text-right font-semibold text-[#191F28] tabular-nums">
                      {itemsText}
                      {slot.status !== 'skipped' && slotKcal > 0
                        ? ` (${slotKcal} kcal)`
                        : ` (${SLOT_STATUS_LABEL[slot.status]})`}
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        );
      }

      case 'diet_profile': {
        const { profile } = proposal;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>맞춤 식단 목표</span>
              </span>
              <span className="text-[13px] font-bold text-[#0064FF] tabular-nums">
                {Math.round(profile.dailyCalories).toLocaleString()} kcal
              </span>
            </div>
            <p className="text-[14px] font-bold text-[#191F28]">
              {profile.goalSummary}
            </p>
            <div className="grid grid-cols-3 gap-2 rounded-[14px] bg-[#F2F4F6] p-3 text-center tabular-nums">
              <div>
                <p className="text-[11px] font-medium text-[#6B7684]">탄수</p>
                <p className="text-[14px] font-bold text-[#191F28]">
                  {Math.round(profile.carbsG)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium text-[#6B7684]">단백질</p>
                <p className="text-[14px] font-bold text-[#0064FF]">
                  {Math.round(profile.proteinG)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium text-[#6B7684]">지방</p>
                <p className="text-[14px] font-bold text-[#191F28]">
                  {Math.round(profile.fatG)}g
                </p>
              </div>
            </div>
          </>
        );
      }

      case 'cycle_direction': {
        const { proposal: cycle } = proposal;
        const meta = CYCLE_PHASE_META[cycle.recommendedPhase];
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span>사이클 방향 제안</span>
              </span>
              <span className="text-[12px] font-bold text-[#191F28] tabular-nums">
                {meta.label} {cycle.plannedWeeks}주
              </span>
            </div>
            <p className="text-[15px] font-bold text-[#191F28]">{cycle.title}</p>
            {cycle.rationaleMetrics.length > 0 ? (
              <ul className="space-y-1 rounded-[14px] bg-[#F2F4F6] p-3 text-[12px] text-[#4E5968]">
                {cycle.rationaleMetrics.map((metric) => (
                  <li key={metric}>{metric}</li>
                ))}
              </ul>
            ) : null}
          </>
        );
      }

      case 'dynamic_form_schema': {
        const { schema } = proposal;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>커스텀 입력 폼 제안</span>
              </span>
              <span className="text-[11px] font-semibold text-[#6B7684]">
                {SURFACE_LABELS[schema.targetSurfaceId]}
              </span>
            </div>
            <div>
              <p className="text-[15px] font-bold text-[#191F28]">{schema.title}</p>
              {schema.description ? (
                <p className="mt-0.5 text-[12px] text-[#6B7684]">
                  {schema.description}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {schema.fields.map((field) => (
                <span
                  key={field.key}
                  className="rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#191F28]"
                >
                  {field.label}
                </span>
              ))}
            </div>
          </>
        );
      }

      case 'a2ui_surface': {
        const { surface } = proposal;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>화면 커스터마이징 제안</span>
              </span>
              <span className="text-[11px] font-semibold text-[#6B7684]">
                {SURFACE_LABELS[surface.surfaceId]}
              </span>
            </div>
            <p className="text-[15px] font-bold text-[#191F28]">
              {surface.title ?? proposal.summary}
            </p>
            <p className="text-[13px] text-[#6B7684]">{proposal.summary}</p>
          </>
        );
      }
    }
  };

  const primaryCtaLabel = (() => {
    switch (proposal.kind) {
      case 'workout_plan':
        return '오늘 운동으로 적용하기';
      case 'workout_log_completion':
        return '운동 완료로 기록하기';
      case 'meal_timeline':
        return '오늘 식단에 바로 적용하기';
      case 'diet_profile':
        return '식단 목표로 저장하기';
      case 'cycle_direction':
        return '이번 사이클로 적용하기';
      case 'dynamic_form_schema':
      case 'a2ui_surface':
        return '화면에 바로 추가하기';
    }
  })();

  const canInlineUndoCompletion = Boolean(
    proposal.kind === 'workout_log_completion' &&
      applyStatus === 'applied' &&
      appliedRecord?.appliedSessionId &&
      appliedRecord.appliedUpdatedAt,
  );

  return (
    <div className="space-y-3 rounded-[18px] border border-[#E5E8EB] bg-white p-4">
      {renderBody()}

      <div className="flex flex-col gap-2 pt-1">
        <button
          type="button"
          disabled={applied}
          onClick={handleApply}
          className={`flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] px-4 text-[14px] font-bold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
            applied
              ? 'cursor-default bg-[#E8F3FF] text-[#0064FF]'
              : 'bg-[#0064FF] text-white hover:bg-[#1B64DA]'
          }`}
        >
          {applied ? (
            <>
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {applyStatus === 'superseded'
                  ? '적용됨 (이후 수정됨)'
                  : '적용 완료'}
              </span>
            </>
          ) : (
            <span>{primaryCtaLabel}</span>
          )}
        </button>

        {canInlineUndoCompletion && appliedRecord ? (
          <button
            type="button"
            onClick={() =>
              handleUndoWorkoutLogCompletion({
                appliedSessionId: appliedRecord.appliedSessionId!,
                appliedUpdatedAt: appliedRecord.appliedUpdatedAt!,
                previousWeightLogs: appliedRecord.previousWeightLogs ?? [],
              })
            }
            className="flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#4E5968] transition-colors hover:bg-[#E5E8EB] hover:text-[#191F28]"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>되돌리기</span>
          </button>
        ) : null}

        {!applied && onRetryPrompt ? (
          <button
            type="button"
            onClick={() =>
              onRetryPrompt(`${proposal.summary} 내용을 조금 다르게 다시 제안해줘`)
            }
            className="flex min-h-10 w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[12px] bg-[#E8F3FF]/70 px-3 text-[13px] font-semibold text-[#0064FF] transition-colors hover:bg-[#E8F3FF]"
          >
            다시 제안받기
          </button>
        ) : null}
      </div>
    </div>
  );
}

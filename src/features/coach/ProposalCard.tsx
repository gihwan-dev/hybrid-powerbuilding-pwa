import type {
  A2UISurfaceId,
  ChatProposal,
  DynamicFormSchemaDef,
} from '@liftlog/sync-protocol';
import {
  CheckCircle2,
  Compass,
  Dumbbell,
  LayoutGrid,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { toast } from 'sonner';
import { triggerHapticSuccess } from '../../components/ui';
import { CYCLE_PHASE_META } from '../../domain/mesocycle';
import { useWorkoutStore } from '../../store/workout-store';
import { buildDefaultSurfaceForSchema } from './chat-service';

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
  const a2uiSurfaces = useWorkoutStore((s) => s.a2uiSurfaces);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);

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
  const revertA2uiSurface = useWorkoutStore((s) => s.revertA2uiSurface);
  const removeA2uiSurface = useWorkoutStore((s) => s.removeA2uiSurface);

  // Derive applied/superseded state directly from persisted store so sibling cards, remounts, and newer revisions stay protected
  const applyStatus: 'available' | 'applied' | 'superseded' = (() => {
    switch (proposal.kind) {
      case 'workout_plan': {
        const current = dailyWorkoutPlans[proposal.plan.dateISO];
        if (!current) return 'available';
        if (
          current.revision === proposal.plan.revision &&
          current.generatedAt === proposal.plan.generatedAt &&
          current.title === proposal.plan.title
        ) {
          return 'applied';
        }
        if (current.revision >= proposal.plan.revision) {
          return 'superseded';
        }
        return 'available';
      }
      case 'meal_timeline': {
        const current = dailyMealTimelines[proposal.timeline.dateISO];
        if (!current) return 'available';
        if (
          current.revision === proposal.timeline.revision &&
          current.updatedAt === proposal.timeline.updatedAt
        ) {
          return 'applied';
        }
        if (current.revision >= proposal.timeline.revision) {
          return 'superseded';
        }
        return 'available';
      }
      case 'diet_profile': {
        if (!dietProfile) return 'available';
        if (
          dietProfile.updatedAt === proposal.profile.updatedAt &&
          dietProfile.dailyCalories === proposal.profile.dailyCalories &&
          dietProfile.goalSummary === proposal.profile.goalSummary
        ) {
          return 'applied';
        }
        if (
          Date.parse(dietProfile.updatedAt) >
          Date.parse(proposal.profile.updatedAt)
        ) {
          return 'superseded';
        }
        return 'available';
      }
      case 'cycle_direction': {
        return activeCycle?.proposalId === proposal.proposal.proposalId
          ? 'applied'
          : 'available';
      }
      case 'dynamic_form_schema': {
        const current = dynamicFormSchemas[proposal.schema.schemaId];
        if (!current) return 'available';
        if (
          current.version === proposal.schema.version &&
          current.updatedAt === proposal.schema.updatedAt
        ) {
          return 'applied';
        }
        if (current.version > proposal.schema.version) {
          return 'superseded';
        }
        return 'available';
      }
      case 'a2ui_surface': {
        const current = a2uiSurfaces[proposal.surface.surfaceId];
        if (!current) return 'available';
        if (
          current.revision === proposal.surface.revision &&
          current.updatedAt === proposal.surface.updatedAt
        ) {
          return 'applied';
        }
        if (current.revision > proposal.surface.revision) {
          return 'superseded';
        }
        return 'available';
      }
    }
  })();

  const applied = applyStatus !== 'available';

  const handleApply = () => {
    if (applied) return;
    const stateBefore = useWorkoutStore.getState();

    switch (proposal.kind) {
      case 'workout_plan': {
        const prevPlan = stateBefore.dailyWorkoutPlans[proposal.plan.dateISO];
        const saved = upsertDailyWorkoutPlan(proposal.plan);
        if (!saved) {
          toast.error('운동 계획을 적용하지 못했어요');
          return;
        }
        triggerHapticSuccess();
        toast.success('오늘 운동으로 적용했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              if (prevPlan) {
                upsertDailyWorkoutPlan(prevPlan);
              } else {
                removeDailyWorkoutPlan(proposal.plan.dateISO);
              }
              toast('이전 운동 계획으로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'meal_timeline': {
        const prevTimeline =
          stateBefore.dailyMealTimelines[proposal.timeline.dateISO];
        const saved = upsertDailyMealTimeline(proposal.timeline);
        if (!saved) {
          toast.error('식단 시간표를 적용하지 못했어요');
          return;
        }
        triggerHapticSuccess();
        toast.success('오늘 식단 시간표에 적용했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              if (prevTimeline) {
                upsertDailyMealTimeline(prevTimeline);
              } else {
                removeDailyMealTimeline(proposal.timeline.dateISO);
              }
              toast('이전 식단 시간표로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'diet_profile': {
        const prevProfile = stateBefore.dietProfile;
        const saved = setDietProfile(proposal.profile);
        if (!saved) {
          toast.error('식단 목표를 저장하지 못했어요');
          return;
        }
        triggerHapticSuccess();
        toast.success('식단 목표 프로필을 저장했어요', {
          action: {
            label: '되돌리기',
            onClick: () => {
              setDietProfile(prevProfile);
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
        triggerHapticSuccess();
        toast.success(
          `${CYCLE_PHASE_META[created.phase].label} ${created.plannedWeeks}주 사이클을 적용했어요`,
          {
            action: {
              label: '되돌리기',
              onClick: () => {
                applyRelayStatePatch(() => ({
                  activeCycle: prevActiveCycle,
                  cycleHistory: prevHistory,
                  dismissedCycleProposalIds: prevDismissed,
                }));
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
        const prevSurface = stateBefore.a2uiSurfaces[targetSurfaceId];

        const savedSchema = upsertDynamicFormSchema(proposal.schema);
        if (!savedSchema) {
          toast.error('커스텀 폼 정의를 추가하지 못했어요');
          return;
        }

        const companionSurfaceProposal = siblingProposals.find(
          (item): item is Extract<ChatProposal, { kind: 'a2ui_surface' }> =>
            item.kind === 'a2ui_surface' &&
            item.surface.schemaId === proposal.schema.schemaId,
        );
        const surfaceToApply = companionSurfaceProposal
          ? companionSurfaceProposal.surface
          : !prevSurface || prevSurface.schemaId !== savedSchema.schemaId
            ? {
                ...buildDefaultSurfaceForSchema(savedSchema),
                revision: Math.max(
                  savedSchema.version,
                  (prevSurface?.revision ?? 0) + 1,
                ),
              }
            : null;

        let appliedSurface = false;
        if (surfaceToApply) {
          const savedSurface = upsertA2uiSurface(surfaceToApply);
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
          appliedSurface = true;
        }

        triggerHapticSuccess();
        toast.success(
          appliedSurface
            ? `${SURFACE_LABELS[targetSurfaceId]}에 항목을 추가했어요`
            : `${SURFACE_LABELS[targetSurfaceId]} 폼 정의를 업데이트했어요 (기존 화면 구성 유지)`,
          {
            action: {
              label: '되돌리기',
              onClick: () => {
                if (prevSchema) {
                  upsertDynamicFormSchema(prevSchema);
                } else {
                  removeDynamicFormSchema(proposal.schema.schemaId);
                }
                if (appliedSurface) {
                  if (prevSurface) {
                    revertA2uiSurface(targetSurfaceId);
                  } else {
                    removeA2uiSurface(targetSurfaceId);
                  }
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
        let appliedLinkedSchema = false;

        if (linkedSchemaProposal) {
          prevLinkedSchema =
            stateBefore.dynamicFormSchemas[linkedSchemaProposal.schema.schemaId];
          const savedSchema = upsertDynamicFormSchema(
            linkedSchemaProposal.schema,
          );
          if (!savedSchema) {
            toast.error('연결된 폼 정의를 추가하지 못했어요');
            return;
          }
          appliedLinkedSchema = true;
        }

        const savedSurface = upsertA2uiSurface(proposal.surface);
        if (!savedSurface) {
          // Rollback linked schema when surface validation/save fails
          if (appliedLinkedSchema && linkedSchemaProposal) {
            if (prevLinkedSchema) {
              upsertDynamicFormSchema(prevLinkedSchema);
            } else {
              removeDynamicFormSchema(linkedSchemaProposal.schema.schemaId);
            }
          }
          toast.error('화면 구성을 적용하지 못했어요');
          return;
        }

        triggerHapticSuccess();
        toast.success(`${SURFACE_LABELS[surfaceId]}에 바로 추가했어요`, {
          action: {
            label: '되돌리기',
            onClick: () => {
              if (prevSurface) {
                revertA2uiSurface(surfaceId);
              } else {
                removeA2uiSurface(surfaceId);
              }
              if (appliedLinkedSchema && linkedSchemaProposal) {
                if (prevLinkedSchema) {
                  upsertDynamicFormSchema(prevLinkedSchema);
                } else {
                  removeDynamicFormSchema(linkedSchemaProposal.schema.schemaId);
                }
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
                  ? '이미 적용됨 (상위 수정됨)'
                  : '적용 완료'}
              </span>
            </>
          ) : (
            <span>{primaryCtaLabel}</span>
          )}
        </button>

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

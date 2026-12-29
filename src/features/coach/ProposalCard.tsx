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
import { useState } from 'react';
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
  const [applied, setApplied] = useState(false);

  const upsertDailyWorkoutPlan = useWorkoutStore((s) => s.upsertDailyWorkoutPlan);
  const upsertDailyMealTimeline = useWorkoutStore((s) => s.upsertDailyMealTimeline);
  const setDietProfile = useWorkoutStore((s) => s.setDietProfile);
  const acceptCycleProposal = useWorkoutStore((s) => s.acceptCycleProposal);
  const upsertDynamicFormSchema = useWorkoutStore((s) => s.upsertDynamicFormSchema);
  const removeDynamicFormSchema = useWorkoutStore((s) => s.removeDynamicFormSchema);
  const upsertA2uiSurface = useWorkoutStore((s) => s.upsertA2uiSurface);
  const revertA2uiSurface = useWorkoutStore((s) => s.revertA2uiSurface);
  const removeA2uiSurface = useWorkoutStore((s) => s.removeA2uiSurface);

  const handleApply = () => {
    switch (proposal.kind) {
      case 'workout_plan': {
        const saved = upsertDailyWorkoutPlan(proposal.plan);
        if (saved) {
          triggerHapticSuccess();
          setApplied(true);
          toast.success('오늘 운동으로 적용했어요');
        } else {
          toast.error('운동 계획을 적용하지 못했어요');
        }
        return;
      }

      case 'meal_timeline': {
        const saved = upsertDailyMealTimeline(proposal.timeline);
        if (saved) {
          triggerHapticSuccess();
          setApplied(true);
          toast.success('오늘 식단 시간표에 적용했어요');
        } else {
          toast.error('식단 시간표를 적용하지 못했어요');
        }
        return;
      }

      case 'diet_profile': {
        const saved = setDietProfile(proposal.profile);
        if (saved) {
          triggerHapticSuccess();
          setApplied(true);
          toast.success('식단 목표 프로필을 저장했어요');
        } else {
          toast.error('식단 목표를 저장하지 못했어요');
        }
        return;
      }

      case 'cycle_direction': {
        const created = acceptCycleProposal(proposal.proposal);
        if (created) {
          triggerHapticSuccess();
          setApplied(true);
          toast.success(
            `${CYCLE_PHASE_META[created.phase].label} ${created.plannedWeeks}주 사이클을 적용했어요`,
          );
        } else {
          toast.error('사이클을 적용하지 못했어요');
        }
        return;
      }

      case 'dynamic_form_schema': {
        const stateBefore = useWorkoutStore.getState();
        const prevSchema = stateBefore.dynamicFormSchemas[proposal.schema.schemaId];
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
          : !prevSurface
            ? buildDefaultSurfaceForSchema(savedSchema)
            : null;
        if (surfaceToApply) {
          upsertA2uiSurface(surfaceToApply);
        }

        triggerHapticSuccess();
        setApplied(true);
        toast.success(`${SURFACE_LABELS[targetSurfaceId]}에 항목을 추가했어요`, {
          action: {
            label: '되돌리기',
            onClick: () => {
              if (prevSchema) {
                upsertDynamicFormSchema(prevSchema);
              } else {
                removeDynamicFormSchema(proposal.schema.schemaId);
              }
              if (surfaceToApply) {
                if (prevSurface) {
                  revertA2uiSurface(targetSurfaceId);
                } else {
                  removeA2uiSurface(targetSurfaceId);
                }
              }
              setApplied(false);
              toast('화면 구성을 이전 상태로 되돌렸어요');
            },
          },
        });
        return;
      }

      case 'a2ui_surface': {
        const stateBefore = useWorkoutStore.getState();
        const surfaceId = proposal.surface.surfaceId;
        const prevSurface = stateBefore.a2uiSurfaces[surfaceId];

        const linkedSchemaProposal = proposal.surface.schemaId
          ? siblingProposals.find(
              (item): item is Extract<ChatProposal, { kind: 'dynamic_form_schema' }> =>
                item.kind === 'dynamic_form_schema' &&
                item.schema.schemaId === proposal.surface.schemaId,
            )
          : undefined;
        let prevLinkedSchema: DynamicFormSchemaDef | undefined;
        if (linkedSchemaProposal) {
          prevLinkedSchema =
            stateBefore.dynamicFormSchemas[linkedSchemaProposal.schema.schemaId];
          upsertDynamicFormSchema(linkedSchemaProposal.schema);
        }

        const savedSurface = upsertA2uiSurface(proposal.surface);
        if (!savedSurface) {
          toast.error('화면 구성을 적용하지 못했어요');
          return;
        }

        triggerHapticSuccess();
        setApplied(true);
        toast.success(`${SURFACE_LABELS[surfaceId]}에 바로 추가했어요`, {
          action: {
            label: '되돌리기',
            onClick: () => {
              if (prevSurface) {
                revertA2uiSurface(surfaceId);
              } else {
                removeA2uiSurface(surfaceId);
              }
              if (linkedSchemaProposal) {
                if (prevLinkedSchema) {
                  upsertDynamicFormSchema(prevLinkedSchema);
                } else {
                  removeDynamicFormSchema(linkedSchemaProposal.schema.schemaId);
                }
              }
              setApplied(false);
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
              <p className="mt-0.5 text-[13px] text-[#6B7684]">{plan.focusSummary}</p>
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
                    <span className="text-right font-semibold text-[#191F28] tabular-nums">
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
            <div className="flex items-center justify-between gap-2">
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
            <div className="flex items-center justify-between gap-2">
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
            <div className="flex items-center justify-between gap-2">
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
            <div className="flex items-center justify-between gap-2">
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
              ? 'bg-[#E8F3FF] text-[#0064FF] cursor-default'
              : 'bg-[#0064FF] text-white hover:bg-[#1B64DA]'
          }`}
        >
          {applied ? (
            <>
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>적용 완료</span>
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

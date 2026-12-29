import {
  TIME_HHMM_REGEX,
  type DailyMealTimeline,
  type DietProfile,
  type MealSlot,
  type MealSlotItem,
} from '@liftlog/sync-protocol';
import { Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AnimatedTabs,
  BottomSheet,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import { useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import {
  persistV3EntityToLocalHub,
  sendCoachChatMessage,
  useAiGenerationStore,
  useElapsedSeconds,
} from '../coach/chat-service';
import {
  createMealSlotId,
  sortMealSlots,
  summarizeMealTimeline,
  upsertSlotInTimeline,
} from './meal-timeline-utils';

export interface MealAdjustSheetProps {
  open: boolean;
  onClose: () => void;
  dateISO: string;
  timeline?: DailyMealTimeline;
  slot: MealSlot | null;
  dietProfile: DietProfile | null;
  defaultTab?: 'ai' | 'manual';
  onAiRequestSent?: () => void;
}

const SITUATION_CHIPS = [
  '못 먹었어요 (건너뛰기)',
  '다른 메뉴 먹었어요',
  '양이 적었어요',
  '과식했어요',
] as const;

interface EditableItemDraft {
  id: string;
  name: string;
  amountText: string;
  calories: string;
  carbsG: string;
  proteinG: string;
  fatG: string;
}

function toItemDrafts(items: readonly MealSlotItem[]): EditableItemDraft[] {
  if (items.length === 0) {
    return [
      {
        id: 'item_0',
        name: '',
        amountText: '1인분',
        calories: '0',
        carbsG: '0',
        proteinG: '0',
        fatG: '0',
      },
    ];
  }
  return items.map((item, idx) => ({
    id: `item_${idx}`,
    name: item.name,
    amountText: item.amountText,
    calories: String(Math.round(item.calories)),
    carbsG: String(Math.round(item.carbsG)),
    proteinG: String(Math.round(item.proteinG)),
    fatG: String(Math.round(item.fatG)),
  }));
}

export function MealAdjustSheet({
  open,
  onClose,
  dateISO,
  timeline,
  slot,
  dietProfile,
  defaultTab = 'ai',
  onAiRequestSent,
}: MealAdjustSheetProps) {
  const upsertDailyMealTimeline = useWorkoutStore(
    (s) => s.upsertDailyMealTimeline,
  );

  const isCreatingNew = slot === null;
  const [activeTab, setActiveTab] = useState<'ai' | 'manual'>(
    isCreatingNew ? 'manual' : defaultTab,
  );

  const [selectedSituation, setSelectedSituation] = useState<string>(
    SITUATION_CHIPS[0],
  );
  const [aiNote, setAiNote] = useState('');
  const [isSendingAi, setIsSendingAi] = useState(false);
  const [sendingStartedAtMs, setSendingStartedAtMs] = useState<number | null>(
    null,
  );
  const mealTask = useAiGenerationStore((s) => s.meal);
  const isAiAdjustBusy = isSendingAi || Boolean(mealTask?.active);
  const aiAdjustElapsed = useElapsedSeconds(
    isAiAdjustBusy
      ? (mealTask?.startedAtMs ?? sendingStartedAtMs ?? Date.now())
      : null,
  );

  const [timeDraft, setTimeDraft] = useState('12:30');
  const [labelDraft, setLabelDraft] = useState('점심');
  const [itemDrafts, setItemDrafts] = useState<EditableItemDraft[]>([]);
  const [manualError, setManualError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(slot === null ? 'manual' : defaultTab);
    setSelectedSituation(SITUATION_CHIPS[0]);
    setAiNote('');
    setManualError(null);

    if (slot) {
      setTimeDraft(slot.timeHHMM);
      setLabelDraft(slot.label);
      setItemDrafts(toItemDrafts(slot.items));
    } else {
      setTimeDraft('15:00');
      setLabelDraft('간식');
      setItemDrafts(toItemDrafts([]));
    }
  }, [open, slot, defaultTab]);

  const remainingSlotTimesText = useMemo(() => {
    if (!timeline || !slot) return '남은 시간표의 탄단지를 자동으로 맞춰드려요';
    const remainingTimes = sortMealSlots(timeline.slots)
      .filter(
        (s) =>
          s.slotId !== slot.slotId &&
          s.status !== 'completed' &&
          s.status !== 'skipped',
      )
      .map((s) => s.timeHHMM);
    if (remainingTimes.length === 0) {
      return '오늘 남은 끼니 탄단지와 총 열량을 자동으로 맞춰드려요';
    }
    return `남은 ${remainingTimes.join(', ')} 시간표의 탄단지를 자동으로 맞춰드려요`;
  }, [timeline, slot]);

  const handleSendAiRedistribution = async () => {
    if (isAiAdjustBusy) return;
    triggerHapticLight();
    setIsSendingAi(true);
    setSendingStartedAtMs(Date.now());
    try {
      const slotDesc = slot ? `${slot.timeHHMM} ${slot.label}` : '오늘 식단';
      const summary = timeline ? summarizeMealTimeline(timeline) : null;
      const remainingText = summary
        ? `현재 남은 목표: ${summary.remaining.calories}kcal (탄수 ${summary.remaining.carbsG}g, 단백질 ${summary.remaining.proteinG}g, 지방 ${summary.remaining.fatG}g)`
        : '';
      const detailText = aiNote.trim() ? ` 상세 내용: ${aiNote.trim()}` : '';
      const prompt = `${dateISO} ${slotDesc} 상황: ${selectedSituation}.${detailText} ${remainingText} 남은 시간표 식단을 재분배해줘.`.trim();

      const sent = await sendCoachChatMessage({
        text: prompt,
        dateISO,
        contextHint: `meal_adjust:${slot?.slotId ?? 'new'}`,
      });
      if (!sent) {
        return;
      }
      toast.success('AI 코치에게 남은 식단 재분배를 요청했어요');
      onClose();
      onAiRequestSent?.();
    } finally {
      setIsSendingAi(false);
      setSendingStartedAtMs(null);
    }
  };

  const handleUpdateItem = (
    itemId: string,
    field: keyof Omit<EditableItemDraft, 'id'>,
    value: string,
  ) => {
    setManualError(null);
    setItemDrafts((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, [field]: value } : item,
      ),
    );
  };

  const handleAddItem = () => {
    triggerHapticLight();
    setItemDrafts((prev) => [
      ...prev,
      {
        id: `item_${Date.now()}_${prev.length}`,
        name: '',
        amountText: '1개',
        calories: '0',
        carbsG: '0',
        proteinG: '0',
        fatG: '0',
      },
    ]);
  };

  const handleRemoveItem = (itemId: string) => {
    triggerHapticLight();
    setItemDrafts((prev) => prev.filter((item) => item.id !== itemId));
  };

  const handleSkipMeal = () => {
    if (!slot) return;
    const skippedSlot: MealSlot = {
      ...slot,
      status: 'skipped',
      adjustedBy: 'manual',
      note: '직접 건너뛰기 선택',
    };
    const nextTimeline = upsertSlotInTimeline(
      timeline,
      dateISO,
      skippedSlot,
      dietProfile,
    );
    const saved = upsertDailyMealTimeline(nextTimeline);
    if (saved) {
      persistV3EntityToLocalHub(
        'daily_meal_timeline',
        saved.dateISO,
        saved,
        saved.updatedAt,
      );
      triggerHapticSuccess();
      toast.success(`${slot.timeHHMM} ${slot.label} 끼니를 건너뛰었어요`);
      onClose();
    } else {
      setManualError('식단 변경 내용을 저장하지 못했어요');
    }
  };

  const handleSaveManual = () => {
    const cleanTime = timeDraft.trim();
    const cleanLabel = labelDraft.trim();
    if (!TIME_HHMM_REGEX.test(cleanTime)) {
      setManualError('시간은 HH:MM 형식으로 입력해 주세요 (예: 12:30)');
      return;
    }
    if (!cleanLabel) {
      setManualError('슬롯 이름을 입력해 주세요 (예: 점심)');
      return;
    }

    const parsedItems: MealSlotItem[] = [];
    for (const draft of itemDrafts) {
      const name = draft.name.trim();
      if (!name) continue;
      const calories = Number(draft.calories);
      const carbsG = Number(draft.carbsG);
      const proteinG = Number(draft.proteinG);
      const fatG = Number(draft.fatG);
      if (
        !Number.isFinite(calories) ||
        calories < 0 ||
        !Number.isFinite(carbsG) ||
        carbsG < 0 ||
        !Number.isFinite(proteinG) ||
        proteinG < 0 ||
        !Number.isFinite(fatG) ||
        fatG < 0
      ) {
        setManualError('열량과 탄단지는 0 이상의 숫자로 입력해 주세요');
        return;
      }
      parsedItems.push({
        name,
        amountText: draft.amountText.trim() || '1회분',
        calories,
        carbsG,
        proteinG,
        fatG,
      });
    }

    if (parsedItems.length === 0) {
      setManualError('최소 1개 이상의 음식 이름을 입력해 주세요');
      return;
    }

    const nextSlot: MealSlot = {
      slotId: slot?.slotId ?? createMealSlotId(),
      timeHHMM: cleanTime,
      label: cleanLabel,
      items: parsedItems,
      status: slot
        ? slot.status === 'completed'
          ? 'completed'
          : 'adjusted'
        : 'upcoming',
      adjustedBy: 'manual',
    };

    const nextTimeline = upsertSlotInTimeline(
      timeline,
      dateISO,
      nextSlot,
      dietProfile,
    );
    const saved = upsertDailyMealTimeline(nextTimeline);
    if (!saved) {
      setManualError('식단 시간표를 저장하지 못했어요. 입력 범위를 확인해 주세요');
      return;
    }
    persistV3EntityToLocalHub(
      'daily_meal_timeline',
      saved.dateISO,
      saved,
      saved.updatedAt,
    );

    triggerHapticSuccess();
    toast.success(`${cleanTime} ${cleanLabel} 식단을 저장했어요`);
    onClose();
  };

  const sheetTitle = slot
    ? `${slot.timeHHMM} ${slot.label} 조정하기`
    : '새 식사 시간 슬롯 추가';

  return (
    <BottomSheet open={open} onClose={onClose} title={sheetTitle}>
      <div className="space-y-4 pb-2">
        <AnimatedTabs
          ariaLabel="식단 조정 방식 선택"
          layoutGroupId="meal-adjust-tabs"
          value={activeTab}
          onChange={setActiveTab}
          items={[
            { value: 'ai', label: 'AI에게 조정 요청' },
            { value: 'manual', label: '직접 수정하기' },
          ]}
        />

        {activeTab === 'ai' ? (
          <div className="space-y-4">
            <div
              role="group"
              aria-label="상황 빠른 선택"
              className="grid grid-cols-2 gap-2"
            >
              {SITUATION_CHIPS.map((chip) => {
                const isSelected = selectedSituation === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      triggerHapticLight();
                      setSelectedSituation(chip);
                    }}
                    className={`min-h-12 cursor-pointer rounded-[14px] border px-3.5 py-2.5 text-left text-[13px] font-bold transition-colors ${
                      isSelected
                        ? 'border-[#0064FF] bg-[#E8F3FF] text-[#0064FF]'
                        : 'border-transparent bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="meal-adjust-ai-note"
                className="block text-[12px] font-semibold text-[#6B7684]"
              >
                자세한 상황을 알려주시면 더 정확해요
              </label>
              <input
                id="meal-adjust-ai-note"
                type="text"
                value={aiNote}
                onChange={(event) => setAiNote(event.target.value)}
                placeholder="예: 편의점에서 김밥 1줄이랑 두유 먹었어"
                className="min-h-12 w-full rounded-[14px] border border-[#E5E8EB] bg-[#F2F4F6] px-4 text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:border-[#0064FF] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 rounded-[14px] bg-[#E8F3FF]/60 px-3.5 py-3 text-[12px] font-semibold text-[#0064FF]">
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="tabular-nums">{remainingSlotTimesText}</p>
            </div>

            <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={() => setActiveTab('manual')}
                className="min-h-12 min-w-0 shrink-0 cursor-pointer whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
              >
                수동으로 바꾸기
              </button>
              <button
                type="button"
                disabled={isAiAdjustBusy}
                onClick={() => void handleSendAiRedistribution()}
                className="inline-flex min-h-12 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-70"
              >
                {isAiAdjustBusy ? (
                  <>
                    <Loader2
                      className="h-4 w-4 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      AI가 남은 식단을 재분배하고 있어요 ({aiAdjustElapsed}초)
                    </span>
                  </>
                ) : (
                  <span>AI로 남은 식단 재분배하기</span>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="meal-slot-time"
                  className="block text-[12px] font-semibold text-[#6B7684]"
                >
                  식사 시간 (HH:MM)
                </label>
                <input
                  id="meal-slot-time"
                  type="text"
                  value={timeDraft}
                  onChange={(event) => {
                    setTimeDraft(event.target.value);
                    setManualError(null);
                  }}
                  placeholder="12:30"
                  className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3 text-[15px] font-bold text-[#191F28] tabular-nums focus:bg-white focus:outline-2 focus:outline-[#0064FF]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="meal-slot-label"
                  className="block text-[12px] font-semibold text-[#6B7684]"
                >
                  슬롯 이름
                </label>
                <input
                  id="meal-slot-label"
                  type="text"
                  value={labelDraft}
                  onChange={(event) => {
                    setLabelDraft(event.target.value);
                    setManualError(null);
                  }}
                  placeholder="점심"
                  className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3 text-[15px] font-bold text-[#191F28] focus:bg-white focus:outline-2 focus:outline-[#0064FF]"
                />
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-bold text-[#191F28]">
                  음식 항목
                </span>
                <button
                  type="button"
                  onClick={handleAddItem}
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 text-[12px] font-bold text-[#0064FF]"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>음식 추가</span>
                </button>
              </div>

              {itemDrafts.map((item, idx) => (
                <div
                  key={item.id}
                  className="space-y-2 rounded-[16px] bg-[#F2F4F6] p-3"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={item.name}
                      aria-label={`음식 ${idx + 1} 이름`}
                      onChange={(e) =>
                        handleUpdateItem(item.id, 'name', e.target.value)
                      }
                      placeholder="음식 이름 (예: 닭가슴살)"
                      className="min-h-10 min-w-0 flex-1 rounded-[10px] bg-white px-3 text-[14px] font-semibold text-[#191F28]"
                    />
                    <input
                      type="text"
                      value={item.amountText}
                      aria-label={`음식 ${idx + 1} 양`}
                      onChange={(e) =>
                        handleUpdateItem(item.id, 'amountText', e.target.value)
                      }
                      placeholder="150g"
                      className="min-h-10 w-20 shrink-0 rounded-[10px] bg-white px-2.5 text-[13px] text-[#191F28]"
                    />
                    {itemDrafts.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`음식 ${idx + 1} 삭제`}
                        onClick={() => handleRemoveItem(item.id)}
                        className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[10px] bg-white text-[#6B7684] hover:text-[#DC2626]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 tabular-nums">
                    <label className="space-y-0.5 text-[11px] font-semibold text-[#6B7684]">
                      <span>칼로리</span>
                      <input
                        type="number"
                        min={0}
                        aria-label={`음식 ${idx + 1} 칼로리`}
                        value={item.calories}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'calories', e.target.value)
                        }
                        className="min-h-9 w-full rounded-[10px] bg-white px-2 text-right text-[13px] font-bold text-[#191F28]"
                      />
                    </label>
                    <label className="space-y-0.5 text-[11px] font-semibold text-[#6B7684]">
                      <span>탄수(g)</span>
                      <input
                        type="number"
                        min={0}
                        aria-label={`음식 ${idx + 1} 탄수`}
                        value={item.carbsG}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'carbsG', e.target.value)
                        }
                        className="min-h-9 w-full rounded-[10px] bg-white px-2 text-right text-[13px] font-bold text-[#191F28]"
                      />
                    </label>
                    <label className="space-y-0.5 text-[11px] font-semibold text-[#6B7684]">
                      <span>단백질(g)</span>
                      <input
                        type="number"
                        min={0}
                        aria-label={`음식 ${idx + 1} 단백질`}
                        value={item.proteinG}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'proteinG', e.target.value)
                        }
                        className="min-h-9 w-full rounded-[10px] bg-white px-2 text-right text-[13px] font-bold text-[#191F28]"
                      />
                    </label>
                    <label className="space-y-0.5 text-[11px] font-semibold text-[#6B7684]">
                      <span>지방(g)</span>
                      <input
                        type="number"
                        min={0}
                        aria-label={`음식 ${idx + 1} 지방`}
                        value={item.fatG}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'fatG', e.target.value)
                        }
                        className="min-h-9 w-full rounded-[10px] bg-white px-2 text-right text-[13px] font-bold text-[#191F28]"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            {manualError ? (
              <p
                role="alert"
                className="rounded-[12px] bg-[#FEE2E2] px-3.5 py-2.5 text-[13px] font-semibold text-[#B91C1C]"
              >
                {manualError}
              </p>
            ) : null}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleSaveManual}
                className="min-h-12 w-full cursor-pointer whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
              >
                저장하기
              </button>
              {slot ? (
                <button
                  type="button"
                  onClick={handleSkipMeal}
                  className="min-h-11 w-full cursor-pointer whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#6B7684] transition-colors hover:bg-[#E5E8EB]"
                >
                  이번 끼니 건너뛰기
                </button>
              ) : null}
            </div>
          </div>
        )}

        <A2UISurfaceSlot
          surfaceId="meal_adjust"
          dateISO={dateISO}
          onSendChatIntent={(text) => {
            void sendCoachChatMessage({ text, dateISO });
            onClose();
            onAiRequestSent?.();
          }}
        />
      </div>
    </BottomSheet>
  );
}

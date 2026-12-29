import {
  COACH_MEMORY_CATEGORIES,
  type CoachMemoryCategory,
  type CoachMemoryItem,
} from '@liftlog/sync-protocol';
import {
  Check,
  Edit3,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  BottomSheet,
  OverlayScrollArea,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../services/hub-local-client';
import { useWorkoutStore } from '../../store/workout-store';
import {
  clearCoachMemoryLocalDeletion,
  markCoachMemoryLocallyDeleted,
} from './chat-service';

export const COACH_MEMORY_CATEGORY_LABELS: Record<CoachMemoryCategory, string> = {
  preference: '선호',
  diet_habit: '식단 습관',
  injury_constraint: '관절/부상',
  schedule: '일정 패턴',
  training_note: '운동 메모',
  goal_context: '목표 맥락',
};

export interface CoachMemorySheetProps {
  open: boolean;
  onClose: () => void;
}

function createMemoryId(): string {
  const rand =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `mem_user_${rand}`;
}

export function CoachMemorySheet({ open, onClose }: CoachMemorySheetProps) {
  const coachMemories = useWorkoutStore((s) => s.coachMemories);
  const upsertCoachMemory = useWorkoutStore((s) => s.upsertCoachMemory);
  const removeCoachMemory = useWorkoutStore((s) => s.removeCoachMemory);
  const togglePinCoachMemory = useWorkoutStore((s) => s.togglePinCoachMemory);
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubBaseUrl = useHubDetectionStore((s) => s.baseUrl);

  const [selectedCategory, setSelectedCategory] = useState<
    CoachMemoryCategory | 'all'
  >('all');
  const [isAdding, setIsAdding] = useState(false);
  const [newCategory, setNewCategory] =
    useState<CoachMemoryCategory>('preference');
  const [newContent, setNewContent] = useState('');
  const [newPinned, setNewPinned] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] =
    useState<CoachMemoryCategory>('preference');
  const [editContent, setEditContent] = useState('');

  const activeMemories = useMemo(() => {
    return coachMemories
      .filter((item) => !item.archived)
      .filter((item) =>
        selectedCategory === 'all' ? true : item.category === selectedCategory,
      )
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [coachMemories, selectedCategory]);

  const totalActiveCount = useMemo(
    () => coachMemories.filter((m) => !m.archived).length,
    [coachMemories],
  );

  const handleAddMemory = () => {
    const trimmed = newContent.trim();
    if (!trimmed) {
      toast.error('기억할 내용을 입력해 주세요');
      return;
    }
    const nowIso = new Date().toISOString();
    const saved = upsertCoachMemory({
      memoryId: createMemoryId(),
      category: newCategory,
      content: trimmed.slice(0, 240),
      source: 'user',
      pinned: newPinned,
      updatedAt: nowIso,
    });
    if (!saved) {
      toast.error('허용되지 않는 형식이나 민감한 값이 포함되어 저장할 수 없어요');
      return;
    }
    clearCoachMemoryLocalDeletion(saved.memoryId);
    if (hubDetected && hubBaseUrl) {
      void hubLocalClient.upsertCoachMemory(hubBaseUrl, saved).catch(() => {});
    }
    triggerHapticSuccess();
    setNewContent('');
    setNewPinned(false);
    setIsAdding(false);
    toast.success('새 코치 메모리를 저장했어요');
  };

  const startEditing = (item: CoachMemoryItem) => {
    triggerHapticLight();
    setEditingId(item.memoryId);
    setEditCategory(item.category);
    setEditContent(item.content);
  };

  const handleSaveEdit = (item: CoachMemoryItem) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      toast.error('내용을 입력해 주세요');
      return;
    }
    const saved = upsertCoachMemory({
      ...item,
      category: editCategory,
      content: trimmed.slice(0, 240),
      updatedAt: new Date().toISOString(),
    });
    if (!saved) {
      toast.error('메모리를 수정하지 못했어요');
      return;
    }
    clearCoachMemoryLocalDeletion(saved.memoryId);
    if (hubDetected && hubBaseUrl) {
      void hubLocalClient.upsertCoachMemory(hubBaseUrl, saved).catch(() => {});
    }
    triggerHapticSuccess();
    setEditingId(null);
    toast.success('코치 메모리를 수정했어요');
  };

  const handleDelete = (memoryId: string) => {
    triggerHapticLight();
    const deletedAt = new Date().toISOString();
    markCoachMemoryLocallyDeleted(memoryId, deletedAt);
    removeCoachMemory(memoryId);
    if (hubDetected && hubBaseUrl) {
      void hubLocalClient
        .deleteCoachMemory(hubBaseUrl, memoryId, deletedAt)
        .catch(() => {});
    }
    if (editingId === memoryId) {
      setEditingId(null);
    }
    toast.success('코치 메모리를 삭제했어요');
  };

  const handleTogglePin = (memoryId: string) => {
    triggerHapticLight();
    togglePinCoachMemory(memoryId);
    if (hubDetected && hubBaseUrl) {
      const updated = useWorkoutStore
        .getState()
        .coachMemories.find((item) => item.memoryId === memoryId);
      if (updated) {
        void hubLocalClient
          .upsertCoachMemory(hubBaseUrl, updated)
          .catch(() => {});
      }
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`코치 메모리 (${totalActiveCount}개)`}
      description="AI 코치가 식단과 운동을 제안할 때 항상 참고하는 장기 기억이에요"
    >
      <div className="space-y-4 pb-3">
        {/* Category filter bar */}
        <OverlayScrollArea
          orientation="horizontal"
          wheelHorizontal={true}
          ariaLabel="코치 메모리 카테고리 필터"
          className="w-full"
          contentClassName="flex items-center gap-1.5 pb-1"
        >
          <button
            type="button"
            aria-pressed={selectedCategory === 'all'}
            onClick={() => {
              triggerHapticLight();
              setSelectedCategory('all');
            }}
            className={`min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-full px-3 text-[12px] font-bold transition-colors ${
              selectedCategory === 'all'
                ? 'bg-[#0064FF] text-white'
                : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
            }`}
          >
            전체 ({totalActiveCount})
          </button>
          {COACH_MEMORY_CATEGORIES.map((category) => {
            const count = coachMemories.filter(
              (m) => !m.archived && m.category === category,
            ).length;
            const active = selectedCategory === category;
            return (
              <button
                key={category}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  triggerHapticLight();
                  setSelectedCategory(category);
                }}
                className={`min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-full px-3 text-[12px] font-bold transition-colors ${
                  active
                    ? 'bg-[#0064FF] text-white'
                    : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                }`}
              >
                {COACH_MEMORY_CATEGORY_LABELS[category]} ({count})
              </button>
            );
          })}
        </OverlayScrollArea>

        {/* Add new memory form or button */}
        {isAdding ? (
          <div className="space-y-3 rounded-[18px] border border-[#0064FF]/30 bg-[#F8FAFC] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-bold text-[#191F28]">
                새 기억 추가
              </span>
              <button
                type="button"
                aria-label="추가 취소"
                onClick={() => setIsAdding(false)}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6B7684] hover:bg-[#E5E8EB]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {COACH_MEMORY_CATEGORIES.map((category) => (
                <button
                  key={category}
                  type="button"
                  aria-pressed={newCategory === category}
                  onClick={() => setNewCategory(category)}
                  className={`min-h-8 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[12px] font-bold transition-colors ${
                    newCategory === category
                      ? 'bg-[#0064FF] text-white'
                      : 'bg-white text-[#4E5968] border border-[#E5E8EB]'
                  }`}
                >
                  {COACH_MEMORY_CATEGORY_LABELS[category]}
                </button>
              ))}
            </div>

            <textarea
              aria-label="새 기억 내용"
              rows={2}
              maxLength={240}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder="예: 우유는 소화가 불편해서 두유나 그릭요거트로 대체해요"
              className="w-full resize-none rounded-[12px] border border-[#E5E8EB] bg-white px-3 py-2 text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:border-[#0064FF] focus:outline-none"
            />

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                aria-pressed={newPinned}
                onClick={() => setNewPinned((prev) => !prev)}
                className={`inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors ${
                  newPinned
                    ? 'bg-[#E8F3FF] text-[#0064FF]'
                    : 'bg-white text-[#6B7684] border border-[#E5E8EB]'
                }`}
              >
                <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                <span>상단 고정</span>
              </button>

              <button
                type="button"
                onClick={handleAddMemory}
                className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[12px] bg-[#0064FF] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>저장하기</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              triggerHapticLight();
              setIsAdding(true);
            }}
            className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>새 기억 추가</span>
          </button>
        )}

        {/* Memory items list */}
        {activeMemories.length === 0 ? (
          <div className="rounded-[18px] bg-[#F8FAFC] p-5 text-center space-y-2">
            <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#0064FF]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-[14px] font-bold text-[#191F28]">
              아직 저장된 코치 메모리가 없어요
            </p>
            <p className="text-[12px] leading-relaxed text-[#6B7684]">
              대화 중에 선호 음식이나 관절 제약을 알려주면 AI가 자동으로 기억하거나, 위 버튼으로 직접 추가할 수 있어요.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5" aria-label="코치 메모리 목록">
            {activeMemories.map((item) => {
              const isEditing = editingId === item.memoryId;
              return (
                <li
                  key={item.memoryId}
                  className={`rounded-[16px] border p-3.5 space-y-2.5 ${
                    item.pinned
                      ? 'border-[#0064FF]/30 bg-[#F8FBFF]'
                      : 'border-[#E5E8EB] bg-white'
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {COACH_MEMORY_CATEGORIES.map((category) => (
                          <button
                            key={category}
                            type="button"
                            onClick={() => setEditCategory(category)}
                            className={`min-h-7 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11px] font-bold ${
                              editCategory === category
                                ? 'bg-[#0064FF] text-white'
                                : 'bg-[#F2F4F6] text-[#4E5968]'
                            }`}
                          >
                            {COACH_MEMORY_CATEGORY_LABELS[category]}
                          </button>
                        ))}
                      </div>
                      <textarea
                        aria-label="기억 수정 내용"
                        rows={2}
                        maxLength={240}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        className="w-full resize-none rounded-[12px] border border-[#E5E8EB] bg-white px-3 py-2 text-[13px] text-[#191F28] focus:border-[#0064FF] focus:outline-none"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-h-9 cursor-pointer rounded-[10px] bg-[#F2F4F6] px-3 text-[12px] font-semibold text-[#4E5968]"
                        >
                          취소
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(item)}
                          className="min-h-9 cursor-pointer rounded-[10px] bg-[#0064FF] px-3 text-[12px] font-bold text-white"
                        >
                          수정 저장
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                            {COACH_MEMORY_CATEGORY_LABELS[item.category]}
                          </span>
                          <span className="rounded-full bg-[#F2F4F6] px-2 py-0.5 text-[10px] font-semibold text-[#6B7684]">
                            {item.source === 'ai' ? 'AI 자동 추출' : '직접 추가'}
                          </span>
                          {item.pinned ? (
                            <span className="rounded-full bg-[#FFF4E5] px-2 py-0.5 text-[10px] font-bold text-[#B45309]">
                              고정됨
                            </span>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={item.pinned ? '고정 해제' : '상단 고정'}
                            onClick={() => handleTogglePin(item.memoryId)}
                            className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors ${
                              item.pinned
                                ? 'bg-[#E8F3FF] text-[#0064FF]'
                                : 'text-[#6B7684] hover:bg-[#F2F4F6]'
                            }`}
                          >
                            {item.pinned ? (
                              <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label="기억 수정"
                            onClick={() => startEditing(item)}
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6B7684] transition-colors hover:bg-[#F2F4F6] hover:text-[#191F28]"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label="기억 삭제"
                            onClick={() => handleDelete(item.memoryId)}
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6B7684] transition-colors hover:bg-[#FEE2E2] hover:text-[#DC2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <p className="text-[13px] leading-relaxed text-[#191F28]">
                        {item.content}
                      </p>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </BottomSheet>
  );
}

import { BottomSheet } from '../../components/ui';
import type { SessionTemplate } from '../../domain/types';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';

export interface LiftTemplateSheetProps {
  open: boolean;
  onClose: () => void;
  templates: readonly SessionTemplate[];
  currentTemplateId?: string;
  recommendedTemplateId?: string;
  doneTemplateIds: readonly string[];
  onPick: (templateId: string) => void;
}

export function LiftTemplateSheet({
  open,
  onClose,
  templates,
  currentTemplateId,
  recommendedTemplateId,
  doneTemplateIds,
  onPick,
}: LiftTemplateSheetProps) {
  const { triggerTapHaptic } = useSoundHaptics();

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="오늘 할 루틴 고르기"
      description="고른 루틴은 이날에만 적용돼요"
    >
      <div className="space-y-2">
        {templates.map((template) => {
          const isCurrent = template.id === currentTemplateId;
          const isRecommended = template.id === recommendedTemplateId;
          const isDone = doneTemplateIds.includes(template.id);
          return (
            <button
              key={template.id}
              type="button"
              aria-pressed={isCurrent}
              onClick={() => {
                triggerTapHaptic();
                onPick(template.id);
              }}
              className={`flex min-h-[64px] w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] px-4 py-3 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                isCurrent
                  ? 'bg-[#E8F3FF] ring-2 ring-[#3182F6]'
                  : 'bg-[#F2F4F6] hover:bg-[#E5E8EB]'
              }`}
            >
              <span className="min-w-0">
                <span className="block text-[15px] font-bold text-[#191F28]">
                  {template.title}
                </span>
                <span className="mt-0.5 block text-[13px] font-medium text-[#4E5968]">
                  {template.subtitle}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                {isRecommended ? (
                  <span className="whitespace-nowrap rounded-full bg-[#1B64DA] px-2.5 py-0.5 text-[12px] font-bold text-white">
                    추천
                  </span>
                ) : null}
                {isDone ? (
                  <span className="whitespace-nowrap rounded-full bg-[#E8FAF0] px-2.5 py-0.5 text-[12px] font-bold text-[#027A48]">
                    이번 주 완료
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </BottomSheet>
  );
}

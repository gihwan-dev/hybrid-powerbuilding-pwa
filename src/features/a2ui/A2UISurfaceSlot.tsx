import type {
  A2UISurface,
  A2UISurfaceId,
  DynamicFieldValue,
  DynamicRecord,
} from '@liftlog/sync-protocol';
import { Eye } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { triggerHapticLight } from '../../components/ui';
import { persistV3EntityToLocalHub } from '../coach/chat-service';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import {
  A2UISurfaceRenderer,
  type A2UIIntentEvent,
} from './A2UISurfaceRenderer';

const EMPTY_SURFACE_HISTORY: readonly A2UISurface[] = [];

export interface A2UISurfaceSlotProps {
  surfaceId: A2UISurfaceId;
  dateISO?: string;
  hideSubmitButtons?: boolean;
  externalErrors?: Record<string, string>;
  onValuesChange?: (values: Record<string, DynamicFieldValue | undefined>) => void;
  onSendChatIntent?: (text: string) => void;
  className?: string;
}

export function A2UISurfaceSlot({
  surfaceId,
  dateISO,
  hideSubmitButtons = false,
  externalErrors,
  onValuesChange,
  onSendChatIntent,
  className = '',
}: A2UISurfaceSlotProps) {
  const surface = useWorkoutStore((s) => s.a2uiSurfaces[surfaceId] ?? null);
  const history = useWorkoutStore(
    (s) => s.a2uiSurfaceHistory[surfaceId] ?? EMPTY_SURFACE_HISTORY,
  );
  const hiddenIds = useWorkoutStore((s) => s.hiddenA2uiSurfaceIds);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);
  const dynamicRecords = useWorkoutStore((s) => s.dynamicRecords);
  const saveDynamicRecord = useWorkoutStore((s) => s.saveDynamicRecord);
  const revertA2uiSurface = useWorkoutStore((s) => s.revertA2uiSurface);
  const toggleHideA2uiSurface = useWorkoutStore((s) => s.toggleHideA2uiSurface);

  const effectiveDateISO = dateISO ?? getLocalTodayIso();
  const isHidden = hiddenIds.includes(surfaceId);
  const formSchema = surface?.schemaId
    ? dynamicFormSchemas[surface.schemaId]
    : undefined;

  const initialValues = useMemo(() => {
    if (!formSchema) return undefined;
    const latest = dynamicRecords.find(
      (rec) =>
        rec.schemaId === formSchema.schemaId && rec.dateISO === effectiveDateISO,
    );
    return latest?.values;
  }, [dynamicRecords, formSchema, effectiveDateISO]);

  if (!surface) {
    return null;
  }

  if (isHidden) {
    return (
      <div className={`flex items-center justify-between gap-2 rounded-[16px] bg-white px-4 py-2.5 text-[12px] text-[#6B7684] ${className}`}>
        <span className="truncate font-semibold">
          {surface.title ?? 'AI 커스텀 위젯'} 숨김 상태
        </span>
        <button
          type="button"
          onClick={() => {
            triggerHapticLight();
            toggleHideA2uiSurface(surfaceId, false);
            toast.success('AI 위젯을 다시 표시했어요');
          }}
          className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 text-[12px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
        >
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          <span>다시 표시</span>
        </button>
      </div>
    );
  }

  const handleSubmitDynamicRecord = (record: DynamicRecord) => {
    const saved = saveDynamicRecord(record);
    if (saved) {
      const entityKey =
        saved.recordId ?? `${saved.schemaId}:${saved.dateISO}`;
      persistV3EntityToLocalHub(
        'dynamic_record',
        entityKey,
        saved,
        saved.recordedAt,
      );
      toast.success('커스텀 항목을 저장했어요');
    } else {
      toast.error('입력값을 확인해 주세요');
    }
  };

  const handleHide = (id: A2UISurfaceId) => {
    toggleHideA2uiSurface(id, true);
    toast('AI 위젯을 숨겼어요', {
      action: {
        label: '되돌리기',
        onClick: () => {
          toggleHideA2uiSurface(id, false);
        },
      },
    });
  };

  const handleRevert = (id: A2UISurfaceId) => {
    const restored = revertA2uiSurface(id, { bumpRevision: true });
    if (restored) {
      persistV3EntityToLocalHub(
        'a2ui_surface',
        restored.surfaceId,
        restored,
        restored.updatedAt,
      );
      toast.success('이전 구성으로 되돌렸어요');
    }
  };

  const handleIntentAction = (event: A2UIIntentEvent) => {
    if (event.action === 'dismiss_surface') {
      handleHide(event.surfaceId);
      return;
    }
    if (event.action === 'send_chat_intent') {
      const prompt =
        typeof event.payload?.text === 'string'
          ? event.payload.text
          : typeof event.payload?.message === 'string'
            ? event.payload.message
            : '';
      if (prompt.trim()) {
        onSendChatIntent?.(prompt.trim());
      }
    }
  };

  return (
    <A2UISurfaceRenderer
      surface={surface}
      formSchema={formSchema}
      dateISO={effectiveDateISO}
      initialValues={initialValues}
      hidden={false}
      canRevert={history.length > 0}
      hideSubmitButtons={hideSubmitButtons}
      externalErrors={externalErrors}
      onValuesChange={onValuesChange}
      onSubmitDynamicRecord={handleSubmitDynamicRecord}
      onIntentAction={handleIntentAction}
      onHideSurface={handleHide}
      onRevertSurface={handleRevert}
      className={className}
    />
  );
}

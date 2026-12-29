import {
  Compass,
  Loader2,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { OverlayScrollArea, triggerHapticLight } from '../../components/ui';
import {
  useHubDetectionStore,
} from '../../services/hub-local-client';
import { useRelaySyncUiStore } from '../../services/relay-sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import { ProposalCard } from './ProposalCard';
import {
  cancelAiGenerationTask,
  sendCoachChatMessage,
  syncLocalHubChatAndV3State,
  useAiGenerationStore,
  useElapsedSeconds,
} from './chat-service';

const QUICK_CHIPS = [
  '오늘 운동 새로 짜줘',
  '칼로리 잘 모르겠어 식단 짜줘',
  '어깨도 아파서 체크인 폼 추가해줘',
  '이번 사이클 점검',
] as const;

export interface ChatPanelProps {
  variant?: 'page' | 'sidebar';
  onOpenSettings?: () => void;
  onOpenCycleConsult?: () => void;
  className?: string;
}

export function ChatPanel({
  variant = 'page',
  onOpenSettings,
  onOpenCycleConsult,
  className = '',
}: ChatPanelProps) {
  const chatMessages = useWorkoutStore((s) => s.chatMessages);
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubBaseUrl = useHubDetectionStore((s) => s.baseUrl);
  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const relayConnectionState = useRelaySyncUiStore((s) => s.connectionState);
  const chatTask = useAiGenerationStore((s) => s.chat);

  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sendingStartedAtMs, setSendingStartedAtMs] = useState<number | null>(
    null,
  );
  const [pendingHubText, setPendingHubText] = useState<string | null>(null);
  const threadViewportRef = useRef<HTMLDivElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const todayISO = getLocalTodayIso();

  const pendingUnrepliedUserMsg = useMemo(() => {
    const repliedIds = new Set<string>();
    for (const msg of chatMessages) {
      if (msg.role === 'assistant' && msg.inReplyToMessageId) {
        repliedIds.add(msg.inReplyToMessageId);
      }
    }
    return (
      [...chatMessages]
        .reverse()
        .find(
          (msg) =>
            msg.role === 'user' &&
            msg.status === 'pending' &&
            !repliedIds.has(msg.messageId),
        ) ?? null
    );
  }, [chatMessages]);

  const isAiWaiting = Boolean(
    chatTask?.active || isSending || pendingUnrepliedUserMsg,
  );
  const waitingStartedAtMs = useMemo(() => {
    if (!isAiWaiting) return null;
    if (chatTask?.active) return chatTask.startedAtMs;
    if (sendingStartedAtMs !== null) return sendingStartedAtMs;
    if (pendingUnrepliedUserMsg) {
      const parsed = Date.parse(pendingUnrepliedUserMsg.createdAt);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now();
  }, [isAiWaiting, chatTask, sendingStartedAtMs, pendingUnrepliedUserMsg]);
  const chatElapsedSeconds = useElapsedSeconds(waitingStartedAtMs);

  useEffect(() => {
    if (hubDetected && hubBaseUrl) {
      void syncLocalHubChatAndV3State(hubBaseUrl).catch(() => {});
    }
  }, [hubDetected, hubBaseUrl]);

  useEffect(() => {
    const viewport = threadViewportRef.current;
    if (viewport && typeof viewport.scrollTo === 'function') {
      viewport.scrollTo({
        top: viewport.scrollHeight,
        behavior: 'smooth',
      });
      return;
    }
    if (typeof threadEndRef.current?.scrollIntoView === 'function') {
      threadEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [chatMessages.length, isAiWaiting]);

  const connectionBadge = (() => {
    if (hubDetected) {
      return {
        label: 'Mac 허브 연결됨',
        dotClass: 'bg-[#0064FF]',
      };
    }
    if (isRelayPaired && relayConnectionState === 'connected') {
      return {
        label: 'Relay 연결됨',
        dotClass: 'bg-[#03B26C]',
      };
    }
    if (isRelayPaired) {
      return {
        label: 'Relay 연결됨',
        dotClass: 'bg-[#3182F6]',
      };
    }
    return {
      label: '오프라인',
      dotClass: 'bg-[#8B95A1]',
    };
  })();

  const dispatchMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isSending || isAiWaiting) return;
    triggerHapticLight();
    setIsSending(true);
    setSendingStartedAtMs(Date.now());
    setInputText('');
    if (hubDetected && hubBaseUrl) {
      setPendingHubText(trimmed);
    }
    try {
      const sent = await sendCoachChatMessage({
        text: trimmed,
        dateISO: todayISO,
      });
      if (!sent) {
        setInputText(trimmed);
      }
    } finally {
      setPendingHubText(null);
      setIsSending(false);
      setSendingStartedAtMs(null);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void dispatchMessage(inputText);
  };

  const isSidebar = variant === 'sidebar';

  return (
    <section
      aria-label="AI 코치 채팅"
      className={`flex min-h-0 flex-col overflow-hidden ${
        isSidebar ? 'h-full bg-white' : 'h-full bg-[#F2F4F6]'
      } ${className}`}
    >
      <header
        className={`flex shrink-0 items-center justify-between gap-2 ${
          isSidebar
            ? 'border-b border-[#E5E8EB] px-5 py-4'
            : 'sticky top-0 z-20 bg-[#F2F4F6]/95 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-3 backdrop-blur-sm'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isSidebar ? (
            <Sparkles
              className="h-5 w-5 shrink-0 text-[#0064FF]"
              aria-hidden="true"
            />
          ) : null}
          {isSidebar ? (
            <h2 className="truncate text-[16px] font-bold text-[#191F28]">
              AI 코치 채팅
            </h2>
          ) : (
            <h1 className="truncate text-[22px] font-bold tracking-tight text-[#191F28]">
              AI 코치
            </h1>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E5E8EB] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#4E5968]">
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${connectionBadge.dotClass}`}
            />
            <span>{connectionBadge.label}</span>
          </span>

          {onOpenCycleConsult ? (
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                onOpenCycleConsult();
              }}
              className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 text-[12px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              <span>사이클 상담</span>
            </button>
          ) : null}

          {!isSidebar && onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="설정 열기"
              className="inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] transition-colors hover:bg-[#E5E8EB]/60"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      <OverlayScrollArea
        orientation="vertical"
        viewportRef={threadViewportRef}
        className="min-h-0 flex-1"
        contentClassName={`space-y-4 ${
          isSidebar ? 'px-5 py-4' : 'px-4 py-3'
        }`}
      >
        <A2UISurfaceSlot
          surfaceId="coach_inline"
          dateISO={todayISO}
          onSendChatIntent={(text) => void dispatchMessage(text)}
        />

        {chatMessages.length === 0 ? (
          <div className="rounded-[20px] border border-[#E5E8EB]/70 bg-white p-5 space-y-3">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-[14px] bg-[#E8F3FF] text-[#0064FF]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h3 className="text-[16px] font-bold text-[#191F28]">
                운동, 식단, 화면 구성까지 편하게 말해 보세요
              </h3>
              <p className="text-[13px] leading-relaxed text-[#6B7684]">
                오늘 점심을 건너뛰었거나 관절이 뻐근할 때, 혹은 새로운 체크인 항목이 필요할 때 말로 요청하면 바로 적용할 수 있는 카드로 만들어 드려요.
              </p>
            </div>
          </div>
        ) : (
          chatMessages.map((msg) => {
            const isUser = msg.role === 'user';
            if (isUser) {
              return (
                <div key={msg.messageId} className="flex flex-col items-end gap-1">
                  <div className="max-w-[85%] rounded-[20px] rounded-tr-[6px] bg-[#0064FF] px-4 py-3 text-[14px] leading-relaxed text-white">
                    <p className="whitespace-pre-wrap">{msg.text}</p>
                  </div>
                  {msg.status === 'pending' ? (
                    <span className="inline-flex items-center gap-1 px-1 text-[11px] font-semibold text-[#6B7684]">
                      <Loader2
                        className="h-3 w-3 animate-spin"
                        aria-hidden="true"
                      />
                      <span>답변 준비 중</span>
                    </span>
                  ) : null}
                  {msg.status === 'failed' ? (
                    <button
                      type="button"
                      onClick={() => void dispatchMessage(msg.text)}
                      className="inline-flex items-center gap-1 rounded-full bg-[#FEE2E2] px-2.5 py-1 text-[11px] font-bold text-[#B91C1C]"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>다시 보내기</span>
                    </button>
                  ) : null}
                </div>
              );
            }

            const proposals = msg.proposals ?? [];
            return (
              <div
                key={msg.messageId}
                className="flex flex-col items-start gap-2.5"
              >
                <div
                  className={`max-w-[94%] rounded-[20px] rounded-tl-[6px] px-4 py-3.5 text-[14px] leading-relaxed text-[#191F28] ${
                    isSidebar
                      ? 'bg-[#F2F4F6]'
                      : 'border border-[#E5E8EB]/80 bg-white'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                </div>

                {proposals.length > 0 ? (
                  <div className="w-full max-w-[96%] space-y-2.5">
                    {proposals.map((proposal) => (
                      <ProposalCard
                        key={proposal.proposalId}
                        proposal={proposal}
                        siblingProposals={proposals}
                        onRetryPrompt={(prompt) => void dispatchMessage(prompt)}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {pendingHubText ? (
          <div className="flex flex-col items-end gap-1">
            <div className="max-w-[85%] rounded-[20px] rounded-tr-[6px] bg-[#0064FF]/80 px-4 py-3 text-[14px] leading-relaxed text-white">
              <p className="whitespace-pre-wrap">{pendingHubText}</p>
            </div>
            <span className="inline-flex items-center gap-1 px-1 text-[11px] font-semibold text-[#6B7684]">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>전송 중</span>
            </span>
          </div>
        ) : null}

        {isAiWaiting ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col items-start"
          >
            <div className="inline-flex max-w-[94%] items-center gap-2 rounded-[20px] rounded-tl-[6px] bg-[#E8F3FF] px-4 py-3 text-[13px] font-bold text-[#0064FF]">
              <Loader2
                className="h-4 w-4 shrink-0 animate-spin"
                aria-hidden="true"
              />
              <span className="tabular-nums">
                {chatTask?.message ?? 'AI 코치가 계획을 구성하고 있어요'} (
                {chatElapsedSeconds}초)
              </span>
              <button
                type="button"
                onClick={() =>
                  cancelAiGenerationTask('chat', pendingUnrepliedUserMsg?.messageId)
                }
                className="ml-1 shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
              >
                취소
              </button>
            </div>
          </div>
        ) : null}

        <div ref={threadEndRef} />
      </OverlayScrollArea>

      <div
        className={
          isSidebar
            ? 'shrink-0 space-y-2.5 border-t border-[#E5E8EB] bg-white p-4'
            : 'shrink-0 space-y-2 border-t border-[#E5E8EB]/80 bg-[#F2F4F6]/95 px-4 pt-2 pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] backdrop-blur-sm'
        }
      >
        <OverlayScrollArea
          orientation="horizontal"
          wheelHorizontal={true}
          ariaLabel="빠른 질문 제안"
          className="w-full"
          contentClassName="flex items-center gap-1.5 pb-1"
        >
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={isSending || isAiWaiting}
              onClick={() => void dispatchMessage(chip)}
              className="shrink-0 cursor-pointer whitespace-nowrap rounded-full border border-[#E5E8EB] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#4E5968] transition-colors hover:border-[#0064FF] hover:bg-[#E8F3FF] hover:text-[#0064FF] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </OverlayScrollArea>

        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 rounded-[16px] border border-[#E5E8EB] bg-white px-3 py-1.5 focus-within:border-[#0064FF]"
        >
          <input
            type="text"
            value={inputText}
            onChange={(event) => setInputText(event.target.value)}
            placeholder="AI 코치에게 편하게 물어보세요"
            aria-label="AI 코치 메시지 입력"
            className="min-h-10 min-w-0 flex-1 bg-transparent text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!inputText.trim() || isSending || isAiWaiting}
            aria-label="메시지 전송"
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[12px] bg-[#0064FF] text-white transition-transform hover:bg-[#1B64DA] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );
}

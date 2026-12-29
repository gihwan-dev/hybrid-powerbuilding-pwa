import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { ChatMessage, ChatSessionSummary } from '@liftlog/sync-protocol';
import {
  ArrowDown,
  Brain,
  Check,
  Compass,
  Copy,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
} from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { useStickToBottom } from 'use-stick-to-bottom';
import {
  CollapsibleSection,
  OverlayScrollArea,
  triggerHapticLight,
} from '../../components/ui';
import { useHubDetectionStore } from '../../services/hub-local-client';
import { useRelaySyncUiStore } from '../../services/relay-sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import {
  CompletedAiActivityTrace,
  LiveAiActivityTrace,
} from './AiActivityTrace';
import { CoachMemorySheet } from './CoachMemorySheet';
import { ProposalCard } from './ProposalCard';
import {
  cancelAiGenerationTask,
  requestCompactCoachChat,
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

function ensureResizeObserverForChat(): void {
  if (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.ResizeObserver !== 'function'
  ) {
    class NoopResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: NoopResizeObserver,
    });
  }
}

export interface ChatPanelProps {
  variant?: 'page' | 'sidebar';
  onOpenSettings?: () => void;
  onOpenCycleConsult?: () => void;
  className?: string;
}

interface ChatPanelThreadContextValue {
  isSidebar: boolean;
  messagesById: ReadonlyMap<string, ChatMessage>;
  chatSessionSummary: ChatSessionSummary | null;
  onDispatchMessage: (text: string) => void;
}

const ChatPanelThreadContext =
  createContext<ChatPanelThreadContextValue | null>(null);

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function extractAppendText(message: AppendMessage): string {
  return message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function convertChatMessageToThreadLike(
  msg: ChatMessage,
): ThreadMessageLike {
  return {
    id: msg.messageId,
    role: msg.role,
    createdAt: new Date(msg.createdAt),
    content: [{ type: 'text', text: msg.text }],
    ...(msg.role === 'assistant'
      ? { status: { type: 'complete', reason: 'stop' } as const }
      : {}),
  };
}

function MarkdownTextPart({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-[14px] leading-relaxed text-[#191F28] break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-bold text-[#191F28]">{children}</strong>
          ),
          h1: ({ children }) => (
            <h3 className="pt-1 text-[16px] font-bold text-[#191F28]">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h4 className="pt-1 text-[15px] font-bold text-[#191F28]">
              {children}
            </h4>
          ),
          h3: ({ children }) => (
            <h5 className="pt-0.5 text-[14px] font-bold text-[#191F28]">
              {children}
            </h5>
          ),
          code: ({ children, className }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return (
                <code className="block rounded-[12px] bg-[#191F28] p-3 font-mono text-[12px] text-[#F8FAFC]">
                  {children}
                </code>
              );
            }
            return (
              <code className="rounded-[6px] bg-[#E8F3FF] px-1.5 py-0.5 font-mono text-[12px] font-semibold text-[#0064FF]">
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <OverlayScrollArea
              orientation="horizontal"
              wheelHorizontal={true}
              className="w-full"
            >
              <pre className="m-0">{children}</pre>
            </OverlayScrollArea>
          ),
          table: ({ children }) => (
            <OverlayScrollArea
              orientation="horizontal"
              wheelHorizontal={true}
              className="w-full rounded-[12px] border border-[#E5E8EB]"
            >
              <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                {children}
              </table>
            </OverlayScrollArea>
          ),
          thead: ({ children }) => (
            <thead className="bg-[#F2F4F6] text-[#4E5968]">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border-b border-[#E5E8EB] px-3 py-2 font-bold whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-[#F2F4F6] px-3 py-2 text-[#191F28]">
              {children}
            </td>
          ),
          blockquote: ({ children }) => (
            <blockquote className="rounded-[12px] bg-[#F8FAFC] px-3 py-2 text-[13px] text-[#4E5968] ring-1 ring-inset ring-[#E5E8EB]">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => {
            const safeHref =
              typeof href === 'string' && /^https?:\/\//i.test(href)
                ? href
                : undefined;
            if (!safeHref) {
              return <span>{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-[#0064FF] underline"
              >
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function CompactionDividerCard({ summary }: { summary: ChatSessionSummary }) {
  return (
    <div
      data-testid="chat-compaction-divider"
      className="my-2"
    >
      <CollapsibleSection
        title={`이전 대화 ${summary.coveredMessageCount}건이 자동 컴팩션되어 요약과 코치 메모리에 반영됐어요`}
        badge={`정리 ${summary.compactionCount}회`}
        defaultOpen={false}
        className="border border-[#E5E8EB] bg-[#F8FAFC] rounded-[16px]"
      >
        <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-[#4E5968]">
          {summary.summaryText}
        </p>
      </CollapsibleSection>
    </div>
  );
}

function UserMessageItem() {
  const ctx = useContext(ChatPanelThreadContext);
  const messageId = useAuiState((s) => s.message.id);
  const rawMsg = ctx?.messagesById.get(messageId);
  const showCompactionAfter =
    ctx?.chatSessionSummary?.coveredUntilMessageId === messageId;

  return (
    <>
      <MessagePrimitive.Root className="group flex min-w-0 flex-col items-end gap-1">
        <div className="min-w-0 max-w-[85%] rounded-[20px] rounded-tr-[6px] bg-[#0064FF] px-4 py-3 text-[14px] leading-relaxed text-white">
          <MessagePrimitive.Parts
            components={{
              Text: ({ text }) => (
                <p className="whitespace-pre-wrap break-words">{text}</p>
              ),
            }}
          />
        </div>

        <div className="flex items-center gap-2 px-1">
          {rawMsg?.createdAt ? (
            <span className="text-[11px] font-medium text-[#8B95A1] tabular-nums">
              {formatMessageTime(rawMsg.createdAt)}
            </span>
          ) : null}

          <ActionBarPrimitive.Root
            hideWhenRunning={false}
            className="flex items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100"
          >
            <ActionBarPrimitive.Copy
              aria-label="메시지 복사"
              onClick={() => toast.success('메시지를 복사했어요')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-semibold text-[#6B7684] transition-colors hover:bg-[#E5E8EB]/60 hover:text-[#191F28]"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>복사</span>
            </ActionBarPrimitive.Copy>
          </ActionBarPrimitive.Root>

          {rawMsg?.status === 'pending' ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6B7684]">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>답변 준비 중</span>
            </span>
          ) : null}

          {rawMsg?.status === 'failed' && ctx ? (
            <button
              type="button"
              onClick={() => ctx.onDispatchMessage(rawMsg.text)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[#FEE2E2] px-2.5 py-1 text-[11px] font-bold text-[#B91C1C]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>다시 보내기</span>
            </button>
          ) : null}
        </div>
      </MessagePrimitive.Root>

      {showCompactionAfter && ctx?.chatSessionSummary ? (
        <CompactionDividerCard summary={ctx.chatSessionSummary} />
      ) : null}
    </>
  );
}

function AssistantMessageItem() {
  const ctx = useContext(ChatPanelThreadContext);
  const messageId = useAuiState((s) => s.message.id);
  const isCopied = useAuiState((s) => s.message.isCopied);
  const rawMsg = ctx?.messagesById.get(messageId);
  const proposals = rawMsg?.proposals ?? [];
  const activitySteps = rawMsg?.activitySteps ?? [];
  const showCompactionAfter =
    ctx?.chatSessionSummary?.coveredUntilMessageId === messageId;

  return (
    <>
      <MessagePrimitive.Root className="group flex min-w-0 flex-col items-start gap-2">
        {activitySteps.length > 0 ? (
          <CompletedAiActivityTrace steps={activitySteps} />
        ) : null}

        <div
          className={`min-w-0 max-w-[94%] rounded-[20px] rounded-tl-[6px] px-4 py-3.5 ${
            ctx?.isSidebar
              ? 'bg-[#F2F4F6]'
              : 'border border-[#E5E8EB]/80 bg-white'
          }`}
        >
          <MessagePrimitive.Parts
            components={{
              Text: ({ text }) => <MarkdownTextPart text={text} />,
            }}
          />
        </div>

        <ActionBarPrimitive.Root
          hideWhenRunning={false}
          className="flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-[#6B7684] opacity-90 transition-opacity group-hover:opacity-100"
        >
          {rawMsg?.createdAt ? (
            <span className="font-medium text-[#8B95A1] tabular-nums">
              {formatMessageTime(rawMsg.createdAt)}
            </span>
          ) : null}

          <ActionBarPrimitive.Copy
            copiedDuration={2000}
            aria-label="응답 복사"
            onClick={() => toast.success('응답을 클립보드에 복사했어요')}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-white px-2.5 text-[11px] font-semibold text-[#4E5968] border border-[#E5E8EB] transition-colors hover:border-[#0064FF] hover:text-[#0064FF]"
          >
            {isCopied ? (
              <Check className="h-3 w-3 text-[#03B26C]" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{isCopied ? '복사됨' : '복사'}</span>
          </ActionBarPrimitive.Copy>

          <ActionBarPrimitive.Reload
            aria-label="응답 다시 생성"
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-white px-2.5 text-[11px] font-semibold text-[#4E5968] border border-[#E5E8EB] transition-colors hover:border-[#0064FF] hover:text-[#0064FF] disabled:opacity-40"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>다시 생성</span>
          </ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>

        {proposals.length > 0 && ctx ? (
          <div className="w-full max-w-[96%] space-y-2.5">
            {proposals.map((proposal) => (
              <ProposalCard
                key={proposal.proposalId}
                proposal={proposal}
                siblingProposals={proposals}
                onRetryPrompt={(prompt) => ctx.onDispatchMessage(prompt)}
              />
            ))}
          </div>
        ) : null}
      </MessagePrimitive.Root>

      {showCompactionAfter && ctx?.chatSessionSummary ? (
        <CompactionDividerCard summary={ctx.chatSessionSummary} />
      ) : null}
    </>
  );
}

export function ChatPanel({
  variant = 'page',
  onOpenSettings,
  onOpenCycleConsult,
  className = '',
}: ChatPanelProps) {
  ensureResizeObserverForChat();
  const chatMessages = useWorkoutStore((s) => s.chatMessages);
  const coachMemories = useWorkoutStore((s) => s.coachMemories);
  const chatSessionSummary = useWorkoutStore((s) => s.chatSessionSummary);
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubBaseUrl = useHubDetectionStore((s) => s.baseUrl);
  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const relayConnectionState = useRelaySyncUiStore((s) => s.connectionState);
  const chatTask = useAiGenerationStore((s) => s.chat);

  const [isSending, setIsSending] = useState(false);
  const [sendingStartedAtMs, setSendingStartedAtMs] = useState<number | null>(
    null,
  );
  const [pendingHubText, setPendingHubText] = useState<string | null>(null);
  const [isMemorySheetOpen, setIsMemorySheetOpen] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [isComposingIme, setIsComposingIme] = useState(false);
  const isDispatchingRef = useRef(false);

  const todayISO = getLocalTodayIso();

  const { scrollRef, contentRef, isAtBottom, scrollToBottom } =
    useStickToBottom({
      resize: 'smooth',
      initial: 'instant',
    });

  const activeMemoryCount = useMemo(
    () => coachMemories.filter((m) => !m.archived).length,
    [coachMemories],
  );

  const messagesById = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const msg of chatMessages) {
      map.set(msg.messageId, msg);
    }
    return map;
  }, [chatMessages]);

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
    if (!isAtBottom) return;
    const viewport = scrollRef.current;
    if (viewport && typeof viewport.scrollTo === 'function') {
      viewport.scrollTo({
        top: viewport.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [chatMessages.length, isAiWaiting, isAtBottom, scrollRef]);

  const dispatchMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isDispatchingRef.current || isSending || isAiWaiting) {
        return;
      }
      isDispatchingRef.current = true;
      triggerHapticLight();
      setIsSending(true);
      setSendingStartedAtMs(Date.now());
      if (hubDetected && hubBaseUrl) {
        setPendingHubText(trimmed);
      }
      try {
        await sendCoachChatMessage({
          text: trimmed,
          dateISO: todayISO,
        });
      } finally {
        isDispatchingRef.current = false;
        setPendingHubText(null);
        setIsSending(false);
        setSendingStartedAtMs(null);
      }
    },
    [hubBaseUrl, hubDetected, isAiWaiting, isSending, todayISO],
  );

  const handleManualCompaction = async () => {
    if (isCompacting || isAiWaiting) return;
    triggerHapticLight();
    setIsCompacting(true);
    try {
      await requestCompactCoachChat();
    } finally {
      setIsCompacting(false);
    }
  };

  const handleRuntimeNew = useCallback(
    async (message: AppendMessage) => {
      const text = extractAppendText(message);
      if (!text) return;
      await dispatchMessage(text);
    },
    [dispatchMessage],
  );

  const handleRuntimeReload = useCallback(
    async (parentId: string | null) => {
      if (parentId) {
        const parentMsg = messagesById.get(parentId);
        if (parentMsg?.role === 'user') {
          await dispatchMessage(parentMsg.text);
          return;
        }
        if (parentMsg?.inReplyToMessageId) {
          const originalUser = messagesById.get(parentMsg.inReplyToMessageId);
          if (originalUser?.role === 'user') {
            await dispatchMessage(originalUser.text);
            return;
          }
        }
        const parentIdx = chatMessages.findIndex(
          (m) => m.messageId === parentId,
        );
        if (parentIdx > 0) {
          for (let i = parentIdx - 1; i >= 0; i -= 1) {
            const candidate = chatMessages[i];
            if (candidate?.role === 'user') {
              await dispatchMessage(candidate.text);
              return;
            }
          }
        }
      }
      const lastUser = [...chatMessages]
        .reverse()
        .find((m) => m.role === 'user');
      if (lastUser) {
        await dispatchMessage(lastUser.text);
      }
    },
    [chatMessages, dispatchMessage, messagesById],
  );

  const handleRuntimeCancel = useCallback(async () => {
    cancelAiGenerationTask('chat', pendingUnrepliedUserMsg?.messageId);
  }, [pendingUnrepliedUserMsg?.messageId]);

  const runtime = useExternalStoreRuntime({
    isRunning: isAiWaiting,
    messages: chatMessages,
    convertMessage: convertChatMessageToThreadLike,
    onNew: handleRuntimeNew,
    onReload: handleRuntimeReload,
    onCancel: handleRuntimeCancel,
  });

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const nativeEvent = event.nativeEvent as globalThis.KeyboardEvent;
    const isIme =
      isComposingIme ||
      nativeEvent.isComposing ||
      event.keyCode === 229 ||
      nativeEvent.keyCode === 229;
    if (isIme && event.key === 'Enter') {
      event.preventDefault();
    }
  };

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

  const isSidebar = variant === 'sidebar';
  const isSummaryAnchorVisible = Boolean(
    chatSessionSummary &&
      messagesById.has(chatSessionSummary.coveredUntilMessageId),
  );
  const activePendingMessageId =
    chatTask?.pendingMessageId ?? pendingUnrepliedUserMsg?.messageId ?? null;

  const threadContextValue = useMemo<ChatPanelThreadContextValue>(
    () => ({
      isSidebar,
      messagesById,
      chatSessionSummary,
      onDispatchMessage: (text) => {
        void dispatchMessage(text);
      },
    }),
    [chatSessionSummary, dispatchMessage, isSidebar, messagesById],
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatPanelThreadContext.Provider value={threadContextValue}>
        <ThreadPrimitive.Root
          role="region"
          aria-label="AI 코치 채팅"
          className={`flex min-h-0 min-w-0 flex-col overflow-hidden ${
            isSidebar ? 'h-full bg-white' : 'h-full bg-[#F2F4F6]'
          } ${className}`}
        >
          {/* Header + Context Bar */}
          <header
            className={`shrink-0 space-y-2 ${
              isSidebar
                ? 'border-b border-[#E5E8EB] px-4 py-3.5'
                : 'sticky top-0 z-20 bg-[#F2F4F6]/95 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-2.5 backdrop-blur-sm'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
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
            </div>

            {/* Context bar: Coach Memory + Compaction status + Manual compact */}
            <div
              aria-label="코치 컨텍스트 관리"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                onClick={() => {
                  triggerHapticLight();
                  setIsMemorySheetOpen(true);
                }}
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E5E8EB] bg-white px-2.5 text-[11px] font-bold text-[#191F28] transition-colors hover:border-[#0064FF] hover:text-[#0064FF]"
              >
                <Brain
                  className="h-3.5 w-3.5 text-[#0064FF]"
                  aria-hidden="true"
                />
                <span className="tabular-nums">
                  코치 메모리 {activeMemoryCount}개
                </span>
              </button>

              {chatSessionSummary ? (
                <span
                  data-testid="compaction-status-badge"
                  className="inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#E8FAF0] px-2.5 text-[11px] font-bold text-[#027A48] tabular-nums"
                >
                  <Layers className="h-3 w-3" aria-hidden="true" />
                  <span>
                    요약 반영 ({chatSessionSummary.coveredMessageCount}건)
                  </span>
                </span>
              ) : (
                <span className="inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 text-[11px] font-semibold text-[#6B7684]">
                  <Layers className="h-3 w-3" aria-hidden="true" />
                  <span>자동 컴팩션 활성</span>
                </span>
              )}

              <button
                type="button"
                disabled={isCompacting || isAiWaiting || chatMessages.length < 2}
                onClick={() => void handleManualCompaction()}
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-[#E5E8EB] hover:text-[#191F28] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isCompacting ? (
                  <Loader2
                    className="h-3 w-3 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Layers className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{isCompacting ? '정리 중...' : '대화 정리'}</span>
              </button>
            </div>
          </header>

          {/* Message Viewport with OverlayScrollArea + use-stick-to-bottom */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <OverlayScrollArea
              orientation="vertical"
              viewportRef={scrollRef}
              contentRef={contentRef}
              className="min-h-0 flex-1"
              contentClassName={`space-y-4 ${
                isSidebar ? 'px-4 py-4' : 'px-4 py-3'
              }`}
            >
              <A2UISurfaceSlot
                surfaceId="coach_inline"
                dateISO={todayISO}
                onSendChatIntent={(text) => void dispatchMessage(text)}
              />

              <ThreadPrimitive.Empty>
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
              </ThreadPrimitive.Empty>

              {chatSessionSummary && !isSummaryAnchorVisible ? (
                <CompactionDividerCard summary={chatSessionSummary} />
              ) : null}

              <ThreadPrimitive.Messages
                components={{
                  UserMessage: UserMessageItem,
                  AssistantMessage: AssistantMessageItem,
                }}
              />

              {pendingHubText ? (
                <div className="flex flex-col items-end gap-1">
                  <div className="max-w-[85%] rounded-[20px] rounded-tr-[6px] bg-[#0064FF]/80 px-4 py-3 text-[14px] leading-relaxed text-white">
                    <p className="whitespace-pre-wrap">{pendingHubText}</p>
                  </div>
                  <span className="inline-flex items-center gap-1 px-1 text-[11px] font-semibold text-[#6B7684]">
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      aria-hidden="true"
                    />
                    <span>전송 중</span>
                  </span>
                </div>
              ) : null}

              {isAiWaiting ? (
                <div className="flex flex-col items-start">
                  <LiveAiActivityTrace
                    isRunning={isAiWaiting}
                    elapsedSeconds={chatElapsedSeconds}
                    pendingMessageId={activePendingMessageId}
                    fallbackLabel={
                      chatTask?.message ?? 'AI 코치가 계획을 구성하고 있어요'
                    }
                    onCancel={() =>
                      cancelAiGenerationTask(
                        'chat',
                        pendingUnrepliedUserMsg?.messageId,
                      )
                    }
                  />
                </div>
              ) : null}
            </OverlayScrollArea>

            {/* Floating jump-to-bottom button when scrolled up */}
            {!isAtBottom && chatMessages.length > 0 ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticLight();
                    void scrollToBottom('smooth');
                  }}
                  className="pointer-events-auto inline-flex min-h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E5E8EB] bg-white/95 px-3.5 text-[12px] font-bold text-[#191F28] shadow-[0_4px_14px_rgba(15,23,42,0.12)] backdrop-blur-sm transition-colors hover:border-[#0064FF] hover:text-[#0064FF]"
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>맨 아래로</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* Composer footer */}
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

            <ComposerPrimitive.Root className="flex items-end gap-2 rounded-[16px] border border-[#E5E8EB] bg-white px-3 py-2 focus-within:border-[#0064FF]">
              <ComposerPrimitive.Input
                rows={1}
                maxRows={5}
                submitMode="enter"
                placeholder="AI 코치에게 편하게 물어보세요 (Enter 전송, Shift+Enter 줄바꿈)"
                aria-label="AI 코치 메시지 입력"
                onCompositionStart={() => setIsComposingIme(true)}
                onCompositionEnd={() => setIsComposingIme(false)}
                onBlur={() => setIsComposingIme(false)}
                onChange={(event) => {
                  const native = event.nativeEvent as InputEvent | undefined;
                  if (!native?.isComposing) {
                    setIsComposingIme(false);
                  }
                }}
                onKeyDown={handleComposerKeyDown}
                className="min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 text-[14px] leading-snug text-[#191F28] placeholder:text-[#8B95A1] focus:outline-none"
              />
              <ComposerPrimitive.Send
                disabled={isSending || isAiWaiting}
                aria-label="메시지 전송"
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[12px] bg-[#0064FF] text-white transition-transform hover:bg-[#1B64DA] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </ComposerPrimitive.Send>
            </ComposerPrimitive.Root>
          </div>

          <CoachMemorySheet
            open={isMemorySheetOpen}
            onClose={() => setIsMemorySheetOpen(false)}
          />
        </ThreadPrimitive.Root>
      </ChatPanelThreadContext.Provider>
    </AssistantRuntimeProvider>
  );
}

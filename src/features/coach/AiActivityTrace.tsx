import type { AiActivityStep } from '@liftlog/sync-protocol';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Database,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { CollapsibleSection } from '../../components/ui';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../services/hub-local-client';

const SECRET_REDACTION_PATTERNS: ReadonlyArray<{
  regex: RegExp;
  replacement: string;
}> = [
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: '$1[REDACTED]',
  },
  {
    regex: /github_pat_[A-Za-z0-9_]*/gi,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bsk-[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bAIza[0-9A-Za-z_-]{16,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /((?:token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    replacement: '$1[REDACTED]',
  },
];

export function sanitizeActivityDisplayText(raw: string | undefined): string {
  if (!raw) return '';
  let result = raw;
  for (const pattern of SECRET_REDACTION_PATTERNS) {
    result = result.replace(pattern.regex, pattern.replacement);
  }
  return result
    .replace(/\u00b7/g, ', ')
    .replace(/\u2014/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function getKindIcon(kind: AiActivityStep['kind']) {
  switch (kind) {
    case 'context':
      return Database;
    case 'safety_gate':
      return ShieldCheck;
    case 'thinking':
      return Cpu;
    case 'tool_call':
      return Wrench;
    case 'validation':
      return CheckCircle2;
    case 'memory':
      return Sparkles;
    case 'compaction':
      return Layers;
    case 'sync':
      return RefreshCw;
  }
}

function computeTotalSeconds(steps: readonly AiActivityStep[]): string {
  if (steps.length === 0) return '0.0초';
  const sumMs = steps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
  if (sumMs > 0) {
    return `${(sumMs / 1000).toFixed(1)}초`;
  }
  const firstStart = Date.parse(steps[0]!.startedAt);
  const lastEnd = Date.parse(
    steps[steps.length - 1]!.finishedAt ?? steps[steps.length - 1]!.startedAt,
  );
  if (Number.isFinite(firstStart) && Number.isFinite(lastEnd) && lastEnd >= firstStart) {
    return `${((lastEnd - firstStart) / 1000).toFixed(1)}초`;
  }
  return '0.0초';
}

function ActivityStepList({
  steps,
  elapsedSeconds,
}: {
  steps: readonly AiActivityStep[];
  elapsedSeconds?: number;
}) {
  return (
    <ul className="space-y-2" aria-label="AI 작업 단계 목록">
      {steps.map((step) => {
        const KindIcon = getKindIcon(step.kind);
        const safeLabel = sanitizeActivityDisplayText(step.label);
        const safeDetail = sanitizeActivityDisplayText(step.detail);
        const isRunning = step.status === 'running';
        const isError = step.status === 'error';

        return (
          <li
            key={step.stepId}
            className="flex items-start gap-2.5 text-[12px] leading-snug"
          >
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
              {isRunning ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-[#0064FF]"
                  aria-hidden="true"
                />
              ) : isError ? (
                <AlertCircle
                  className="h-3.5 w-3.5 text-[#DC2626]"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="h-3.5 w-3.5 text-[#03B26C]"
                  aria-hidden="true"
                />
              )}
            </span>

            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1 font-semibold text-[#191F28]">
                  <KindIcon
                    className="h-3 w-3 shrink-0 text-[#6B7684]"
                    aria-hidden="true"
                  />
                  <span>{safeLabel}</span>
                </span>
                {isRunning && elapsedSeconds !== undefined ? (
                  <span className="text-[11px] font-semibold text-[#0064FF] tabular-nums">
                    {elapsedSeconds}초
                  </span>
                ) : step.durationMs !== undefined && step.durationMs > 0 ? (
                  <span className="text-[11px] font-medium text-[#6B7684] tabular-nums">
                    {(step.durationMs / 1000).toFixed(1)}초
                  </span>
                ) : null}
              </div>
              {safeDetail ? (
                <p className="text-[11px] leading-relaxed text-[#6B7684]">
                  {safeDetail}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export interface LiveAiActivityTraceProps {
  isRunning: boolean;
  elapsedSeconds: number;
  pendingMessageId?: string | null;
  fallbackLabel?: string;
  onCancel?: () => void;
}

/**
 * Live activity trace shown above/inside the pending AI response bubble.
 * Polls `GET /api/chat/activity` every 1s when a local Mac Hub is detected
 * and cleans up the timer automatically on completion or unmount.
 */
export function LiveAiActivityTrace({
  isRunning,
  elapsedSeconds,
  pendingMessageId = null,
  fallbackLabel = 'AI 코치가 컨텍스트를 확인하고 있어요',
  onCancel,
}: LiveAiActivityTraceProps) {
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubBaseUrl = useHubDetectionStore((s) => s.baseUrl);
  const [liveSteps, setLiveSteps] = useState<AiActivityStep[]>([]);

  useEffect(() => {
    setLiveSteps([]);
    if (!isRunning || !hubDetected || !hubBaseUrl) {
      return undefined;
    }

    let cancelled = false;
    const pollOnce = () => {
      void hubLocalClient
        .getChatActivity(hubBaseUrl)
        .then((res) => {
          if (cancelled) return;
          const activity = res.activity;
          if (
            activity &&
            activity.status === 'running' &&
            activity.steps.length > 0 &&
            (!pendingMessageId || activity.userMessageId === pendingMessageId)
          ) {
            setLiveSteps(activity.steps);
          }
        })
        .catch(() => {
          // Transient polling errors are ignored
        });
    };

    pollOnce();
    const timer = setInterval(pollOnce, 1_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isRunning, hubDetected, hubBaseUrl, pendingMessageId]);

  if (!isRunning) return null;

  const displayedSteps: AiActivityStep[] =
    liveSteps.length > 0
      ? liveSteps
      : [
          {
            stepId: 'step_live_fallback',
            kind: 'thinking',
            label: sanitizeActivityDisplayText(fallbackLabel),
            detail: '최근 14일 식단, 운동, 코치 메모리를 바탕으로 응답을 구성하고 있어요',
            status: 'running',
            startedAt: new Date().toISOString(),
          },
        ];

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="live-ai-activity-trace"
      className="w-full max-w-[94%] rounded-2xl border border-[#E5E8EB] bg-[#F8FAFC] p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#0064FF]"
          />
          <Loader2
            className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0064FF]"
            aria-hidden="true"
          />
          <span className="truncate text-[12px] font-bold text-[#191F28] tabular-nums">
            {sanitizeActivityDisplayText(fallbackLabel)} ({elapsedSeconds}초)
          </span>
        </div>

        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-[#4E5968] border border-[#E5E8EB] transition-colors hover:text-[#191F28]"
          >
            취소
          </button>
        ) : null}
      </div>

      <ActivityStepList steps={displayedSteps} elapsedSeconds={elapsedSeconds} />
    </div>
  );
}

export interface CompletedAiActivityTraceProps {
  steps: readonly AiActivityStep[];
}

/**
 * Completed activity summary automatically collapsed to a single-line toggle
 * using Base UI `CollapsibleSection`. Clicking expands the full timeline.
 */
export function CompletedAiActivityTrace({
  steps,
}: CompletedAiActivityTraceProps) {
  if (!steps || steps.length === 0) return null;

  const totalSec = computeTotalSeconds(steps);
  const title = `작업 과정 ${steps.length}단계 완료 (${totalSec})`;

  return (
    <div
      data-testid="completed-ai-activity-trace"
      className="w-full max-w-[94%]"
    >
      <CollapsibleSection
        title={title}
        defaultOpen={false}
        className="border border-[#E5E8EB] bg-[#F8FAFC] rounded-2xl"
      >
        <ActivityStepList steps={steps} />
      </CollapsibleSection>
    </div>
  );
}

import { AlertTriangle, Check, ChevronDown, Sparkles } from 'lucide-react';
import { useState } from 'react';
import {
  CYCLE_PHASE_META,
  type AiCycleProposal,
  type CyclePhaseId,
} from '../../domain/mesocycle';

export interface CycleProposalCardProps {
  proposal: AiCycleProposal;
  onAccept: (chosenPhase?: CyclePhaseId, customWeeks?: number) => void;
  onDismiss: (proposalId: string) => void;
}

export function CycleProposalCard({
  proposal,
  onAccept,
  onDismiss,
}: CycleProposalCardProps) {
  const [showAlternatives, setShowAlternatives] = useState(false);
  const recommendedMeta = CYCLE_PHASE_META[proposal.recommendedPhase];

  return (
    <section
      aria-label="AI 사이클 제안"
      className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] ring-1 ring-[#1B64DA]/20 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#1B64DA]">
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>AI 사이클 제안</span>
        </span>
        <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#1B64DA] px-3 py-1 text-[12px] font-bold text-white tabular-nums">
          {recommendedMeta.label} {proposal.plannedWeeks}주
        </span>
      </div>

      <div className="space-y-1.5">
        <h2 className="text-[18px] font-bold leading-snug tracking-tight text-[#191F28]">
          {proposal.title}
        </h2>
        <p className="text-[13px] leading-relaxed text-[#4E5968]">
          {recommendedMeta.summary}
        </p>
      </div>

      {proposal.rationaleMetrics.length > 0 ? (
        <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-2">
          <p className="text-[12px] font-bold text-[#1B64DA]">제안 근거 지표</p>
          <ul className="space-y-1.5">
            {proposal.rationaleMetrics.map((metric, idx) => (
              <li
                key={`${idx}-${metric}`}
                className="flex items-start gap-2 text-[13px] leading-relaxed text-[#191F28] tabular-nums"
              >
                <span
                  aria-hidden="true"
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1B64DA]"
                />
                <span className="min-w-0">{metric}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2.5">
        <div className="min-w-0 rounded-[14px] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-semibold text-[#6B7684]">반복 범위</p>
          <p className="mt-1 text-[13px] font-bold leading-snug text-[#191F28] tabular-nums">
            {proposal.weeklyAdjustments.repRange}
          </p>
        </div>
        <div className="min-w-0 rounded-[14px] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-semibold text-[#6B7684]">목표 RIR</p>
          <p className="mt-1 text-[13px] font-bold leading-snug text-[#191F28] tabular-nums">
            {proposal.weeklyAdjustments.rirTarget}
          </p>
        </div>
        <div className="min-w-0 rounded-[14px] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-semibold text-[#6B7684]">주간 볼륨</p>
          <p className="mt-1 text-[13px] font-bold leading-snug text-[#191F28] tabular-nums">
            {proposal.weeklyAdjustments.volumeBand}
          </p>
        </div>
        <div className="min-w-0 rounded-[14px] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-semibold text-[#6B7684]">HIIT 빈도</p>
          <p className="mt-1 text-[13px] font-bold leading-snug text-[#191F28] tabular-nums">
            {proposal.weeklyAdjustments.hiitPerWeek}
          </p>
        </div>
      </div>

      <div className="rounded-[14px] bg-[#F2F4F6] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#4E5968]">
        <span className="font-bold text-[#191F28]">식단 궁합 </span>
        <span>{proposal.weeklyAdjustments.dietAlignment}</span>
      </div>

      {proposal.cautionNote?.trim() ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-[14px] bg-[#FFF5E6] px-3.5 py-3 text-[13px] font-semibold leading-relaxed text-[#B45309]"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            aria-hidden="true"
          />
          <span className="min-w-0">{proposal.cautionNote}</span>
        </div>
      ) : null}

      {proposal.alternatives.length > 0 ? (
        <div className="border-t border-[#F2F4F6] pt-3 space-y-2.5">
          <button
            type="button"
            aria-expanded={showAlternatives}
            onClick={() => setShowAlternatives((prev) => !prev)}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-1 text-left text-[13px] font-bold text-[#4E5968] hover:text-[#191F28] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <span className="tabular-nums">
              다른 대안 사이클 보기 ({proposal.alternatives.length})
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 shrink-0 text-[#6B7684] transition-transform duration-150 ${
                showAlternatives ? 'rotate-180' : ''
              }`}
            />
          </button>

          {showAlternatives ? (
            <div className="space-y-2">
              {proposal.alternatives.map((alt) => {
                const altMeta = CYCLE_PHASE_META[alt.phase];
                return (
                  <div
                    key={`${alt.phase}-${alt.title}`}
                    className="rounded-[16px] bg-[#F8FAFC] p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[14px] font-bold text-[#191F28]">
                        {altMeta.label}
                      </span>
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] tabular-nums">
                        기본 {altMeta.defaultWeeks}주
                      </span>
                    </div>
                    <p className="text-[13px] font-semibold text-[#191F28]">
                      {alt.title}
                    </p>
                    <p className="text-[12px] leading-relaxed text-[#4E5968]">
                      {alt.whenToPick}
                    </p>
                    <button
                      type="button"
                      onClick={() => onAccept(alt.phase, altMeta.defaultWeeks)}
                      className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[12px] bg-white px-3.5 text-[13px] font-bold text-[#1B64DA] shadow-[0_1px_2px_rgba(15,23,42,0.05)] hover:bg-[#E8F3FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                    >
                      <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{altMeta.label}으로 시작</span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2 pt-1">
        <button
          type="button"
          onClick={() => onAccept(proposal.recommendedPhase, proposal.plannedWeeks)}
          className="min-h-[52px] w-full cursor-pointer rounded-[16px] bg-[#1B64DA] px-4 text-[15px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          이 사이클로 시작
        </button>
        <button
          type="button"
          onClick={() => onDismiss(proposal.proposalId)}
          className="min-h-11 w-full cursor-pointer rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          현재 사이클 유지
        </button>
      </div>
    </section>
  );
}

import { HIIT_EQUIPMENT_LABELS, type HiitPlan } from '../../domain/hiit-builder';

export interface HiitPlanViewProps {
  plan: HiitPlan;
  /** Reason chips belong to a fresh suggestion, not to a plan already picked. */
  showReasons?: boolean;
}

/** One HIIT plan: its blocks, each move with what to do. */
export function HiitPlanView({ plan, showReasons = true }: HiitPlanViewProps) {
  return (
    <section
      aria-label="HIIT 구성"
      className="space-y-3 rounded-[18px] bg-[#F9FAFB] px-4 py-4"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[16px] font-bold text-[#191F28]">{plan.title}</h3>
        <span className="shrink-0 text-[13px] font-semibold text-[#4E5968] tabular-nums">
          총 {plan.totalMinutes}분
        </span>
      </div>

      {showReasons && plan.reasons.length > 0 ? (
        <ul aria-label="구성 이유" className="flex flex-wrap gap-1.5">
          {plan.reasons.map((reason) => (
            <li
              key={reason}
              className="rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[12px] font-semibold text-[#1B64DA]"
            >
              {reason}
            </li>
          ))}
        </ul>
      ) : null}

      {plan.blocks.map((block) => (
        <div key={block.title} className="space-y-1.5">
          <div>
            <p className="text-[14px] font-bold text-[#191F28]">{block.title}</p>
            <p className="text-[12px] font-medium text-[#6B7684]">{block.detail}</p>
          </div>
          <ol className="divide-y divide-[#F2F4F6] rounded-[14px] bg-white px-3">
            {block.moves.map((move) => (
              <li
                key={move.moveId}
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold leading-snug text-[#191F28]">
                    {move.name}
                  </p>
                  <p className="text-[12px] font-medium text-[#6B7684]">
                    {HIIT_EQUIPMENT_LABELS[move.equipment]}
                  </p>
                </div>
                <span className="shrink-0 text-right text-[13px] font-bold text-[#1B64DA] tabular-nums">
                  {move.target}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}

      <p className="text-[12px] font-medium leading-relaxed text-[#4E5968]">
        시작 전 5분은 가볍게 몸을 풀어요. 무게는 마지막 라운드까지 자세가
        무너지지 않을 만큼 가볍게 골라요.
      </p>
    </section>
  );
}

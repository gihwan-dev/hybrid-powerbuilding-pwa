import { Calendar, Clock, Dumbbell } from 'lucide-react';
import { useMemo } from 'react';
import { FullHeightPage, OverlayScrollArea } from '../../components/ui';
import { useWorkoutStore } from '../../store/workout-store';
import { formatCompletedExerciseSetsSummary } from '../coach/proposal-apply';

export interface WorkoutHistoryViewProps {
  onGoToday: () => void;
}

export function WorkoutHistoryView({ onGoToday }: WorkoutHistoryViewProps) {
  const weightLogs = useWorkoutStore((s) => s.weightLogs);

  const sortedLogs = useMemo(
    () => [...weightLogs].sort((a, b) => b.dateISO.localeCompare(a.dateISO)),
    [weightLogs],
  );

  return (
    <FullHeightPage
      className="gap-5"
      header={
        <header className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
              운동 기록
            </h1>
            <p className="mt-0.5 text-[13px] font-medium text-[#6B7684]">
              완료한 세션의 볼륨과 세트 기록을 확인해요
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToday}
            className="min-h-10 shrink-0 cursor-pointer whitespace-nowrap rounded-[12px] bg-[#E8F3FF] px-3.5 text-[13px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
          >
            오늘 타임라인
          </button>
        </header>
      }
    >

      {sortedLogs.length === 0 ? (
        <section className="space-y-3 rounded-[20px] bg-white p-6 text-center shadow-[0_2px_10px_rgba(25,31,40,0.04)] lg:flex lg:flex-1 lg:flex-col lg:items-center lg:justify-center">
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-[16px] bg-[#E8F3FF] text-[#0064FF]">
            <Dumbbell className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="text-[16px] font-bold text-[#191F28]">
            아직 완료한 운동 기록이 없어요
          </h2>
          <p className="text-[13px] text-[#6B7684]">
            오늘 타임라인에서 동적 운동을 시작하고 완료하면 여기에 차곡차곡 쌓여요.
          </p>
        </section>
      ) : (
        <OverlayScrollArea
          orientation="vertical"
          className="lg:min-h-0 lg:flex-1"
          contentClassName="grid grid-cols-1 gap-3 @[640px]:grid-cols-2"
        >
          {sortedLogs.slice(0, 20).map((log) => {
            const totalSets = log.exercises.reduce(
              (sum, ex) => sum + ex.sets.filter((s) => s.completed).length,
              0,
            );
            const totalVolume = Math.round(
              log.exercises.reduce(
                (sum, ex) =>
                  sum +
                  ex.sets
                    .filter((s) => s.completed)
                    .reduce((acc, s) => acc + s.weightKg * s.actualReps, 0),
                0,
              ),
            );
            return (
              <article
                key={log.id}
                className="space-y-3 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#6B7684] tabular-nums">
                        <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{log.dateISO}</span>
                      </p>
                      {log.sessionKind === 'pt' ? (
                        <span className="rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[10px] font-bold text-[#0064FF]">
                          PT
                        </span>
                      ) : null}
                    </div>
                    <h2 className="mt-0.5 text-[16px] font-bold text-[#191F28]">
                      {log.title}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2 text-[12px] font-bold tabular-nums">
                    {log.durationMinutes ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[#4E5968]">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        <span>{log.durationMinutes}분</span>
                      </span>
                    ) : null}
                    <span className="rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[#0064FF]">
                      {totalVolume.toLocaleString()} kg ({totalSets}세트)
                    </span>
                  </div>
                </div>

                {log.note ? (
                  <p className="rounded-[12px] bg-[#F2F4F6] px-3 py-2 text-[12px] font-medium text-[#4E5968]">
                    {log.note}
                  </p>
                ) : null}

                <ul className="divide-y divide-[#F2F4F6] text-[13px]">
                  {log.exercises.map((ex, idx) => {
                    const completedSets = ex.sets.filter((s) => s.completed);
                    return (
                      <li
                        key={`${log.id}-${ex.exerciseId}-${idx}`}
                        className="space-y-0.5 py-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold text-[#191F28]">
                            {ex.alternativeName ?? ex.exerciseName}
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-[#6B7684] tabular-nums">
                            {completedSets.length}세트
                          </span>
                        </div>
                        {completedSets.length > 0 ? (
                          <p className="break-words text-[12px] font-medium text-[#6B7684] tabular-nums">
                            {formatCompletedExerciseSetsSummary(completedSets)}
                          </p>
                        ) : null}
                        {ex.note ? (
                          <p className="break-words text-[11px] text-[#8B95A1]">
                            메모: {ex.note}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </OverlayScrollArea>
      )}
    </FullHeightPage>
  );
}

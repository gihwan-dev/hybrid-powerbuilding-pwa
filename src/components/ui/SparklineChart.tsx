import { motion, useReducedMotion } from 'framer-motion';
import { useId } from 'react';

export interface SparklinePoint {
  label?: string;
  value: number;
}

export interface SparklineChartProps {
  data: readonly (number | SparklinePoint)[];
  variant?: 'line' | 'bar';
  height?: number;
  color?: string;
  ariaLabel?: string;
  emptyLabel?: string;
  unit?: string;
}

const VIEWBOX_WIDTH = 240;
const VIEWBOX_HEIGHT = 80;
const PADDING_X = 10;
const PADDING_Y = 10;

function normalizePoints(
  data: readonly (number | SparklinePoint)[],
): SparklinePoint[] {
  const result: SparklinePoint[] = [];
  for (const item of data) {
    if (typeof item === 'number') {
      if (Number.isFinite(item)) {
        result.push({ value: item });
      }
    } else if (item && Number.isFinite(item.value)) {
      result.push(item);
    }
  }
  return result;
}

export function SparklineChart({
  data,
  variant = 'line',
  height = 84,
  color = '#0064FF',
  ariaLabel = '추이 차트',
  emptyLabel = '아직 표시할 추이 데이터가 없어요',
  unit = '',
}: SparklineChartProps) {
  const gradientId = useId();
  const shouldReduceMotion = useReducedMotion();
  const points = normalizePoints(data);

  if (points.length === 0) {
    return (
      <div
        role="img"
        aria-label={ariaLabel}
        style={{ minHeight: `${height}px` }}
        className="flex items-center justify-center rounded-[14px] bg-[#F2F4F6] px-4 py-3 text-center text-[12px] font-medium text-[#6B7684]"
      >
        {emptyLabel}
      </div>
    );
  }

  const values = points.map((p) => p.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal;
  const usableW = VIEWBOX_WIDTH - PADDING_X * 2;
  const usableH = VIEWBOX_HEIGHT - PADDING_Y * 2;

  const coords = points.map((point, index) => {
    const x =
      points.length === 1
        ? VIEWBOX_WIDTH / 2
        : PADDING_X + (index / (points.length - 1)) * usableW;
    const normalizedY = span === 0 ? 0.5 : (point.value - minVal) / span;
    const y = PADDING_Y + usableH - normalizedY * usableH;
    return {
      x: Number(x.toFixed(2)),
      y: Number(y.toFixed(2)),
      value: point.value,
      label: point.label,
    };
  });

  const latestPoint = coords[coords.length - 1]!;

  if (variant === 'bar') {
    const slotW = usableW / Math.max(points.length, 1);
    const barW = Math.min(slotW * 0.85, Math.max(2, Math.min(24, slotW * 0.62)));

    return (
      <div className="space-y-1.5">
        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`}
          style={{ height: `${height}px` }}
          className="w-full overflow-visible"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.95" />
              <stop offset="100%" stopColor={color} stopOpacity="0.35" />
            </linearGradient>
          </defs>
          {coords.map((pt, idx) => {
            const normalizedBar =
              span === 0
                ? 0.65
                : Math.max(0.14, (pt.value - minVal) / span);
            const barH = Number((normalizedBar * usableH).toFixed(2));
            const barX = Number(
              (PADDING_X + idx * slotW + (slotW - barW) / 2).toFixed(2),
            );
            const barY = Number((VIEWBOX_HEIGHT - PADDING_Y - barH).toFixed(2));
            return (
              <motion.rect
                key={`${idx}-${pt.value}`}
                x={barX}
                y={barY}
                width={barW}
                height={barH}
                rx={4}
                fill={`url(#${gradientId})`}
                initial={shouldReduceMotion ? false : { opacity: 0, scaleY: 0.2 }}
                animate={{ opacity: 1, scaleY: 1 }}
                transition={{ duration: 0.25, delay: idx * 0.02 }}
                style={{ transformOrigin: `${barX + barW / 2}px ${VIEWBOX_HEIGHT - PADDING_Y}px` }}
              />
            );
          })}
        </svg>
        <div className="flex items-center justify-between text-[11px] font-semibold text-[#6B7684] tabular-nums">
          <span>
            최소 {minVal}
            {unit}
          </span>
          <span>
            최근 {latestPoint.value}
            {unit}
          </span>
          <span>
            최대 {maxVal}
            {unit}
          </span>
        </div>
      </div>
    );
  }

  const linePath = coords
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ');
  const firstPt = coords[0]!;
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${latestPoint.x} ${VIEWBOX_HEIGHT - PADDING_Y} L ${firstPt.x} ${VIEWBOX_HEIGHT - PADDING_Y} Z`
      : '';

  return (
    <div className="space-y-1.5">
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`}
        style={{ height: `${height}px` }}
        className="w-full overflow-visible"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.24" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {areaPath ? (
          <motion.path
            d={areaPath}
            fill={`url(#${gradientId})`}
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
          />
        ) : null}

        {coords.length > 1 ? (
          <motion.path
            d={linePath}
            fill="none"
            stroke={color}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={shouldReduceMotion ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.35, ease: 'easeOut' }}
          />
        ) : null}

        <circle
          cx={latestPoint.x}
          cy={latestPoint.y}
          r={4.5}
          fill="#FFFFFF"
          stroke={color}
          strokeWidth={2.5}
        />
      </svg>

      <div className="flex items-center justify-between text-[11px] font-semibold text-[#6B7684] tabular-nums">
        <span>
          {points[0]?.label ?? `최소 ${minVal}${unit}`}
        </span>
        <span className="text-[#191F28]">
          최근 {latestPoint.value}
          {unit}
        </span>
        <span>
          {points[points.length - 1]?.label ?? `최대 ${maxVal}${unit}`}
        </span>
      </div>
    </div>
  );
}

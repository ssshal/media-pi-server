import { useId } from "react";
import { runsOf, smoothPath, useMeasuredWidth, type XY } from "./axis";

/**
 * A bare trend line — no axes, no labels, no tooltip.
 *
 * This is the live series: ten minutes of five-second readings, redrawn every
 * five seconds. It exists to show *shape* at a glance, so it carries no scale of
 * its own — the number beside it is the reading.
 *
 * ⚠️ A gap breaks the line, for the same reason the full chart does: a straight
 * segment across missing readings asserts data that was never collected.
 */

type Props = {
  values: (number | null)[];
  color: string;
  height?: number;
  /** Axis top. Defaults to the maximum reading, so the line always uses the box. */
  max?: number;
  min?: number;
};

export default function Sparkline({ values, color, height = 44, max, min = 0 }: Props) {
  const [ref, width] = useMeasuredWidth(240);
  const gradientId = useId();

  const readings = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const top = max ?? (readings.length > 0 ? Math.max(min + 1, Math.max(...readings)) : 1);
  const count = values.length;

  const xAt = (index: number) =>
    count <= 1 ? width / 2 : (index / (count - 1)) * width;
  const yAt = (value: number) =>
    height - 2 - (Math.min(top, Math.max(0, value - min)) / (top - min || 1)) * (height - 4);

  return (
    <div ref={ref} className="w-full">
      <svg width={width} height={height} className="block overflow-visible">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>

        {count > 0 &&
          runsOf(values).map((run, index) => {
            const points: XY[] = run.map((p) => ({ x: xAt(p.index), y: yAt(p.value) }));
            if (points.length < 2) {
              return (
                <circle key={index} cx={points[0].x} cy={points[0].y} r="1.5" fill={color} />
              );
            }
            const line = smoothPath(points);
            return (
              <g key={index}>
                <path
                  d={`${line} L ${points[points.length - 1].x} ${height} L ${points[0].x} ${height} Z`}
                  fill={`url(#${gradientId})`}
                  stroke="none"
                />
                <path
                  d={line}
                  fill="none"
                  stroke={color}
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
      </svg>
    </div>
  );
}

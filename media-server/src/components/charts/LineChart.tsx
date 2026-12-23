import { useId, useState } from "react";
import { motion } from "framer-motion";
import { runsOf, smoothPath, ticks, useMeasuredWidth, type XY } from "./axis";

/**
 * A multi-series line chart, drawn by hand in SVG.
 *
 * ⚠️ **Colours are CSS custom properties, never literals** — `var(--color-accent)`
 * and friends. Six themes mean a hardcoded colour is a bug that does not show up
 * until someone selects Daylight. See `architecture/05-server-metrics.md` §5.1.
 *
 * ⚠️ **A missing reading breaks the line rather than being bridged.** A restart
 * leaves a hole in the history, and a straight segment across it would assert data
 * that was never collected.
 */

export type LineSeries = {
  key: string;
  label: string;
  /** A theme token, e.g. `var(--color-accent)`. */
  color: string;
  values: (number | null)[];
};

type Props = {
  series: LineSeries[];
  /** Unix seconds, one per point. */
  times: number[];
  height?: number;
  /** A fixed axis top — pass 100 for a percentage chart. */
  yMax?: number;
  yFormat?: (value: number) => string;
  /** Per-series readout in the tooltip. */
  valueFormat?: (value: number, key: string) => string;
  xFormat?: (seconds: number) => string;
  emptyMessage?: string;
};

const PAD_LEFT = 42;
const PAD_RIGHT = 12;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;

export default function LineChart({
  series,
  times,
  height = 220,
  yMax,
  yFormat = (v) => v.toFixed(0),
  valueFormat = (v) => v.toFixed(1),
  xFormat = (s) => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  emptyMessage = "No readings yet"
}: Props) {
  const [ref, width] = useMeasuredWidth();
  const [hover, setHover] = useState<number | null>(null);
  const gradientId = useId();

  const plotWidth = Math.max(10, width - PAD_LEFT - PAD_RIGHT);
  const plotHeight = Math.max(10, height - PAD_TOP - PAD_BOTTOM);
  const count = times.length;

  const hasAnyReading = series.some((s) => s.values.some((v) => v !== null && Number.isFinite(v)));
  const top = yMax ?? Math.max(1, ...series.flatMap((s) => s.values.map((v) => (v === null ? 0 : v))));
  const yTicks = ticks(top, 4);

  const xAt = (index: number) =>
    PAD_LEFT + (count <= 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth);
  const yAt = (value: number) =>
    PAD_TOP + (1 - Math.min(top, Math.max(0, value)) / top) * plotHeight;

  /**
   * Four or five time labels, evenly spaced, never overlapping at the edges.
   *
   * ⚠️ De-duplicated. With very few points the step collapses to 1 and the final
   * "always show the last one" push lands on an index already in the list, which
   * drew the same label twice on top of itself.
   */
  const xLabelIndices = (() => {
    if (count === 0) return [];
    const wanted = Math.max(2, Math.min(5, Math.floor(plotWidth / 90)));
    const step = Math.max(1, Math.floor((count - 1) / (wanted - 1)));
    const out: number[] = [];
    for (let i = 0; i < count; i += step) out.push(i);
    if (out[out.length - 1] !== count - 1) out.push(count - 1);
    return [...new Set(out)];
  })();

  const hoveredTime = hover !== null && hover < count ? times[hover] : null;

  return (
    <div ref={ref} className="relative w-full select-none">
      {count === 0 || !hasAnyReading ? (
        <div className="grid place-items-center rounded-[14px] border border-stroke" style={{ height }}>
          <p className="text-[12px] text-ink-faint">{emptyMessage}</p>
        </div>
      ) : (
        <svg
          width={width}
          height={height}
          className="block touch-none"
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - box.left - PAD_LEFT;
            const ratio = plotWidth <= 0 ? 0 : x / plotWidth;
            setHover(Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1)))));
          }}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            {series.map((s, index) => (
              <linearGradient
                key={s.key}
                id={`${gradientId}-${index}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity="0.30" />
                <stop offset="100%" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>

          {/* horizontal gridlines, with their value labels */}
          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={PAD_LEFT}
                x2={width - PAD_RIGHT}
                y1={yAt(tick)}
                y2={yAt(tick)}
                stroke="var(--color-track)"
                strokeWidth="1"
              />
              <text
                x={PAD_LEFT - 7}
                y={yAt(tick) + 3}
                textAnchor="end"
                fontSize="10"
                fontFamily="var(--font-mono, monospace)"
                fill="var(--color-ink-faint)"
              >
                {yFormat(tick)}
              </text>
            </g>
          ))}

          {/* time labels along the bottom */}
          {xLabelIndices.map((index) => (
            <text
              key={index}
              x={xAt(index)}
              y={height - 7}
              textAnchor={index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
              fontSize="10"
              fontFamily="var(--font-mono, monospace)"
              fill="var(--color-ink-faint)"
            >
              {xFormat(times[index])}
            </text>
          ))}

          {/* ⚠️ One path per unbroken run. A gap is a gap, not a straight line. */}
          {series.map((s, seriesIndex) =>
            runsOf(s.values).map((run, runIndex) => {
              const points: XY[] = run.map((p) => ({ x: xAt(p.index), y: yAt(p.value) }));

              if (run.length === 1) {
                return (
                  <circle
                    key={`${s.key}-${runIndex}`}
                    cx={points[0].x}
                    cy={points[0].y}
                    r="1.8"
                    fill={s.color}
                  />
                );
              }

              const line = smoothPath(points);
              const area = `${line} L ${points[points.length - 1].x} ${PAD_TOP + plotHeight} L ${points[0].x} ${PAD_TOP + plotHeight} Z`;

              return (
                <g key={`${s.key}-${runIndex}`}>
                  <motion.path
                    d={area}
                    fill={`url(#${gradientId}-${seriesIndex})`}
                    stroke="none"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.9, ease: "easeOut" }}
                  />
                  <motion.path
                    d={line}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.9, ease: "easeOut" }}
                  />
                </g>
              );
            })
          )}

          {/* the crosshair */}
          {hover !== null && (
            <g pointerEvents="none">
              <line
                x1={xAt(hover)}
                x2={xAt(hover)}
                y1={PAD_TOP}
                y2={PAD_TOP + plotHeight}
                stroke="var(--color-ink-faint)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {series.map((s) => {
                const value = s.values[hover];
                if (value === null || !Number.isFinite(value)) return null;
                return (
                  <circle
                    key={s.key}
                    cx={xAt(hover)}
                    cy={yAt(value)}
                    r="3.5"
                    fill={s.color}
                    stroke="var(--color-void-2)"
                    strokeWidth="1.5"
                  />
                );
              })}
            </g>
          )}
        </svg>
      )}

      {/* the readout */}
      {hover !== null && hoveredTime !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-[128px] rounded-[12px] border border-stroke bg-void-2/95 px-3 py-2 text-[11px] shadow-card backdrop-blur-sm"
          style={{
            left: Math.min(Math.max(xAt(hover) + 10, 4), Math.max(4, width - 140))
          }}
        >
          <p className="font-mono text-[10px] text-ink-faint">{xFormat(hoveredTime)}</p>
          {series.map((s) => {
            const value = s.values[hover];
            return (
              <p key={s.key} className="mt-1 flex items-center gap-2 whitespace-nowrap">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="text-ink-dim">{s.label}</span>
                <span className="ml-auto font-mono text-ink">
                  {value === null || !Number.isFinite(value) ? "—" : valueFormat(value, s.key)}
                </span>
              </p>
            );
          })}
        </div>
      )}

      {/* the legend — a chart with two lines needs to say which is which */}
      {count > 0 && hasAnyReading && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-ink-dim">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

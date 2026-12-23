import { useId, useState } from "react";
import { motion } from "framer-motion";
import { niceScale, useMeasuredWidth } from "./axis";

/**
 * A bar chart, drawn by hand in SVG.
 *
 * Used for CPU load by hour: twenty-four bars make a busy evening visible at a
 * glance, which a line over the same data does not. Bars start at zero by
 * construction, so the height of a bar is the value and nothing else — a chart
 * whose axis does not start at zero makes small differences look enormous.
 *
 * ⚠️ A bar with no reading is drawn as an **empty slot**, never as a zero-height
 * bar that a reader would take for a measured zero.
 */

export type Bar = {
  label: string;
  value: number | null;
  /** The fuller label, shown in the readout. */
  detail?: string;
};

type Props = {
  bars: Bar[];
  height?: number;
  /** A theme token, e.g. `var(--color-accent-2)`. */
  color?: string;
  valueFormat?: (value: number) => string;
  emptyMessage?: string;
};

const PAD_LEFT = 42;
const PAD_RIGHT = 12;
const PAD_TOP = 16;
const PAD_BOTTOM = 24;

export default function BarChart({
  bars,
  height = 180,
  color = "var(--color-accent)",
  valueFormat = (v) => `${v.toFixed(0)}%`,
  emptyMessage = "No readings yet"
}: Props) {
  const [ref, width] = useMeasuredWidth();
  const [hover, setHover] = useState<number | null>(null);
  const gradientId = useId();

  const plotWidth = Math.max(10, width - PAD_LEFT - PAD_RIGHT);
  const plotHeight = Math.max(10, height - PAD_TOP - PAD_BOTTOM);

  const readings = bars.map((b) => b.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const { max } = niceScale(readings.length > 0 ? Math.max(...readings) : 0, 4);

  const slot = bars.length > 0 ? plotWidth / bars.length : plotWidth;
  const barWidth = Math.max(2, Math.min(18, slot * 0.62));
  const yAt = (value: number) => PAD_TOP + (1 - Math.min(max, Math.max(0, value)) / max) * plotHeight;

  const hovered = hover !== null ? bars[hover] : null;

  return (
    <div ref={ref} className="relative w-full select-none">
      {readings.length === 0 ? (
        <div className="grid place-items-center rounded-[14px] border border-stroke" style={{ height }}>
          <p className="text-[12px] text-ink-faint">{emptyMessage}</p>
        </div>
      ) : (
        <>
          <svg
            width={width}
            height={height}
            className="block touch-none"
            onPointerLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.95" />
                <stop offset="100%" stopColor={color} stopOpacity="0.30" />
              </linearGradient>
            </defs>

            {[0, max / 2, max].map((tick) => (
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
                  {valueFormat(tick)}
                </text>
              </g>
            ))}

            {bars.map((bar, index) => {
              const x = PAD_LEFT + index * slot + (slot - barWidth) / 2;
              const missing = bar.value === null || !Number.isFinite(bar.value);

              // ⚠️ An empty slot, not a zero-height bar: "no reading" and
              // "measured zero" must not look the same.
              if (missing) {
                return (
                  <rect
                    key={index}
                    x={x}
                    y={PAD_TOP + plotHeight - 2}
                    width={barWidth}
                    height={2}
                    rx="1"
                    fill="var(--color-track)"
                  />
                );
              }

              const top = yAt(bar.value as number);
              const barHeight = Math.max(1, PAD_TOP + plotHeight - top);

              return (
                <motion.rect
                  key={index}
                  x={x}
                  y={top}
                  width={barWidth}
                  height={barHeight}
                  rx="3"
                  fill={`url(#${gradientId})`}
                  opacity={hover === null || hover === index ? 1 : 0.45}
                  onPointerEnter={() => setHover(index)}
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.5, delay: Math.min(index * 0.012, 0.3), ease: "easeOut" }}
                  style={{ transformOrigin: `${x + barWidth / 2}px ${PAD_TOP + plotHeight}px` }}
                />
              );
            })}
          </svg>

          {/* two labels only — twenty-four would collide at any realistic width */}
          <div className="flex justify-between font-mono text-[10px] text-ink-faint" style={{ paddingLeft: PAD_LEFT }}>
            <span>{bars[0]?.label}</span>
            <span>{bars[bars.length - 1]?.label}</span>
          </div>
        </>
      )}

      <div className="mt-2 h-4 text-[11px]">
        {hovered && (
          <p className="flex items-center gap-2">
            <span className="font-mono text-[10px] text-ink-faint">{hovered.detail ?? hovered.label}</span>
            <span className="font-mono text-ink">
              {hovered.value === null ? "no reading" : valueFormat(hovered.value)}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

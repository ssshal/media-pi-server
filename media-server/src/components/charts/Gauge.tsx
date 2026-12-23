import { useId } from "react";
import { motion } from "framer-motion";

/**
 * A single-value gauge, drawn by hand in SVG — the CPU temperature.
 *
 * ⚠️ **When there is no reading there is no reading to draw.** The caller renders
 * an explanation in place of the gauge rather than passing `0`, because an empty
 * dial at zero says "the SoC is at freezing point" and the truth is "this host
 * does not expose a sensor" — which is verified absent on every development
 * machine this project runs on. A `null` value here draws the bare track, and
 * nothing else.
 *
 * ⚠️ The gradient id comes from `useId()`, so two gauges on one page cannot
 * collide — a duplicated SVG id silently makes the second one use the first
 * one's definition.
 */

type Props = {
  value: number | null;
  min?: number;
  max?: number;
  unit?: string;
  label: string;
  size?: number;
};

/** A 270° sweep — a full circle hides where the scale begins and ends. */
const SWEEP = 0.75;
const START_ANGLE = 135;

export default function Gauge({
  value,
  min = 0,
  max = 100,
  unit = "",
  label,
  size = 156
}: Props) {
  const gradientId = useId();
  const thickness = 11;
  const radius = (size - thickness) / 2;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;

  const measurable = value !== null && Number.isFinite(value);
  const fraction = measurable ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;

  return (
    <div className="flex flex-col items-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="block">
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--color-accent)" />
              <stop offset="100%" stopColor="var(--color-accent-2)" />
            </linearGradient>
          </defs>

          <g transform={`rotate(${START_ANGLE} ${center} ${center})`}>
            <circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="var(--color-track)"
              strokeWidth={thickness}
              strokeLinecap="round"
              strokeDasharray={`${SWEEP * circumference} ${circumference}`}
            />
            {measurable && (
              <motion.circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={`url(#${gradientId})`}
                strokeWidth={thickness}
                strokeLinecap="round"
                strokeDasharray={`${SWEEP * circumference} ${circumference}`}
                initial={{ strokeDashoffset: 0 }}
                animate={{ strokeDashoffset: -(fraction * SWEEP * circumference) }}
                transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}
              />
            )}
          </g>
        </svg>

        {/* The arc's own gap is at the bottom, so the readout sits slightly high. */}
        <div className="absolute inset-x-0 top-[32%] text-center">
          <p className="font-display text-3xl leading-none">
            {measurable ? `${(value as number).toFixed(0)}${unit}` : "—"}
          </p>
          <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">{label}</p>
        </div>
      </div>

      <div className="-mt-3 flex w-full justify-between px-2 font-mono text-[10px] text-ink-faint">
        <span>{min}{unit}</span>
        <span>{max}{unit}</span>
      </div>
    </div>
  );
}

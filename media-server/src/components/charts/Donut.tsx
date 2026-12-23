import { motion } from "framer-motion";
import { formatBytes } from "../../lib/format";

/**
 * A donut chart, drawn by hand in SVG — the storage pie.
 *
 * Segments are arcs on one stroked circle, sized by `strokeDasharray` and placed
 * by `strokeDashoffset`, which is the same technique the Dashboard's storage ring
 * already uses. The legend is not decoration: a pie whose slices are not labelled
 * with their own values is a picture, not a readout.
 *
 * ⚠️ Segment colours are theme tokens passed in by the caller, never literals.
 */

export type DonutSlice = {
  label: string;
  value: number;
  /** A theme token, e.g. `var(--color-accent)`. */
  color: string;
  /** Shown beside the byte total. Defaults to `formatBytes(value)`. */
  display?: string;
};

type Props = {
  slices: DonutSlice[];
  size?: number;
  thickness?: number;
  /** The big number in the middle. */
  centerValue: string;
  centerLabel: string;
};

export default function Donut({
  slices,
  size = 168,
  thickness = 18,
  centerValue,
  centerLabel
}: Props) {
  const total = slices.reduce((sum, slice) => sum + Math.max(0, slice.value), 0);
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;

  // ⚠️ A quarter-percent floor on the drawn arc. A category holding a few
  // kilobytes of a 64 GB card rounds to an invisible sliver, and "there is
  // something there" is worth a hairline. The number in the legend is the real
  // one either way.
  const drawn = slices.map((slice) =>
    total > 0 ? Math.max(0.0025, Math.max(0, slice.value) / total) : 0
  );

  let cursor = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--color-track)"
            strokeWidth={thickness}
          />
          {slices.map((slice, index) => {
            const fraction = drawn[index];
            const offset = cursor;
            cursor += fraction;

            if (fraction <= 0) return null;

            return (
              <motion.circle
                key={slice.label}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={thickness}
                strokeLinecap="butt"
                strokeDasharray={`${fraction * circumference} ${circumference}`}
                initial={{ strokeDashoffset: -offset * circumference + circumference }}
                animate={{ strokeDashoffset: -offset * circumference }}
                transition={{ duration: 0.9, delay: index * 0.06, ease: [0.22, 1, 0.36, 1] }}
              />
            );
          })}
        </svg>

        <div className="absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="font-display text-2xl leading-none">{centerValue}</p>
            <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
              {centerLabel}
            </p>
          </div>
        </div>
      </div>

      <ul className="min-w-0 flex-1 space-y-2">
        {slices.map((slice) => (
          <li key={slice.label} className="flex items-center gap-2.5 text-[12px]">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: slice.color }} />
            <span className="min-w-0 flex-1 truncate text-ink-dim">{slice.label}</span>
            <span className="shrink-0 font-mono text-[11px] text-ink">
              {slice.display ?? formatBytes(slice.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

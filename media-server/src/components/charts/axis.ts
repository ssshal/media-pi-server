import { useCallback, useEffect, useState } from "react";

/**
 * Shared helpers for the hand-rolled charts on the admin Server status page.
 *
 * ⚠️ **There is no charting library here on purpose.** Six themes mean every
 * colour in a chart must be a theme token — that was the whole point of round 5 —
 * and a charting library brings a palette and inline styles of its own. The
 * project already hand-rolls this exact figure: `DiskRing` in `Dashboard.tsx` is a
 * stroked `<circle>` with a framer-motion `strokeDashoffset`.
 *
 * See the project vault, `architecture/05-server-metrics.md` §5.1.
 */

export type XY = { x: number; y: number };

/**
 * A rounded axis maximum and the step between its gridlines.
 *
 * The step is a 1, 2 or 5 times a power of ten — the values a person actually
 * writes on an axis — and the maximum is rounded **up** to a whole number of
 * steps, so the last gridline is the top of the chart rather than a label
 * floating below it.
 *
 *     niceScale(100) -> { max: 100, step: 50 }
 *     niceScale(42)  -> { max: 60,  step: 20 }
 *     niceScale(7)   -> { max: 8,   step: 2 }
 *
 * A percentage axis should not go through this: pass 100 to `ticks()` directly,
 * so the gridlines land on 0/25/50/75/100 rather than on 0/50/100.
 */
export function niceScale(value: number, divisions = 4): { max: number; step: number } {
  const safeDivisions = Math.max(1, Math.round(divisions));
  if (!Number.isFinite(value) || value <= 0) return { max: safeDivisions, step: 1 };

  const rough = value / safeDivisions;
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  const scaled = rough / power;
  const factor = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  const step = factor * power;
  return { max: Math.ceil(value / step) * step, step };
}

/** The gridline values for an axis, from 0 to `max` inclusive. */
export function ticks(max: number, divisions = 4): number[] {
  const safeDivisions = Math.max(1, Math.round(divisions));
  const step = max / safeDivisions;
  return Array.from({ length: safeDivisions + 1 }, (_, i) => step * i);
}

/**
 * A smoothed path through the points.
 *
 * Quadratic segments through the **midpoints**, with each data point as the
 * control — the standard smoothing that cannot overshoot the way a Catmull-Rom
 * spline can. Overshoot matters here: a CPU chart that briefly draws below 0%
 * between two readings is drawing a number the machine never reported.
 */
export function smoothPath(points: XY[]): string {
  if (points.length === 0) return "";
  const first = points[0];
  if (points.length === 1) return `M ${round(first.x)} ${round(first.y)}`;

  let d = `M ${round(first.x)} ${round(first.y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    d += ` Q ${round(points[i].x)} ${round(points[i].y)} ${round(midX)} ${round(midY)}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${round(last.x)} ${round(last.y)}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Split a series into runs of consecutive readings.
 *
 * ⚠️ **This is what keeps a gap looking like a gap.** A restart leaves a hole in
 * the 24-hour history, and joining the two sides with a straight segment would
 * assert readings that were never taken — the same class of lie as a `0` that
 * means "not measurable". Each returned run is drawn as its own path.
 */
export function runsOf(values: (number | null)[]): { index: number; value: number }[][] {
  const runs: { index: number; value: number }[][] = [];
  let current: { index: number; value: number }[] = [];

  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      if (current.length > 0) runs.push(current);
      current = [];
      return;
    }
    current.push({ index, value });
  });

  if (current.length > 0) runs.push(current);
  return runs;
}

/**
 * The rendered width of an element, kept current as the window resizes.
 *
 * Charts are drawn in real pixel coordinates rather than scaled through a
 * `viewBox`, because `preserveAspectRatio="none"` would stretch the stroke widths
 * and the text with the box — a circle becomes an ellipse and a 1 px gridline
 * becomes a smear on a wide screen.
 */
export function useMeasuredWidth(fallback = 640): [(node: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(fallback);
  const [element, setElement] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setWidth(next);
    };
    measure();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  // A ref *callback* rather than a ref object: a plain object ref would not
  // re-run the effect when React attaches it, so a chart inside a panel that
  // mounts a frame later would keep measuring the fallback width forever.
  const ref = useCallback((node: HTMLDivElement | null) => setElement(node), []);
  return [ref, width];
}

/** `"14:05"` — the hour and minute a reading was taken, in the viewer's own zone. */
export function timeLabel(seconds: number): string {
  const date = new Date(seconds * 1000);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** `"14:00"` — the label for an hourly bar. */
export function hourLabel(seconds: number): string {
  return `${String(new Date(seconds * 1000).getHours()).padStart(2, "0")}:00`;
}

/** Uptime as `"3d 4h"`, `"4h 12m"` or `"12m"`. */
export function formatUptime(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

import { useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** A horizontally scrolling shelf with edge fades and momentum. */
export default function MovieRow({
  title,
  subtitle,
  children,
  action
}: { title: string; subtitle?: string; children: ReactNode; action?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);

  const nudge = (direction: -1 | 1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(el.clientWidth * 0.8, 300), behavior: "smooth" });
  };

  return (
    <section className="relative">
      <div className="mb-3 flex items-end justify-between gap-4 px-4 sm:px-6 lg:px-10">
        <div>
          <h2 className="font-display text-xl text-ink sm:text-2xl">{title}</h2>
          {subtitle && <p className="mt-0.5 font-mono text-[11px] text-ink-faint">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-2">
          {action}
          <button
            onClick={() => nudge(-1)}
            aria-label="Scroll left"
            className="glass hidden h-9 w-9 place-items-center rounded-full text-ink-dim transition hover:text-accent sm:grid"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            onClick={() => nudge(1)}
            aria-label="Scroll right"
            className="glass hidden h-9 w-9 place-items-center rounded-full text-ink-dim transition hover:text-accent sm:grid"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="relative">
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-void to-transparent" />
        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-void to-transparent" />
        <div
          ref={scroller}
          className="no-scrollbar row-scroll flex gap-4 overflow-x-auto scroll-px-4 px-4 pb-2 sm:px-6 lg:px-10"
        >
          {children}
        </div>
      </div>
    </section>
  );
}

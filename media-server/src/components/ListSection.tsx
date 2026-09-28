import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";

/**
 * A home page section: a heading, an optional count, and a way to the rest.
 *
 * Every list on the home page is a window onto something bigger — twenty songs
 * out of a library, twenty films out of the collection — so each one ends with
 * the same affordance, and the same wording, wherever it appears. The heading
 * and the link are laid out identically to MovieRow's, so the shelves look like
 * one page rather than three unrelated widgets.
 */
export default function ListSection({
  title,
  count,
  seeMoreTo,
  seeMoreLabel = "See more",
  children
}: {
  title: string;
  count?: string;
  seeMoreTo?: string;
  seeMoreLabel?: string;
  children: ReactNode;
}) {
  return (
    <section className="px-4 sm:px-6 lg:px-10">
      <div className="mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl text-ink sm:text-2xl">{title}</h2>
          {count && <p className="mt-0.5 font-mono text-[11px] text-ink-faint">{count}</p>}
        </div>

        {seeMoreTo && (
          <Link
            to={seeMoreTo}
            className="glass group inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-[12px] text-ink-dim transition hover:text-accent"
          >
            {seeMoreLabel}
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

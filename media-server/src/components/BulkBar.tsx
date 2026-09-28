import type { ReactNode } from "react";
import { X } from "lucide-react";

/**
 * The action bar for a selection.
 *
 * It offers exactly the actions the single row offers — no more — because a bulk
 * action here is the single action run over a list. The bar says how many rows are
 * selected before it does anything, and it is the only place a bulk action can be
 * started.
 */
export default function BulkBar({
  count,
  onClear,
  busy = false,
  children
}: {
  count: number;
  onClear: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  if (count === 0) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-[14px] border border-accent/40 bg-accent/10 px-4 py-2.5">
      <span className="font-mono text-[11px] text-accent">{count} selected</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      <button
        type="button"
        onClick={onClear}
        disabled={busy}
        title="Clear the selection"
        aria-label="Clear the selection"
        className="ml-auto grid h-7 w-7 place-items-center rounded-full text-accent/80 transition hover:bg-accent/15 hover:text-accent disabled:opacity-40"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

import { motion } from "framer-motion";
import type { UploadProgress } from "../lib/upload";
import { formatBytes } from "../lib/format";

/**
 * The progress bar, shared by every upload in the admin panel.
 *
 * It reports what the browser has actually sent: percentage, bytes, speed and
 * time remaining, plus the current stage — because "Processing on the server…"
 * is a different thing from "Uploading…" and the bar should not pretend
 * otherwise while the server probes a file.
 */
export default function UploadBar({
  progress,
  stage,
  rows = 2
}: {
  progress: UploadProgress;
  stage?: string;
  /** 1 for a line inside a list row, 2 for the full form. */
  rows?: 1 | 2;
}) {
  const showSpeed = progress.bytesPerSecond > 0 && progress.percent < 100;

  return (
    <div className={rows === 2 ? "space-y-1.5" : "min-w-[160px] flex-1 space-y-1"} aria-live="polite">
      <div className="flex items-baseline justify-between gap-3 font-mono text-[10px] text-ink-dim">
        {stage ? <span className="truncate">{stage}</span> : <span />}
        <span className="shrink-0 text-accent">{progress.percent.toFixed(0)}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-track">
        <motion.div
          className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2"
          animate={{ width: `${progress.percent}%` }}
          transition={{ ease: "linear", duration: 0.25 }}
        />
      </div>
      <div className="flex justify-between gap-3 font-mono text-[10px] text-ink-faint">
        <span>
          {formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}
        </span>
        {showSpeed && (
          <span className="shrink-0">
            {formatBytes(progress.bytesPerSecond)}/s · {Math.max(1, Math.ceil(progress.etaSeconds))}s left
          </span>
        )}
      </div>
    </div>
  );
}

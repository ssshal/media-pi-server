import { useCallback, useRef, useState } from "react";
import type { UploadHandle, UploadProgress } from "./upload";

/**
 * The upload queue shared by the music and book panels.
 *
 * Both panels do the same thing with a batch: hold the files, let the admin
 * correct the names, then send them one at a time and report each one. The
 * difference between them is two text fields, so the queue lives here once
 * rather than twice — and both get the same behaviour for free: a failure is
 * contained to its own row, and the batch continues past it.
 *
 * Sequential by design. Every completed file is probed with ffprobe on a
 * four-core Pi that may be serving a film at the same time, so parallel uploads
 * would trade a shorter wall-clock for a busier machine. The queue is visible,
 * so waiting is not mysterious.
 */

export type UploadPhase = "queued" | "uploading" | "done" | "failed";

export type UploadItemState = {
  phase: UploadPhase;
  progress: UploadProgress | null;
  /** What the transfer is doing right now: uploading, or processing on the server. */
  stage: string;
  error: string | null;
};

export type UploadItem<M> = { key: string; file: File; meta: M };

export type UploadSummary = {
  added: number;
  failed: number;
  stopped: boolean;
  failures: string[];
};

const IDLE: UploadItemState = { phase: "queued", progress: null, stage: "", error: null };

export function useUploadQueue<M>(
  run: (
    file: File,
    meta: M,
    onProgress: (progress: UploadProgress) => void,
    onStage: (stage: string) => void
  ) => UploadHandle<unknown>
) {
  const [items, setItems] = useState<UploadItem<M>[]>([]);
  const [states, setStates] = useState<Record<string, UploadItemState>>({});
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<UploadSummary | null>(null);

  // Mirrors of the state, so the loop below reads what is current rather than
  // whatever it closed over when the admin pressed the button.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const statesRef = useRef(states);
  statesRef.current = states;
  const runRef = useRef(run);
  runRef.current = run;

  const activeRef = useRef<UploadHandle<unknown> | null>(null);
  const stoppedRef = useRef(false);
  const runningRef = useRef(false);
  const counterRef = useRef(0);

  const patchState = useCallback((key: string, patch: Partial<UploadItemState>) => {
    setStates((prev) => ({ ...prev, [key]: { ...IDLE, ...prev[key], ...patch } }));
  }, []);

  const add = useCallback((files: File[], metaOf: (file: File) => M) => {
    if (files.length === 0) return;
    setSummary(null);
    setItems((prev) => [
      ...prev,
      ...files.map((file) => {
        counterRef.current += 1;
        // The same file can legitimately be added twice, so the key cannot be
        // the name alone.
        return {
          key: `${file.name}:${file.size}:${file.lastModified}:${counterRef.current}`,
          file,
          meta: metaOf(file)
        };
      })
    ]);
  }, []);

  const patchMeta = useCallback((key: string, patch: Partial<M>) => {
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, meta: { ...item.meta, ...patch } } : item)));
  }, []);

  const remove = useCallback((key: string) => {
    setItems((prev) => prev.filter((item) => item.key !== key));
    setStates((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    setItems([]);
    setStates({});
    setSummary(null);
  }, []);

  /** Drop the rows that are finished, leaving anything that still needs attention. */
  const clearFinished = useCallback(() => {
    const finished = new Set(
      Object.entries(statesRef.current)
        .filter(([, state]) => state.phase === "done" || state.phase === "failed")
        .map(([key]) => key)
    );
    setItems((prev) => prev.filter((item) => !finished.has(item.key)));
    setStates((prev) => {
      const next = { ...prev };
      for (const key of finished) delete next[key];
      return next;
    });
  }, []);

  const stop = useCallback(() => {
    stoppedRef.current = true;
    activeRef.current?.cancel();
  }, []);

  const start = useCallback(async () => {
    if (runningRef.current) return;
    const queue = itemsRef.current.filter((item) => statesRef.current[item.key]?.phase !== "done");
    if (queue.length === 0) return;

    runningRef.current = true;
    stoppedRef.current = false;
    setRunning(true);
    setSummary(null);

    // Every row about to run starts clean. Rows already done keep their outcome,
    // so pressing the button again retries only what did not work.
    setStates((prev) => {
      const next = { ...prev };
      for (const item of queue) next[item.key] = { ...IDLE };
      return next;
    });

    let added = 0;
    const failures: string[] = [];

    for (const item of queue) {
      if (stoppedRef.current) break;

      patchState(item.key, { phase: "uploading", progress: null, stage: "Starting…", error: null });
      // On the uploading rows the fields are locked: renaming a song while its
      // metadata has already been sent would silently do nothing.
      const handle = runRef.current(
        item.file,
        item.meta,
        (progress) => patchState(item.key, { progress }),
        (stage) => patchState(item.key, { stage })
      );
      activeRef.current = handle;

      try {
        await handle.promise;
        added += 1;
        patchState(item.key, { phase: "done", progress: null, stage: "", error: null });
      } catch (err) {
        failures.push(`${item.file.name}: ${(err as Error).message}`);
        patchState(item.key, { phase: "failed", progress: null, stage: "", error: (err as Error).message });
      } finally {
        activeRef.current = null;
      }
    }

    runningRef.current = false;
    setRunning(false);
    setSummary({ added, failed: failures.length, stopped: stoppedRef.current, failures });
  }, [patchState]);

  const stateOf = useCallback((key: string): UploadItemState => states[key] ?? IDLE, [states]);

  return {
    items,
    stateOf,
    running,
    summary,
    add,
    patchMeta,
    remove,
    clear,
    clearFinished,
    start,
    stop,
    /** Rows still waiting for their first attempt. */
    pendingCount: items.filter((item) => states[item.key]?.phase !== "done").length
  };
}

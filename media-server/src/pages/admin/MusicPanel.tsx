import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FolderOpen, Loader2, Music, Trash2, UploadCloud, XCircle } from "lucide-react";
import Glass from "../../components/Glass";
import BulkBar from "../../components/BulkBar";
import UploadBar from "../../components/UploadBar";
import { api } from "../../lib/api";
import { bulkMessage } from "../../lib/bulk";
import { filesFromDrop, filesFromPicker, isAudioFile } from "../../lib/drop";
import { useUploadQueue } from "../../lib/use-upload-queue";
import { uploadFile } from "../../lib/upload";
import type { Track } from "../../lib/types";
import { formatBytes, formatClock } from "../../lib/format";

/** The two fields a song has. */
type Meta = { title: string; artist: string };

/**
 * Guess "singer" and "song" from a filename, for the staging form.
 *
 * The same convention the server falls back on — "Artist - Title.mp3" — applied
 * before the upload rather than after, so the admin sees the names it is about
 * to store and can fix them in place. Nothing is sent until the button is
 * pressed, so a wrong guess costs nothing.
 */
function guessFromFilename(name: string): Meta {
  const base = name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").replace(/\s{2,}/g, " ").trim();
  const match = /^(.*?)\s+[-–—]\s+(.*)$/.exec(base);
  if (match && match[1].trim() && match[2].trim()) {
    return { artist: match[1].trim(), title: match[2].trim() };
  }
  return { title: base, artist: "" };
}

const AUDIO_ACCEPT = "audio/*,.mp3,.m4a,.aac,.ogg,.oga,.opus,.flac,.wav,.weba";

/**
 * The music admin: add songs, rename them, remove them.
 *
 * Everything about a song is editable here because everything about a song is
 * two text fields — there is no artwork to upload, no album to pick and no
 * metadata provider to call.
 *
 * Round 5 made this panel the bulk one. Files can arrive as one, as many, or as a
 * whole folder walked recursively; each staged file then has its **own** progress
 * bar and its own outcome. A folder of 200 songs with one bad file in it adds 199
 * songs and says so, rather than stopping at the bad one or hiding the failure in
 * a line of text.
 *
 * Round 6 added the other half of "bulk": removing a selection. It is the same hard
 * delete as a single row — the file goes too, there is no bin for music — which is
 * why the confirmation names the count instead of asking a quiet yes/no.
 */
export default function MusicPanel() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [filter, setFilter] = useState("");
  const [removing, setRemoving] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.admin.music.list();
      setTracks(data.tracks);
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      setTracks([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // One file at a time, each with its own progress and its own outcome. The
  // queue is in lib/use-upload-queue.ts, shared with the books panel.
  const queue = useUploadQueue<Meta>((file, meta, onProgress, onStage) =>
    uploadFile<Track>(file, "track", meta, onProgress, onStage)
  );

  /**
   * Stage everything that is actually audio, and count what was not.
   *
   * A folder that has been used for anything else — artwork, a rip log, a
   * .DS_Store — should not be refused wholesale, and it should not silently
   * disappear either. The count is shown so the admin knows nothing was lost
   * without being told about it.
   */
  const stage = (files: File[]) => {
    if (files.length === 0) return;
    const audio = files.filter(isAudioFile);
    const ignored = files.length - audio.length;
    setSkipped(ignored);
    setNote(null);
    if (audio.length === 0) return;
    queue.add(audio, (file) => guessFromFilename(file.name));
  };

  /** Rename or correct a singer. Sent as a patch; the file is untouched. */
  const save = async (track: Track, patch: { title?: string; artist?: string }) => {
    try {
      const updated = await api.admin.music.update(track.id, patch);
      setTracks((prev) => (prev ?? []).map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      await load();
    }
  };

  const remove = async (track: Track) => {
    if (!window.confirm(`Delete “${track.title}”? The audio file is removed too.`)) return;
    setRemoving(true);
    setNote(null);
    try {
      await api.admin.music.remove(track.id);
      setTracks((prev) => (prev ?? []).filter((t) => t.id !== track.id));
      setNote({ ok: true, text: "Song deleted." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setRemoving(false);
    }
  };

  const run = async () => {
    await queue.start();
    await load();
  };

  const toggle = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /**
   * Delete every selected song. The same hard delete as the single row, run over a
   * list, and reported per item — a song deleted in another tab comes back as
   * "9 deleted · 1 failed: #12 Song not found" rather than as a silent success.
   */
  const removeSelected = async () => {
    if (selected.length === 0) return;
    if (!window.confirm(
      `Delete ${selected.length} song${selected.length === 1 ? "" : "s"}? The audio files are removed too.`
    )) return;

    setBulkBusy(true);
    setNote(null);
    try {
      const result = await api.admin.music.bulkRemove(selected);
      const summary = bulkMessage(result, "deleted");
      setNote({ ok: summary.ok, text: summary.text });
      setSelected([]);
      await load();
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBulkBusy(false);
    }
  };

  // A selection only means anything against what is on screen, so narrowing the
  // list drops it rather than leaving ids a bulk delete would hit blind.
  useEffect(() => { setSelected([]); }, [filter]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return tracks ?? [];
    return (tracks ?? []).filter(
      (t) => t.title.toLowerCase().includes(needle) || t.artist.toLowerCase().includes(needle)
    );
  }, [tracks, filter]);

  const totalSeconds = useMemo(
    () => (tracks ?? []).reduce((sum, t) => sum + (t.duration_sec || 0), 0),
    [tracks]
  );

  const field =
    "w-full rounded-[12px] border border-stroke bg-fill px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40 disabled:opacity-50";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Add music</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Drop audio files here — or a whole folder, which is walked down through its
          subfolders. Names are guessed from the filename, “Singer - Song.mp3”, and you can
          correct them before uploading. Every file shows its own progress and its own
          result. Only the song name and the singer are stored: there is no artwork slot,
          and the public site shows nothing but those two lines.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (queue.running) return;
            // Async: a dropped folder has to be walked, and the entries API is
            // the only way to see what is inside one.
            void filesFromDrop(e.dataTransfer).then(stage);
          }}
          onClick={() => !queue.running && input.current?.click()}
          className={`mt-5 cursor-pointer rounded-[20px] border border-dashed px-6 py-9 text-center transition ${
            dragOver ? "border-accent/70 bg-accent/10" : "border-stroke hover:border-stroke-hi"
          } ${queue.running ? "opacity-60" : ""}`}
        >
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-fill-strong">
            {queue.running ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <UploadCloud className="h-5 w-5 text-accent" />}
          </span>
          <p className="mt-3 text-[13px] text-ink">
            {queue.running ? "Uploading — see each file below" : "Drop audio files or a folder here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            MP3 · M4A · AAC · OGG · OPUS · FLAC · WAV
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={queue.running}
            onClick={() => input.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full bg-fill-strong px-3.5 py-2 text-[12px] text-ink-dim transition hover:text-ink disabled:opacity-40"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Choose files
          </button>
          <button
            type="button"
            disabled={queue.running}
            onClick={() => folderInput.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full bg-fill-strong px-3.5 py-2 text-[12px] text-ink-dim transition hover:text-ink disabled:opacity-40"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Choose a folder
          </button>
          {skipped > 0 && (
            <span className="font-mono text-[10px] text-ink-faint">
              {skipped} file{skipped === 1 ? "" : "s"} skipped — not audio
            </span>
          )}
        </div>

        <input
          ref={input}
          type="file"
          accept={AUDIO_ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            stage(filesFromPicker(e.target));
            e.target.value = "";
          }}
        />
        <input
          ref={folderInput}
          type="file"
          multiple
          className="hidden"
          // A folder picker, not a standard one. The attribute is non-standard,
          // hence the spread rather than a typed prop.
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => {
            stage(filesFromPicker(e.target));
            e.target.value = "";
          }}
        />

        {queue.items.length > 0 && (
          <div className="mt-5 rounded-[18px] border border-stroke p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                Ready to upload · {queue.pendingCount}
                {queue.summary && ` · ${queue.summary.added} added`}
                {queue.summary?.failed ? ` · ${queue.summary.failed} failed` : ""}
              </p>
              <div className="flex items-center gap-3">
                {queue.summary && (queue.summary.added > 0 || queue.summary.failed > 0) && (
                  <button
                    type="button"
                    onClick={queue.clearFinished}
                    className="text-[12px] text-ink-faint transition hover:text-ink"
                  >
                    Clear finished
                  </button>
                )}
                <button
                  type="button"
                  onClick={queue.clear}
                  disabled={queue.running}
                  className="text-[12px] text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  Clear all
                </button>
              </div>
            </div>

            <ul className="space-y-3">
              {queue.items.map((item) => {
                const state = queue.stateOf(item.key);
                const locked = state.phase === "uploading";
                return (
                  <li key={item.key} className="rounded-[14px] bg-fill-soft px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={item.meta.artist}
                        disabled={locked}
                        onChange={(e) => queue.patchMeta(item.key, { artist: e.target.value })}
                        placeholder="Singer or group"
                        aria-label={`Singer for ${item.file.name}`}
                        className={`${field} sm:w-[32%]`}
                      />
                      <input
                        value={item.meta.title}
                        disabled={locked}
                        onChange={(e) => queue.patchMeta(item.key, { title: e.target.value })}
                        placeholder="Song name"
                        aria-label={`Song name for ${item.file.name}`}
                        className={`${field} sm:flex-1`}
                      />

                      {/* The outcome of this one file, on its own row. */}
                      {state.phase === "done" && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-success">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Added
                        </span>
                      )}
                      {state.phase === "failed" && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-danger">
                          <XCircle className="h-3.5 w-3.5" /> Failed
                        </span>
                      )}
                      {state.phase === "queued" && queue.running && (
                        <span className="shrink-0 font-mono text-[10px] text-ink-faint">Waiting…</span>
                      )}

                      <span className="hidden max-w-[28%] truncate font-mono text-[10px] text-ink-faint lg:block">
                        {item.file.name}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${item.file.name}`}
                        disabled={locked}
                        onClick={() => queue.remove(item.key)}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {locked && state.progress && (
                      <div className="mt-2">
                        <UploadBar rows={1} progress={state.progress} stage={state.stage} />
                      </div>
                    )}
                    {state.phase === "failed" && state.error && (
                      <p className="mt-1.5 text-[11px] text-danger">{state.error}</p>
                    )}
                    {state.phase === "queued" && !queue.running && (
                      <p className="mt-1.5 font-mono text-[10px] text-ink-faint">{item.file.name}</p>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={queue.running || queue.pendingCount === 0}
                onClick={() => void run()}
                className="accent-glow inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent disabled:opacity-40"
              >
                {queue.running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
                Add {queue.pendingCount} {queue.pendingCount === 1 ? "song" : "songs"}
              </button>
              {queue.running && (
                <button
                  type="button"
                  onClick={queue.stop}
                  className="text-[12px] text-ink-faint transition hover:text-danger"
                >
                  Stop after this file
                </button>
              )}
            </div>
          </div>
        )}

        {queue.summary && queue.summary.failed > 0 && (
          <p className="mt-4 text-[11px] text-danger">
            {queue.summary.failures.join(" · ")}
          </p>
        )}
        {note && <p className={`mt-4 text-[11px] ${note.ok ? "text-accent" : "text-danger"}`}>{note.text}</p>}
      </Glass>

      <Glass className="p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-lg">Music list</h2>
            <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
              {tracks === null
                ? "Loading…"
                : `${tracks.length} ${tracks.length === 1 ? "song" : "songs"} · ${formatClock(totalSeconds)} total`}
            </p>
          </div>
          <label className="flex items-center gap-2 text-[12px] text-ink-faint">
            <input
              type="checkbox"
              aria-label={selected.length === shown.length && shown.length > 0 ? "Deselect all songs" : "Select all songs shown"}
              checked={shown.length > 0 && selected.length === shown.length}
              onChange={() =>
                setSelected(selected.length === shown.length ? [] : shown.map((t) => t.id))
              }
              className="h-3.5 w-3.5 accent-accent"
            />
            Select all
          </label>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by song or singer…"
            aria-label="Filter the music list"
            className={`${field} sm:max-w-xs`}
          />
        </div>

        {tracks !== null && tracks.length === 0 ? (
          <p className="mt-4 text-[13px] text-ink-dim">
            No music yet. Songs you add appear here, and on the public music page.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-stroke/60">
            {shown.map((track) => (
              <li key={track.id} className="flex flex-wrap items-center gap-2 py-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${track.title}`}
                  checked={selected.includes(track.id)}
                  onChange={() => toggle(track.id)}
                  className="h-3.5 w-3.5 shrink-0 accent-accent"
                />
                <input
                  defaultValue={track.artist}
                  placeholder="Singer"
                  aria-label={`Singer of ${track.title}`}
                  onBlur={(e) => e.target.value !== track.artist && void save(track, { artist: e.target.value })}
                  className={`${field} sm:w-[32%]`}
                />
                <input
                  defaultValue={track.title}
                  placeholder="Song name"
                  aria-label={`Name of ${track.title}`}
                  onBlur={(e) => e.target.value !== track.title && void save(track, { title: e.target.value })}
                  className={`${field} sm:flex-1`}
                />

                <span className="shrink-0 font-mono text-[10px] text-ink-faint">
                  {track.duration_sec > 0 ? formatClock(track.duration_sec) : "—"}
                  {" · "}
                  {formatBytes(track.file_bytes)}
                  {track.audio_codec ? ` · ${track.audio_codec.toUpperCase()}` : ""}
                </span>

                <button
                  type="button"
                  aria-label={`Delete ${track.title}`}
                  disabled={removing}
                  onClick={() => void remove(track)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <BulkBar count={selected.length} onClear={() => setSelected([])} busy={bulkBusy}>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => void removeSelected()}
            className="inline-flex items-center gap-1.5 rounded-full bg-danger/15 px-3.5 py-1.5 text-[12px] text-danger transition hover:bg-danger/25 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete {selected.length} song{selected.length === 1 ? "" : "s"}
          </button>
          {bulkBusy && <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />}
        </BulkBar>

        {tracks !== null && tracks.length > 0 && shown.length === 0 && (
          <p className="mt-4 text-[13px] text-ink-dim">Nothing matches “{filter}”.</p>
        )}
      </Glass>

      <Glass className="p-6">
        <div className="flex items-start gap-3">
          <Music className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
          <p className="text-[12px] leading-relaxed text-ink-faint">
            Fields save when you click away from them. Deleting a song removes its file from the
            server as well — there is no bin for music. Every upload is probed on the server, so a
            file that is not really audio is refused rather than stored. Uploads are sent one at a
            time, in the order shown, so the Pi is never probing several files at once.
          </p>
        </div>
      </Glass>
    </div>
  );
}

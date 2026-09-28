import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Music, Trash2, UploadCloud } from "lucide-react";
import Glass from "../../components/Glass";
import { api } from "../../lib/api";
import type { Track } from "../../lib/types";
import { formatBytes, formatClock } from "../../lib/format";

/** One file waiting to be uploaded, with the fields the admin can correct. */
type Staged = { file: File; title: string; artist: string };

/**
 * Guess "singer" and "song" from a filename, for the staging form.
 *
 * The same convention the server falls back on — "Artist - Title.mp3" — applied
 * before the upload rather than after, so the admin sees the names it is about
 * to store and can fix them in place. Nothing is sent until the button is
 * pressed, so a wrong guess costs nothing.
 */
function guessFromFilename(name: string): { title: string; artist: string } {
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
 * metadata provider to call. Uploads are staged first (each with its own title
 * and singer) so a folder of twenty files can be dropped in at once, corrected
 * in the list, and added with one action.
 */
export default function MusicPanel() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);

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

  const stage = (files: File[]) => {
    if (files.length === 0) return;
    setNote(null);
    setStaged((prev) => [
      ...prev,
      ...files.map((file) => ({ file, ...guessFromFilename(file.name) }))
    ]);
  };

  const patchStaged = (index: number, patch: Partial<Staged>) => {
    setStaged((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  /** Uploaded one file at a time: each is probed by ffmpeg on the server. */
  const uploadAll = async () => {
    if (staged.length === 0) return;
    setBusy(true);
    setNote(null);

    let added = 0;
    const failures: string[] = [];
    for (const [index, item] of staged.entries()) {
      setProgress(`Uploading ${index + 1} of ${staged.length}…`);
      try {
        await api.admin.music.upload(item.file, { title: item.title, artist: item.artist });
        added += 1;
      } catch (err) {
        failures.push(`${item.file.name}: ${(err as Error).message}`);
      }
    }

    setProgress(null);
    setBusy(false);
    setStaged([]);
    setNote(
      failures.length > 0
        ? { ok: false, text: failures.join(" · ") }
        : { ok: true, text: added === 1 ? "Song added." : `${added} songs added.` }
    );
    await load();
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
    setBusy(true);
    setNote(null);
    try {
      await api.admin.music.remove(track.id);
      setTracks((prev) => (prev ?? []).filter((t) => t.id !== track.id));
      setNote({ ok: true, text: "Song deleted." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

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
    "w-full rounded-[12px] border border-stroke bg-fill px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Add music</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Drop audio files here. Names are guessed from the filename — “Singer - Song.mp3” — and you
          can correct them before uploading. Only the song name and the singer are stored: there is
          no artwork slot, and the public site shows nothing but those two lines.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            stage(Array.from(e.dataTransfer.files));
          }}
          onClick={() => !busy && input.current?.click()}
          className={`mt-5 cursor-pointer rounded-[20px] border border-dashed px-6 py-9 text-center transition ${
            dragOver ? "border-accent/70 bg-accent/10" : "border-stroke hover:border-stroke-hi"
          }`}
        >
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-fill-strong">
            {busy ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <UploadCloud className="h-5 w-5 text-accent" />}
          </span>
          <p className="mt-3 text-[13px] text-ink">
            {progress ?? "Drop audio files here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            MP3 · M4A · AAC · OGG · OPUS · FLAC · WAV
          </p>
        </div>

        <input
          ref={input}
          type="file"
          accept={AUDIO_ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            stage(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />

        {staged.length > 0 && (
          <div className="mt-5 rounded-[18px] border border-stroke p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                Ready to upload · {staged.length}
              </p>
              <button
                type="button"
                onClick={() => setStaged([])}
                className="text-[12px] text-ink-faint transition hover:text-danger"
              >
                Clear all
              </button>
            </div>

            <ul className="space-y-2">
              {staged.map((item, index) => (
                <li key={`${item.file.name}-${index}`} className="flex flex-wrap items-center gap-2">
                  <input
                    value={item.artist}
                    onChange={(e) => patchStaged(index, { artist: e.target.value })}
                    placeholder="Singer or group"
                    aria-label={`Singer for ${item.file.name}`}
                    className={`${field} sm:w-[34%]`}
                  />
                  <input
                    value={item.title}
                    onChange={(e) => patchStaged(index, { title: e.target.value })}
                    placeholder="Song name"
                    aria-label={`Song name for ${item.file.name}`}
                    className={`${field} sm:flex-1`}
                  />
                  <span className="hidden max-w-[30%] truncate font-mono text-[10px] text-ink-faint lg:block">
                    {item.file.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.file.name}`}
                    onClick={() => setStaged((prev) => prev.filter((_, i) => i !== index))}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              disabled={busy}
              onClick={() => void uploadAll()}
              className="accent-glow mt-4 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
              Add {staged.length} {staged.length === 1 ? "song" : "songs"}
            </button>
          </div>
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
                  disabled={busy}
                  onClick={() => void remove(track)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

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
            file that is not really audio is refused rather than stored.
          </p>
        </div>
      </Glass>
    </div>
  );
}

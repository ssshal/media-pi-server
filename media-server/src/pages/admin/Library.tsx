import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Search, Pencil, Trash2, Star, Wand2, RotateCcw, Loader2, XCircle, Film } from "lucide-react";
import Glass from "../../components/Glass";
import { api, artworkUrl } from "../../lib/api";
import type { Movie } from "../../lib/types";
import { formatBytes, formatRuntime } from "../../lib/format";

export default function Library() {
  const [movies, setMovies] = useState<Movie[] | null>(null);
  const [query, setQuery] = useState("");
  const [trash, setTrash] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = () => {
    setMovies(null);
    api.admin.movies({ q: query || undefined, trash: trash ? "true" : undefined })
      .then((d) => setMovies(d.movies))
      .catch((e) => setMessage(e.message));
  };

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [trash]);

  const act = async (id: number, fn: () => Promise<unknown>, note: string) => {
    setBusyId(id);
    setMessage(null);
    try {
      await fn();
      setMessage(note);
      load();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <Glass className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <form
            onSubmit={(e) => { e.preventDefault(); load(); }}
            className="flex min-w-[220px] flex-1 items-center gap-2"
          >
            <div className="relative w-full">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by title…"
                className="w-full rounded-full border border-stroke bg-fill py-2.5 pl-10 pr-4 text-[13px] focus:border-accent/60 focus:outline-none"
              />
            </div>
          </form>

          <button
            onClick={() => setTrash((v) => !v)}
            className={`rounded-full px-4 py-2.5 text-[12px] transition ${
              trash ? "bg-danger/15 text-danger" : "bg-fill-strong text-ink-dim hover:text-ink"
            }`}
          >
            {trash ? "Viewing bin" : "Bin"}
          </button>

          <Link
            to="/admin/upload"
            className="accent-glow rounded-full bg-gradient-to-r from-accent to-accent-2 px-4 py-2.5 text-[12px] font-semibold text-on-accent"
          >
            + Add film
          </Link>
        </div>

        {message && <p className="mt-3 font-mono text-[11px] text-accent">{message}</p>}
      </Glass>

      {movies === null ? (
        <Glass className="grid h-48 place-items-center">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
        </Glass>
      ) : movies.length === 0 ? (
        <Glass className="grid place-items-center px-6 py-16 text-center">
          <Film className="h-7 w-7 text-ink-faint" />
          <p className="mt-3 font-display text-xl">{trash ? "The bin is empty" : "No films yet"}</p>
          <p className="mt-1 text-[13px] text-ink-dim">
            {trash ? "Deleted films appear here until you purge them." : "Upload your first film to get started."}
          </p>
        </Glass>
      ) : (
        <Glass className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[840px] text-left">
              <thead>
                <tr className="border-b border-stroke font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                  <th className="px-5 py-3.5">Film</th>
                  <th className="px-3 py-3.5">Year</th>
                  <th className="px-3 py-3.5">Runtime</th>
                  <th className="px-3 py-3.5">Size</th>
                  <th className="px-3 py-3.5">Format</th>
                  <th className="px-3 py-3.5">Views</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {movies.map((m) => (
                  <tr key={m.id} className="border-b border-stroke/50 transition hover:bg-fill-soft">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-stroke bg-void-3">
                          {m.poster_path && <img src={artworkUrl(m, "poster")!} alt="" className="h-full w-full object-cover" />}
                        </div>
                        <div className="min-w-0">
                          <Link to="/admin/movie/$id" params={{ id: String(m.id) }} className="block truncate text-[13px] text-ink hover:text-accent">
                            {m.title}
                          </Link>
                          <p className="truncate font-mono text-[10px] text-ink-faint">
                            {m.genres.slice(0, 3).join(" · ") || "no genres"}
                            {m.is_featured === 1 && <span className="ml-2 text-accent">★ featured</span>}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-dim">{m.year ?? "—"}</td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-dim">{formatRuntime(m.runtime_sec)}</td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-dim">{formatBytes(m.file_bytes)}</td>
                    <td className="px-3 py-3">
                      <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                        m.needs_conversion ? "bg-warn/15 text-warn" : "bg-success/15 text-success"
                      }`}>
                        {m.needs_conversion ? "CONVERT" : m.video_codec.toUpperCase() || "OK"}
                      </span>
                    </td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-dim">{m.view_count}</td>
                    <td className="px-5 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        {busyId === m.id ? (
                          <Loader2 className="h-4 w-4 animate-spin text-accent" />
                        ) : trash ? (
                          <>
                            <button
                              onClick={() => void act(m.id, () => api.admin.restore(m.id), `Restored "${m.title}"`)}
                              title="Restore" className="rounded-lg p-2 text-ink-dim transition hover:bg-fill-strong hover:text-success"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => {
                                if (confirm(`Permanently delete "${m.title}" and its file? This cannot be undone.`)) {
                                  void act(m.id, () => api.admin.purge(m.id), `Permanently deleted "${m.title}"`);
                                }
                              }}
                              title="Delete forever" className="rounded-lg p-2 text-ink-dim transition hover:bg-fill-strong hover:text-danger"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              onClick={() => void act(m.id, () => api.admin.feature(m.id), `"${m.title}" is now featured`)}
                              title="Set as featured" className={`rounded-lg p-2 transition hover:bg-fill-strong ${m.is_featured ? "text-accent" : "text-ink-dim hover:text-accent"}`}
                            >
                              <Star className="h-3.5 w-3.5" fill={m.is_featured ? "currentColor" : "none"} />
                            </button>
                            {m.needs_conversion === 1 && (
                              <button
                                onClick={() => void act(m.id, () => api.admin.convert(m.id), `Queued conversion for "${m.title}"`)}
                                title="Queue conversion" className="rounded-lg p-2 text-warn transition hover:bg-fill-strong"
                              >
                                <Wand2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <Link to="/admin/movie/$id" params={{ id: String(m.id) }} title="Edit" className="rounded-lg p-2 text-ink-dim transition hover:bg-fill-strong hover:text-accent">
                              <Pencil className="h-3.5 w-3.5" />
                            </Link>
                            <button
                              onClick={() => void act(m.id, () => api.admin.remove(m.id), `Moved "${m.title}" to the bin`)}
                              title="Move to bin" className="rounded-lg p-2 text-ink-dim transition hover:bg-fill-strong hover:text-danger"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Glass>
      )}
    </div>
  );
}

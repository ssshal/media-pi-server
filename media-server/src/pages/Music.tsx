import { useEffect, useState } from "react";
import { Search as SearchIcon, Music2 } from "lucide-react";
import TrackList from "../components/TrackList";
import EmptyState from "../components/EmptyState";
import ErrorState from "../components/ErrorState";
import { api } from "../lib/api";
import type { ArtistName, Track } from "../lib/types";

const PAGE_SIZE = 50;

const SORTS = [
  { key: "recent", label: "Recently added" },
  { key: "title", label: "Song A–Z" },
  { key: "artist", label: "Singer A–Z" },
  { key: "duration", label: "Longest" }
];

/**
 * The whole music library.
 *
 * One search box and one filter, because there are only two facts about a song:
 * what it is called and who sang it. Typing goes to both columns at once, and
 * the singer list is the exact-match view of the same index — a solo act and a
 * band are simply names here, with no distinction to model.
 *
 * Results page in with an explicit button rather than on scroll: a tracklist is
 * read top to bottom, and a list that grows under the reader's eyes is worse
 * than one that waits to be asked.
 */
export default function Music() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [artists, setArtists] = useState<ArtistName[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  // The search box is debounced so a typed word is one request, not eight.
  const [debounced, setDebounced] = useState("");
  const [artist, setArtist] = useState("");
  const [sort, setSort] = useState("recent");

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    let alive = true;
    api.trackArtists().then((list) => alive && setArtists(list)).catch(() => {});
    return () => { alive = false; };
  }, []);

  /** Any change to the query lands back on page 1 — page 4 of an old search is meaningless. */
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setTracks(null);
    setError(null);
    api.tracks({ q: debounced, artist, sort, limit: PAGE_SIZE, page: 1 })
      .then((data) => {
        if (!alive) return;
        setTracks(data.tracks);
        setTotal(data.total);
        setPage(1);
      })
      .catch((err) => alive && setError(err.message))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [debounced, artist, sort]);

  const loadMore = async () => {
    setLoading(true);
    try {
      const data = await api.tracks({ q: debounced, artist, sort, limit: PAGE_SIZE, page: page + 1 });
      setTracks((prev) => [...(prev ?? []), ...data.tracks]);
      setPage((p) => p + 1);
      setTotal(data.total);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  if (error && !tracks) return <ErrorState message={error} />;

  const filtered = Boolean(debounced || artist);
  const remaining = Math.max(total - (tracks?.length ?? 0), 0);

  const field =
    "w-full rounded-full border border-stroke bg-fill px-4 py-2.5 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";

  return (
    <div className="px-4 pt-10 sm:px-6 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl">Music</h1>
          <p className="mt-1 font-mono text-[11px] text-ink-faint">
            {tracks === null
              ? "Loading…"
              : filtered
                ? `${total} ${total === 1 ? "song" : "songs"} matched`
                : `${total} ${total === 1 ? "song" : "songs"}`}
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------ search + filter */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <SearchIcon className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by song or singer…"
            aria-label="Search by song or singer"
            className={`${field} pl-10`}
          />
        </div>

        <select
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          aria-label="Filter by singer"
          className={`${field} w-auto min-w-[180px]`}
        >
          <option value="">Every singer</option>
          {artists.map((a) => (
            <option key={a.name} value={a.name}>
              {a.name} ({a.count})
            </option>
          ))}
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          aria-label="Sort songs"
          className={`${field} w-auto min-w-[160px]`}
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>

        {(query || artist) && (
          <button
            type="button"
            onClick={() => { setQuery(""); setArtist(""); }}
            className="glass rounded-full px-4 py-2.5 text-[12px] text-ink-dim transition hover:text-accent"
          >
            Clear
          </button>
        )}
      </div>

      {/* ------------------------------------------------------------- the list */}
      <div className="mt-8">
        {tracks === null ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton h-[52px] rounded-[14px]" />
            ))}
          </div>
        ) : tracks.length === 0 ? (
          <EmptyState
            icon={<Music2 className="h-6 w-6" />}
            title={filtered ? "Nothing matched" : "No music yet"}
            body={
              filtered
                ? "No song or singer matches that search. Try a different word, or clear the filter."
                : "The music library is empty. Add songs from the admin panel and they will appear here."
            }
          />
        ) : (
          <>
            <TrackList tracks={tracks} />

            <div className="flex flex-col items-center gap-3 pt-8">
              {remaining > 0 ? (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadMore()}
                  className="glass inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent disabled:opacity-40"
                >
                  {loading ? "Loading…" : "Load more songs"}
                  <span className="font-mono text-[10px] text-ink-faint">{remaining} left</span>
                </button>
              ) : (
                <p className="font-mono text-[11px] text-ink-faint">
                  That is the whole library — {total} {total === 1 ? "song" : "songs"}.
                </p>
              )}
              {error && <p className="text-[11px] text-danger">{error}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

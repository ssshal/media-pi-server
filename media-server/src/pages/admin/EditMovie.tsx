import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Loader2, Save, Plus, Trash2, UserPlus, Check } from "lucide-react";
import Glass from "../../components/Glass";
import ArtworkPanel from "./ArtworkPanel";
import { api, artworkUrl, mediaUrl } from "../../lib/api";
import type { Movie, MovieCategory } from "../../lib/types";

type Draft = {
  title: string; original_title: string; year: string; release_date: string;
  runtime_sec: string; overview: string; tagline: string; director: string;
  country: string; language: string; content_rating: string; rating: string;
  trailer_url: string; tmdb_id: string; status: string;
  genres: string[]; credits: { name: string; character: string | null; role: string; photo_path: string | null; order: number }[];
  /** The owner's category, held as a string because that is what a <select> deals in. */
  category_id: string;
};

const field =
  "w-full rounded-[14px] border border-stroke bg-fill px-4 py-2.5 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";
const label = "mb-1.5 block font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Glass className="p-6">
      <h2 className="mb-5 font-display text-lg">{title}</h2>
      {children}
    </Glass>
  );
}

export default function EditMovie() {
  const { id } = useParams({ from: "/site/admin/movie/$id" });
  const navigate = useNavigate();
  const [movie, setMovie] = useState<Movie | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newGenre, setNewGenre] = useState("");
  // The category list is fetched alongside the film so this page can offer the
  // whole list. It is the admin's own list, so an empty category is offered too.
  const [categories, setCategories] = useState<MovieCategory[]>([]);

  useEffect(() => {
    api.admin.categories.list()
      .then((data) => setCategories(data.categories))
      .catch(() => setCategories([]));
  }, []);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    // The admin list is small; reuse it rather than adding another endpoint.
    api.admin.movies()
      .then(({ movies }) => {
        const found = movies.find((m) => String(m.id) === id);
        if (!found) throw new Error("Film not found");
        if (!alive) return;
        setMovie(found);
        setDraft({
          title: found.title, original_title: found.original_title ?? "",
          year: found.year ? String(found.year) : "",
          release_date: found.release_date ?? "",
          runtime_sec: found.runtime_sec ? String(Math.round(found.runtime_sec)) : "",
          overview: found.overview ?? "", tagline: found.tagline ?? "",
          director: found.director ?? "", country: found.country ?? "",
          language: found.language ?? "", content_rating: found.content_rating ?? "",
          rating: found.rating ? String(found.rating) : "",
          trailer_url: found.trailer_url ?? "",
          tmdb_id: found.tmdb_id ? String(found.tmdb_id) : "",
          status: found.status,
          genres: [...found.genres],
          credits: found.credits.map((c) => ({
            name: c.name, character: c.character, role: c.role, photo_path: c.photo_path, order: c.billing_order
          })),
          category_id: found.category_id ? String(found.category_id) : ""
        });
      })
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [id]);

  /**
   * Refresh only the artwork fields after a poster or cover change.
   *
   * Deliberately not a full reload: the draft may hold unsaved edits, and
   * swapping a poster must never silently discard a half-typed synopsis.
   */
  const refreshArtwork = async () => {
    try {
      const { movies } = await api.admin.movies();
      const found = movies.find((m) => String(m.id) === id);
      if (found) setMovie(found);
    } catch {
      // The panel already surfaced the failure to the user.
    }
  };

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const save = async () => {
    if (!draft || !movie) return;
    setSaving(true);
    setError(null);
    try {
      await api.admin.update(movie.id, {
        title: draft.title,
        original_title: draft.original_title,
        year: draft.year ? Number(draft.year) : null,
        release_date: draft.release_date || null,
        runtime_sec: draft.runtime_sec ? Number(draft.runtime_sec) : 0,
        overview: draft.overview,
        tagline: draft.tagline,
        director: draft.director || null,
        country: draft.country,
        language: draft.language,
        content_rating: draft.content_rating || null,
        rating: draft.rating ? Number(draft.rating) : 0,
        trailer_url: draft.trailer_url || null,
        status: draft.status,
        tmdb_id: draft.tmdb_id ? Number(draft.tmdb_id) : null,
        category_id: draft.category_id ? Number(draft.category_id) : null,
        genres: draft.genres,
        credits: draft.credits.map((c, i) => ({ ...c, order: i }))
      } as never);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (error && !draft) {
    return (
      <Glass className="p-8 text-center">
        <p className="text-sm text-danger">{error}</p>
        <Link to="/admin/library" className="mt-4 inline-block text-[12px] text-accent hover:underline">
          Back to library
        </Link>
      </Glass>
    );
  }

  if (!draft || !movie) {
    return <div className="grid h-64 place-items-center"><Loader2 className="h-7 w-7 animate-spin text-accent" /></div>;
  }

  const actors = draft.credits.filter((c) => c.role === "actor" || c.role === "actress");
  const crew = draft.credits.filter((c) => c.role !== "actor" && c.role !== "actress");

  return (
    <div className="space-y-4">
      {/* header */}
      <Glass className="flex flex-wrap items-center gap-4 p-4">
        <button
          onClick={() => navigate({ to: "/admin/library" })}
          className="glass grid h-9 w-9 place-items-center rounded-full text-ink-dim hover:text-accent"
          aria-label="Back"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>

        <div className="h-16 w-11 shrink-0 overflow-hidden rounded-md border border-stroke bg-void-3">
          {movie.poster_path && <img src={artworkUrl(movie, "poster")!} alt="" className="h-full w-full object-cover" />}
        </div>

        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-xl">{draft.title}</h1>
          <p className="font-mono text-[10px] text-ink-faint">
            {movie.file_path} · {(movie.file_bytes / 1e9).toFixed(2)} GB · {movie.video_codec.toUpperCase()}
            {movie.width > 0 && ` · ${movie.width}×${movie.height}`}
          </p>
        </div>

        <Link
          to="/movie/$slug"
          params={{ slug: movie.slug }}
          className="glass rounded-full px-4 py-2 text-[12px] text-ink-dim hover:text-accent"
        >
          View public page
        </Link>

        <button
          onClick={() => void save()}
          disabled={saving}
          className="accent-glow inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent disabled:opacity-40"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
          {saved ? "Saved" : "Save changes"}
        </button>
      </Glass>

      {error && <Glass className="border-danger/30 p-3 text-[12px] text-danger">{error}</Glass>}

      <ArtworkPanel movie={movie} onChange={() => void refreshArtwork()} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Identity">
          <div className="space-y-3">
            <div><span className={label}>Title</span><input value={draft.title} onChange={(e) => set({ title: e.target.value })} className={field} /></div>
            <div><span className={label}>Original title</span><input value={draft.original_title} onChange={(e) => set({ original_title: e.target.value })} className={field} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><span className={label}>Year</span><input value={draft.year} onChange={(e) => set({ year: e.target.value.replace(/[^0-9]/g, "") })} className={field} /></div>
              <div><span className={label}>TMDB id</span><input value={draft.tmdb_id} onChange={(e) => set({ tmdb_id: e.target.value.replace(/[^0-9]/g, "") })} className={field} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><span className={label}>Release date</span><input value={draft.release_date} onChange={(e) => set({ release_date: e.target.value })} placeholder="YYYY-MM-DD" className={field} /></div>
              <div><span className={label}>Runtime (seconds)</span><input value={draft.runtime_sec} onChange={(e) => set({ runtime_sec: e.target.value.replace(/[^0-9]/g, "") })} className={field} /></div>
            </div>
            <div><span className={label}>Tagline</span><input value={draft.tagline} onChange={(e) => set({ tagline: e.target.value })} className={field} /></div>
            <div><span className={label}>Synopsis</span><textarea value={draft.overview} onChange={(e) => set({ overview: e.target.value })} rows={5} className={field + " resize-y"} /></div>
          </div>
        </Section>

        <div className="space-y-4">
          <Section title="Metadata">
            <div className="space-y-3">
              <div>
                <span className={label}>Category</span>
                <select
                  value={draft.category_id}
                  onChange={(e) => set({ category_id: e.target.value })}
                  className={field}
                >
                  {draft.category_id === "" && <option value="">Choose a category…</option>}
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-ink-faint">
                  Yours, not TMDB's — one per film, shown as a tag on the browse page.{" "}
                  <Link to="/admin/categories" className="text-accent hover:underline">Manage the list</Link>
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><span className={label}>Director</span><input value={draft.director} onChange={(e) => set({ director: e.target.value })} className={field} /></div>
                <div><span className={label}>Rating</span><input value={draft.rating} onChange={(e) => set({ rating: e.target.value })} placeholder="0–10" className={field} /></div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div><span className={label}>Country</span><input value={draft.country} onChange={(e) => set({ country: e.target.value })} className={field} /></div>
                <div><span className={label}>Language</span><input value={draft.language} onChange={(e) => set({ language: e.target.value })} className={field} /></div>
                <div><span className={label}>Cert.</span><input value={draft.content_rating} onChange={(e) => set({ content_rating: e.target.value })} className={field} /></div>
              </div>
              <div><span className={label}>Trailer URL</span><input value={draft.trailer_url} onChange={(e) => set({ trailer_url: e.target.value })} className={field} /></div>
              <div>
                <span className={label}>Status</span>
                <select value={draft.status} onChange={(e) => set({ status: e.target.value })} className={field}>
                  <option value="published">Published — visible to everyone</option>
                  <option value="draft">Draft — hidden</option>
                </select>
              </div>
            </div>
          </Section>

          <Section title={`Genres (${draft.genres.length})`}>
            <div className="flex flex-wrap gap-1.5">
              <AnimatePresence>
                {draft.genres.map((g) => (
                  <motion.span
                    key={g}
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-3 py-1.5 text-[12px] text-accent"
                  >
                    {g}
                    <button onClick={() => set({ genres: draft.genres.filter((x) => x !== g) })} className="hover:text-danger">
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </motion.span>
                ))}
              </AnimatePresence>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const v = newGenre.trim();
                if (v && !draft.genres.includes(v)) set({ genres: [...draft.genres, v] });
                setNewGenre("");
              }}
              className="mt-3 flex gap-2"
            >
              <input value={newGenre} onChange={(e) => setNewGenre(e.target.value)} placeholder="Add a genre…" className={field} />
              <button type="submit" className="glass grid h-10 w-11 shrink-0 place-items-center rounded-[14px] text-accent">
                <Plus className="h-4 w-4" />
              </button>
            </form>
          </Section>
        </div>
      </div>

      <Section title={`Cast (${actors.length} actors & actresses)`}>
        <div className="space-y-2">
          {actors.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-[14px] bg-fill-soft px-3 py-2">
              <div className="h-9 w-9 shrink-0 overflow-hidden rounded-full border border-stroke bg-void-3">
                {c.photo_path && <img src={mediaUrl(c.photo_path)!} alt="" className="h-full w-full object-cover" />}
              </div>
              <input
                value={c.name}
                onChange={(e) => {
                  const credits = [...draft.credits];
                  const target = credits.indexOf(c);
                  credits[target] = { ...c, name: e.target.value };
                  set({ credits });
                }}
                placeholder="Name"
                className="min-w-[140px] flex-1 rounded-full border border-stroke bg-fill px-3.5 py-2 text-[12px] focus:border-accent/60 focus:outline-none"
              />
              <input
                value={c.character ?? ""}
                onChange={(e) => {
                  const credits = [...draft.credits];
                  const target = credits.indexOf(c);
                  credits[target] = { ...c, character: e.target.value };
                  set({ credits });
                }}
                placeholder="Character"
                className="min-w-[120px] flex-1 rounded-full border border-stroke bg-fill px-3.5 py-2 text-[12px] focus:border-accent/60 focus:outline-none"
              />
              <select
                value={c.role}
                onChange={(e) => {
                  const credits = [...draft.credits];
                  const target = credits.indexOf(c);
                  credits[target] = { ...c, role: e.target.value };
                  set({ credits });
                }}
                className="rounded-full border border-stroke bg-fill px-3 py-2 text-[12px] focus:border-accent/60 focus:outline-none"
              >
                <option value="actor">Actor</option>
                <option value="actress">Actress</option>
              </select>
              <button
                onClick={() => set({ credits: draft.credits.filter((x) => x !== c) })}
                className="rounded-lg p-2 text-ink-faint transition hover:text-danger"
                aria-label="Remove"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        <button
          onClick={() => set({ credits: [...crew, ...actors, { name: "", character: "", role: "actor", photo_path: null, order: actors.length }] })}
          className="glass mt-3 inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[12px] text-ink-dim transition hover:text-accent"
        >
          <UserPlus className="h-3.5 w-3.5" />
          Add cast member
        </button>
      </Section>
    </div>
  );
}

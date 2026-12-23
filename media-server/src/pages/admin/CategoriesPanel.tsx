import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Lock, Plus, Tag, Trash2 } from "lucide-react";
import Glass from "../../components/Glass";
import { api } from "../../lib/api";
import type { MovieCategory } from "../../lib/types";

/**
 * The owner's film categories.
 *
 * Deliberately not genres. Genres arrive from TMDB with the film's metadata and
 * belong to a film in the plural; a category exists only because the owner made
 * it, belongs to exactly one film each, and is the only thing the public browse
 * page's tag cloud shows.
 *
 * "Unknown" is listed here like any other category, but marked and locked. It is
 * the fallback an upload lands in when nothing was picked, and where a deleted
 * category's films are re-filed — so the server refuses to rename or remove it,
 * and this panel shows why rather than offering a button that would fail.
 */
export default function CategoriesPanel() {
  const [categories, setCategories] = useState<MovieCategory[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.admin.categories.list();
      setCategories(data.categories);
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      setCategories([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    const value = name.trim();
    if (!value) return;
    setBusy(true);
    setNote(null);
    try {
      await api.admin.categories.create(value);
      setName("");
      setNote({ ok: true, text: `“${value}” added.` });
      await load();
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /** Rename in place. Saved on blur or Enter, and skipped when nothing changed. */
  const rename = async (category: MovieCategory, value: string) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === category.name) {
      // Put the old name back in the box: an emptied field is not a rename.
      setCategories((prev) => (prev ?? []).map((c) => (c.id === category.id ? { ...c, name: category.name } : c)));
      return;
    }
    setBusyId(category.id);
    setNote(null);
    try {
      const updated = await api.admin.categories.update(category.id, trimmed);
      setCategories((prev) => (prev ?? []).map((c) => (c.id === category.id ? updated : c)));
      setNote({ ok: true, text: `Renamed to “${updated.name}”.` });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      // The server kept the old name, so the panel must show it too.
      setCategories((prev) => (prev ?? []).map((c) => (c.id === category.id ? { ...c, name: category.name } : c)));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * Delete.
   *
   * The confirmation names how many films will move, because that is the part
   * that is easy to miss: deleting a category does not delete its films, it
   * re-files them under Unknown.
   */
  const remove = async (category: MovieCategory) => {
    const question = category.count > 0
      ? `Delete “${category.name}”? Its ${category.count} film${category.count === 1 ? "" : "s"} ` +
        `will move to Unknown. No film is deleted.`
      : `Delete “${category.name}”? No films are filed under it.`;
    if (!window.confirm(question)) return;

    setBusyId(category.id);
    setNote(null);
    try {
      const result = await api.admin.categories.remove(category.id);
      setNote({
        ok: true,
        text: result.moved > 0
          ? `“${category.name}” deleted — ${result.moved} film${result.moved === 1 ? "" : "s"} moved to Unknown.`
          : `“${category.name}” deleted.`
      });
      await load();
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  const field =
    "w-full rounded-[14px] border border-stroke bg-fill px-4 py-2.5 text-[13px] text-ink " +
    "placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";
  const rowField =
    "min-w-0 flex-1 rounded-full border border-stroke bg-fill px-4 py-2 text-[13px] text-ink " +
    "placeholder:text-ink-faint focus:border-accent/60 focus:outline-none disabled:opacity-60";

  const total = categories?.length ?? 0;

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <div className="flex items-center gap-2.5">
          <Tag className="h-4 w-4 text-accent" />
          <h2 className="font-display text-xl">Movie categories</h2>
        </div>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Your own filing for the film library — one category per film, chosen when you upload it.
          These are <span className="text-ink">not genres</span>: genres come from TMDB and a film has
          several, while a category is yours and a film has exactly one.
        </p>
        <p className="mt-2 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Every category you make here appears as a tag on the public browse page, so viewers can pick
          one directly. A category with no films in it is not shown to them.
        </p>

        <form
          onSubmit={(e) => { e.preventDefault(); void add(); }}
          className="mt-5 flex flex-wrap gap-2"
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New category name — e.g. Action"
            maxLength={60}
            className={field + " min-w-[220px] flex-1"}
          />
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="accent-glow inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent transition disabled:opacity-35"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Add category
          </button>
        </form>

        {note && (
          <p className={`mt-3 font-mono text-[11px] ${note.ok ? "text-accent" : "text-danger"}`}>{note.text}</p>
        )}
      </Glass>

      {categories === null ? (
        <Glass className="grid h-40 place-items-center">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
        </Glass>
      ) : (
        <Glass className="p-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-stroke px-6 py-4">
            <h3 className="font-display text-lg">
              {total} {total === 1 ? "category" : "categories"}
            </h3>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
              rename in place · Enter to save
            </p>
          </div>

          <div className="divide-y divide-stroke/50">
            {categories.map((category) => {
              const locked = category.slug === "unknown";
              return (
                <div key={category.id} className="flex flex-wrap items-center gap-3 px-6 py-3.5">
                  <div className="flex w-full min-w-0 flex-1 items-center gap-2 sm:w-auto">
                    <input
                      defaultValue={category.name}
                      disabled={locked || busyId === category.id}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                        if (e.key === "Escape") { e.currentTarget.value = category.name; e.currentTarget.blur(); }
                      }}
                      onBlur={(e) => void rename(category, e.target.value)}
                      aria-label={`Rename ${category.name}`}
                      className={rowField}
                    />
                    {busyId === category.id
                      ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                      : locked && <Lock className="h-3.5 w-3.5 shrink-0 text-ink-faint" />}
                  </div>

                  <span className="font-mono text-[11px] text-ink-faint">
                    <span className="text-accent">{category.count}</span>{" "}
                    film{category.count === 1 ? "" : "s"}
                  </span>

                  <span className="font-mono text-[10px] text-ink-faint">
                    /browse?category={category.slug}
                  </span>

                  {locked ? (
                    <span
                      title="Unknown is where films go when no category is chosen. It cannot be renamed or deleted."
                      className="inline-flex items-center gap-1.5 rounded-full bg-fill-strong px-3 py-1.5 text-[11px] text-ink-faint"
                    >
                      <Lock className="h-3 w-3" />
                      protected fallback
                    </span>
                  ) : (
                    <button
                      onClick={() => void remove(category)}
                      disabled={busyId === category.id}
                      title="Delete category"
                      className="rounded-lg p-2 text-ink-dim transition hover:bg-fill-strong hover:text-danger disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <p className="border-t border-stroke px-6 py-4 text-[12px] leading-relaxed text-ink-faint">
            <Check className="mr-1.5 inline h-3 w-3 text-accent" />
            Deleting a category never deletes a film — its films move to Unknown, and you can re-file
            them from the library or from a film's edit page.
          </p>
        </Glass>
      )}
    </div>
  );
}

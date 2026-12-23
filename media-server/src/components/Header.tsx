import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import NavLink from "./NavLink";
import { Search, Zap, ZapOff, Menu, X, Bookmark } from "lucide-react";
import { useSite } from "../lib/site";
import { isLite, setLite } from "../lib/device";

/**
 * The top menu. ⚠️ **A label here is not the route's name.** "Movies" points at
 * `/browse`, and the screen behind it is still the Browse page — its heading is "The
 * collection" and it owns searching, filtering and sorting. Renaming the route to match
 * the label would break every `to="/browse"` in the app, the `?genre=` and `?category=`
 * permalinks people have bookmarked, and nothing about the page would work better.
 */
const NAV = [
  { to: "/", label: "Home", end: true },
  { to: "/browse", label: "Movies", end: false },
  { to: "/music", label: "Music", end: false },
  { to: "/books", label: "Books", end: false },
  { to: "/watchlist", label: "Watchlist", end: false }
];

export default function Header() {
  const { config } = useSite();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [lite, setLiteState] = useState(isLite);
  const [menuOpen, setMenuOpen] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    navigate({ to: "/browse", search: { q: query.trim() } });
    setMenuOpen(false);
  };

  const toggleLite = () => {
    const next = !lite;
    setLite(next);
    setLiteState(next);
  };

  return (
    <header className="sticky top-0 z-50 px-3 pt-3 sm:px-5">
      <div className="glass mx-auto flex max-w-[1600px] items-center gap-3 rounded-[18px] px-3 py-2.5 sm:px-4">
        <Link to="/" className="group flex shrink-0 items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-gradient-to-br from-accent to-accent-2 shadow-[0_0_20px_color-mix(in_srgb,var(--color-accent)_50%,transparent)]">
            <span className="font-display text-[15px] font-bold text-on-accent">A</span>
          </span>
          <span className="font-display text-[17px] tracking-tight text-ink transition group-hover:text-glow">
            {config.siteName}
          </span>
        </Link>

        <nav className="ml-2 hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `rounded-full px-3.5 py-1.5 text-[13px] transition ${
                  isActive ? "bg-accent/15 text-accent" : "text-ink-dim hover:text-ink hover:bg-fill-strong"
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <form onSubmit={submit} className="ml-auto hidden flex-1 max-w-sm items-center gap-2 sm:flex">
          <div className="relative w-full">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the collection…"
              aria-label="Search films"
              className="w-full rounded-full border border-stroke bg-fill py-2 pl-9 pr-3 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40"
            />
          </div>
        </form>

        <button
          onClick={toggleLite}
          title={lite ? "Lite mode is on — animations and blur reduced" : "Enable Lite mode for older devices"}
          aria-label="Toggle Lite mode"
          className={`grid h-9 w-9 place-items-center rounded-full border transition ${
            lite ? "border-accent/50 bg-accent/15 text-accent" : "border-stroke text-ink-faint hover:text-ink"
          }`}
        >
          {lite ? <ZapOff className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
        </button>

        <button
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="Toggle menu"
          className="grid h-9 w-9 place-items-center rounded-full border border-stroke text-ink-dim md:hidden"
        >
          {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </button>
      </div>

      {menuOpen && (
        <div className="glass mx-auto mt-2 max-w-[1600px] rounded-[18px] p-3 md:hidden">
          <form onSubmit={submit} className="mb-2 flex items-center gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search films…"
              className="w-full rounded-full border border-stroke bg-fill px-4 py-2 text-[13px] focus:border-accent/60 focus:outline-none"
            />
          </form>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm text-ink-dim hover:bg-fill-strong hover:text-ink"
            >
              {item.label === "Watchlist" && <Bookmark className="h-3.5 w-3.5" />}
              {item.label}
            </NavLink>
          ))}
        </div>
      )}
    </header>
  );
}

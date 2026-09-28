/**
 * Themes and accents — the two axes of the site's look.
 *
 * A **theme** is a complete token set: ground, ink, glass, hairlines, shadows,
 * status colours and an accent trio, declared in `src/index.css` under
 * `:root[data-theme="…"]`. A component never knows which theme is active; it only
 * ever reads tokens. Switching themes re-points them and the whole site follows.
 *
 * An **accent** is an optional override layered on top of a theme — it replaces
 * the accent trio and nothing else. `"theme"` means "leave the theme alone", and
 * is stored as an empty `data-accent` attribute.
 *
 * Both are **site-wide settings the admin chooses**, not viewer preferences: the
 * look of the site is the owner's decision, so neither is stored per viewer. They
 * are cached in `localStorage` purely so the first paint is already correct
 * instead of showing the default and then visibly switching.
 *
 * Adding a theme means four places: a `:root[data-theme="…"]` block in
 * index.css, a row here, the `THEMES` list in `server/routes/admin.ts` (which
 * validates the write), and nothing else.
 */

export type Theme = {
  key: string;
  name: string;
  /** Shown under the name in the picker. */
  note: string;
  light: boolean;
  /** Swatch colours for the picker card — the theme's ground, ink and accent. */
  ground: string;
  ink: string;
  accent: string;
};

export const THEMES: Theme[] = [
  {
    key: "amber",
    name: "Amber",
    note: "Projector light in a dark room. The original.",
    light: false,
    ground: "#0a0705",
    ink: "#f7f1e6",
    accent: "linear-gradient(135deg,#f5a524,#ff7a45)"
  },
  {
    key: "midnight",
    name: "Midnight",
    note: "Neutral dark, no warm cast. Cooler and crisper.",
    light: false,
    ground: "#0a0b0e",
    ink: "#eceff5",
    accent: "linear-gradient(135deg,#5ea9ff,#8b7bff)"
  },
  {
    key: "nord",
    name: "Nord",
    note: "Blue slate and frost. Quiet in a bright room.",
    light: false,
    ground: "#0d141c",
    ink: "#e5eaf2",
    accent: "linear-gradient(135deg,#88c0d0,#81a1c1)"
  },
  {
    key: "forest",
    name: "Forest",
    note: "Deep green, moss and teal. Warm without orange.",
    light: false,
    ground: "#07110c",
    ink: "#e7f0e8",
    accent: "linear-gradient(135deg,#8ed15f,#3fae7a)"
  },
  {
    key: "daylight",
    name: "Daylight",
    note: "Ink on paper. The light theme.",
    light: true,
    ground: "#f7f3ec",
    ink: "#1d1811",
    accent: "linear-gradient(135deg,#d97706,#ea580c)"
  },
  {
    key: "blush",
    name: "Blush",
    note: "Light, with a rose cast. Softer than Daylight.",
    light: true,
    ground: "#fdf3f4",
    ink: "#241a1d",
    accent: "linear-gradient(135deg,#be185d,#db2777)"
  }
];

export type Accent = { key: string; label: string; swatch: string; hint?: string };

export const ACCENTS: Accent[] = [
  {
    key: "theme",
    label: "Match theme",
    // A conic sweep rather than a gradient: it reads as "whatever the theme
    // wants", which is exactly what this option means.
    swatch: "conic-gradient(from 210deg,#f5a524,#22d3ee,#8b5cf6,#f43f5e,#f5a524)",
    hint: "Use the theme's own accent colour"
  },
  { key: "amber", label: "Amber", swatch: "linear-gradient(135deg,#f5a524,#ff7a45)" },
  { key: "violet", label: "Violet", swatch: "linear-gradient(135deg,#8b5cf6,#d946ef)" },
  { key: "cyan", label: "Cyan", swatch: "linear-gradient(135deg,#22d3ee,#6366f1)" },
  { key: "crimson", label: "Crimson", swatch: "linear-gradient(135deg,#f43f5e,#fb923c)" }
];

export const DEFAULT_THEME = "amber";

const THEME_KEY = "ac_theme";
const ACCENT_KEY = "ac_accent";

const isKnownTheme = (key: string) => THEMES.some((t) => t.key === key);

/**
 * Point the page at a theme.
 *
 * An unknown key falls back to the default rather than being written through: an
 * unrecognised `data-theme` matches no block in index.css, so the site would drop
 * to its bare `:root` values — a broken-looking page rather than an error.
 */
export function applyTheme(key: string | undefined | null, persist = false): void {
  const safe = key && isKnownTheme(key) ? key : DEFAULT_THEME;
  document.documentElement.dataset.theme = safe;
  if (persist) {
    try { localStorage.setItem(THEME_KEY, safe); } catch { /* private mode */ }
  }
}

/** `"theme"` removes the override entirely, handing the accent back to the theme. */
export function applyAccent(key: string | undefined | null, persist = false): void {
  const el = document.documentElement;
  if (!key || key === "theme") delete el.dataset.accent;
  else el.dataset.accent = key;
  if (persist) {
    try { localStorage.setItem(ACCENT_KEY, key ?? "theme"); } catch { /* private mode */ }
  }
}

/**
 * The last look the server gave us, applied before the first paint.
 *
 * Called from main.tsx, ahead of React: without it the site paints the default
 * theme and then switches once `/api/config` answers, which is a visible flash on
 * every page load.
 */
export function restorePreferences(): void {
  try {
    applyTheme(localStorage.getItem(THEME_KEY));
    applyAccent(localStorage.getItem(ACCENT_KEY));
  } catch { /* private mode — the defaults are already correct */ }
}

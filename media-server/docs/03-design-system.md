# 03 — Design System: "Obsidian Cinema"

Futuristic + classic + clean + glassmorphism + 3D + animation — held together by
one rule: **restraint is what makes it look expensive.**

Glassmorphism fails when it is used everywhere. 3D fails when it never stops
moving. The system below is deliberately disciplined: a calm, near-black stage;
glass reserved for surfaces that genuinely float; motion with weight and purpose;
and a single accent colour doing all the shouting.

---

## 1. The concept

A **private IMAX lobby at night.** Deep black space, the room lit only by warm
amber projectors and film-grain texture. Serif titles (classic cinema) floating
over frosted glass (futuristic). The tension between those two is the whole
identity.

## 2. Design tokens

### Colour

    --void:        #05060a     /* page base, near-black with a blue cast  */
    --void-2:      #0a0d18     /* raised sections                          */
    --glass:       rgba(255,255,255,0.055)
    --glass-hi:    rgba(255,255,255,0.10)   /* hover / active glass        */
    --stroke:      rgba(255,255,255,0.12)
    --stroke-hi:   rgba(255,255,255,0.28)
    --ink:         #eef1f8     /* primary text                             */
    --ink-dim:     #9aa3b8     /* secondary                                */
    --ink-faint:   #5d6580     /* tertiary                                 */

    /* accent — one hue, user-swappable in admin settings */
    --accent:      #7c5cff     /* electric violet                          */
    --accent-2:    #22d3ee     /* cyan — gradient partner only             */
    --accent-glow: rgba(124,92,255,0.45)

    --success: #34d399   --warn: #fbbf24   --danger: #f87171

The page background is a flat near-black (`--color-void`) with a faint film-grain
overlay, and nothing else. There is deliberately no ambient colour layer: the
posters and backdrops are the only things on screen allowed to carry colour, and
the accent hue is spent on interactive elements. Never a hard colour anywhere.

### Glass recipe (the core primitive)

    .glass {
      background: linear-gradient(135deg,
                    rgba(255,255,255,0.09), rgba(255,255,255,0.03));
      backdrop-filter: blur(22px) saturate(180%);
      -webkit-backdrop-filter: blur(22px) saturate(180%);
      border: 1px solid var(--stroke);
      border-radius: 20px;
      box-shadow:
        0 8px 32px rgba(0,0,0,0.45),          /* depth      */
        inset 0 1px 0 rgba(255,255,255,0.14), /* top bevel  */
        inset 0 -1px 0 rgba(0,0,0,0.20);      /* bottom     */
    }

Two refinements that separate this from generic glassmorphism:

- **Gradient hairline border.** A `::before` overlay with a 1px gradient stroke,
  masked to the border only, so the edge catches light on the top-left and fades
  at the bottom-right — like real bevelled glass.
- **Specular sheen.** A `::after` diagonal highlight sweep that follows the
  pointer, so the glass appears to reflect a moving light source.

### Typography — classic over futuristic

| Role | Face | Notes |
|---|---|---|
| Display / titles | **Playfair Display** (or Cormorant Garamond) | The "classic cinema" voice. Used large, tight tracking. |
| UI / body | **Inter** (or Geist) | Neutral, legible, modern. |
| Numerals / meta | **JetBrains Mono** | Runtime, years, badges — the "futuristic instrument" voice. |

Fallbacks are self-hosted, never CDN — the Pi may be offline from the internet.

### Space, radius, elevation

- 8px spacing scale; generous whitespace — clean means *empty*.
- Radii: 12 (controls) / 20 (cards) / 28 (panels) / 999 (pills).
- Three elevation levels only, mapped to shadow+blur intensity. No ad-hoc shadows.

## 3. Motion language

One principle: **everything has mass.** Springs, not linear easings. Nothing
teleports; nothing bounces cartoonishly.

    entrance:   opacity 0→1, y 24→0, spring(stiffness 260, damping 26)
    stagger:    40ms per child, capped at 8 then batched
    hover:      scale 1.02, y -4, spring(stiffness 400, damping 30)
    page:       crossfade + 12px slide, 260ms
    shared:     poster element morphs from grid card → detail hero (layoutId)

Signature moments, each used exactly once so they stay special:

- **Cinematic boot.** Logo resolves from a blur, a light streak sweeps across,
  the backdrop fades up, then the grid staggers in. ~900ms total, once per session.
- **Card → detail morph.** The poster flies and expands into the hero backdrop.
- **Spotlight cursor.** A soft radial glow tracks the pointer across glass panels
  and over cards, driven by CSS custom properties updated in a rAF loop.
- **Progress ring.** Continue-watching cards carry an animated arc that draws
  itself in on scroll into view.
- **Number tickers.** Admin stats count up on mount — monospace, snapping digits.
- **Skeleton shimmer.** Loading states are glass skeletons with a travelling
  sheen, never spinners.

**Reduced motion is respected fully.** With `prefers-reduced-motion: reduce`,
entrances become simple opacity fades and nothing moves on its own.

## 4. 3D strategy — where 3D earns its place

3D is expensive. It runs in the *viewer's* browser (so it costs the Pi nothing),
but it can still melt a phone. So it is tiered:

**Tier 1 — CSS 3D (always on, cheap).** Cards tilt in real perspective on hover:
`perspective: 1000px` with `rotateX/rotateY` derived from pointer position
(max ±8°), a parallax poster/gloss layer, and a light-source highlight that tracks
the cursor. This delivers the 3D *feeling* everywhere, at effectively zero cost.

**Tier 2 — WebGL hero (desktop, on by default).** React Three Fiber in the home
hero: a slowly rotating glass monolith / film-reel abstraction, a drifting particle
field with depth-of-field, and an environment-lit material that refracts the
accent colour. Reacts subtly to cursor and scroll. Runs at a capped 60fps, pauses
when off-screen or the tab is hidden.

**Tier 3 — ambient shader (optional).** A full-page low-cost fragment shader
(gradient noise flow) as the living background. Can be swapped for a static
gradient by the user. Not implemented. An amber "aurora orb" layer was built here
first and has since been **removed** — the flat void background is the current
answer, so this tier is now a pure proposal and would have to be opted into.

**Automatic degradation.** On device detection — low `hardwareConcurrency`,
no WebGL2, mobile UA, or `saveData` — we drop to Tier 1 only and reduce blur
radius. Plus a **manual "Lite mode" toggle** in the header that instantly
disables WebGL, heavy blur, and particles. One switch, big win on old devices.

## 5. Public site — page by page

**Home** — the showpiece.
- Full-bleed hero: featured film's backdrop, darkened and blurred, with the WebGL
  monolith floating over it. Serif title, tagline, runtime/rating/genre chips
  (mono), and two buttons: **▶ Play** and **+ Watchlist**.
- **Continue Watching** row (hidden until there is history): landscape glass cards
  with backdrop imagery, an animated progress arc, and "23 min left".
- Then curated rows, each horizontally scrollable with momentum and edge fades:
  *Recently Added* · *Top Rated* · *By Genre* · *Because you watched…* (derived
  locally from this device's history — no accounts needed).
- A sticky glass header that condenses on scroll, with instant search (⌘K /
  Ctrl-K command palette with fuzzy match and poster thumbnails).

**Browse / Library** — filter rail in glass (genre, year range, rating, actor,
runtime), sort pills, and a responsive poster grid: 6 cols → 4 → 3 → 2. Infinite
scroll with staggered reveal. Result count in mono.

**Movie detail** — the backdrop becomes a blurred, slowly-panning hero. Glass
panel carries the poster, serif title, year/runtime/rating, synopsis, genre chips,
and a **cast carousel** — actors and actresses as circular portraits with names
and character names on hover. Tabs for *Details* / *Cast* / *Subtitles*.
"More like this" grid below.

**Player** — custom, not the browser default:
- Deep-black theatre page; the rest of the UI fades away.
- Glass control bar that auto-hides after 2.5 s of stillness, returns on movement.
- Big animated centre play/pause that blooms and fades.
- **Hover-scrub thumbnail previews** generated from ffmpeg sprite sheets.
- Buffered-range indicator, chapters, playback speed, subtitle menu, PiP,
  fullscreen, volume with a glass slider, keyboard shortcuts (space, ←/→, J/K/L,
  F, M, ↑/↓), and a 10-second skip with an animated ripple.
- **"Resume from 42:17"** toast on open, with "Start over".
- Next-up card slides in during the final 30 seconds.

**Watchlist** — saved films for this device, with a "watched" filter.

## 6. Admin dashboard — page by page

Same language, tuned for density and control. Glass panels on the void, but more
compact and more mono-numerals.

- **Overview:** animated stat tiles — total films, storage used (with a glass
  capacity ring showing free space), total views, **live viewers right now** via
  SSE. Below: a storage-by-genre chart, a 30-day views sparkline, and a processing
  queue widget with progress bars.
- **Library:** the operational table — poster thumb, title, year, genre, size,
  status pill (published/draft/processing/failed), views, actions. Inline edit,
  multi-select, bulk publish/delete, search and status filters. Virtualised so it
  stays smooth at thousands of rows.
- **Upload wizard:** drag-and-drop glass drop zone (with a 3D-tilted file card as
  it hovers) → resumable progress with speed/ETA and pause/resume → auto-probe
  shows detected codec/resolution/duration → **"Fetch from TMDB"** fills title,
  year, synopsis, genres, cast, and offers poster/backdrop choices → review →
  publish. Incompatible files explain *why* and offer background conversion.
- **Edit movie:** every field, a chip-based cast editor with drag-to-reorder
  billing, poster/backdrop replace, subtitle attach, trailer URL, feature toggle.
- **Trash:** soft-deleted films, restorable, with real file deletion behind a
  typed confirmation.
- **Jobs:** conversion queue with progress, ETA, and cancellation.
- **Settings:** site name, accent-colour picker with live preview, featured film,
  Lite-mode default, TMDB key, admin password change, and a storage/retention rule.

## 7. Responsive & quality bars

- **Mobile-first breakpoints:** 360 / 640 / 1024 / 1440 / 1920+.
- **Touch:** no hover-only affordances — a long-press/tap fallback for every hover
  reveal; 44px minimum hit targets; the player gets large thumb-reachable controls.
- **Accessibility:** WCAG AA contrast on text over glass (we test against the
  brightest backdrop and accent state, the worst case), full keyboard navigation,
  visible focus rings that match the accent, ARIA on the player, and captions
  track support.
- **Performance budgets:** first load JS < 200 KB gzipped (3D split into a lazy
  chunk that loads only when the hero is in view); glass blur capped by device
  tier; images served as AVIF/WebP with explicit dimensions to prevent layout shift.
- **States:** every screen ships designed empty, loading, and error states — not
  just the happy path.

## 8. A sample of the aesthetic direction

The home hero, described in words so it can be reacted to before it is built:

> The film's own backdrop fills the screen, desaturated and drifting slowly. Over
> it, a violet-to-cyan aurora breathes behind frosted glass. On the left, the title
> in large serif, its first letter catching a slow specular sweep. Beneath it, a
> mono line of metadata — `2024 · 2h 18m · PG-13 · ★ 8.4`. Two glass buttons; the
> primary one glows and shifts its gradient under the pointer. On the right, a
> translucent 3D monolith turns gently, refracting the accent colour, its particles
> drifting toward the cursor. Scroll, and the hero's backdrop parallaxes away while
> the Continue Watching row rises into place, arcs drawing themselves.

If that description is right, the design is right — and it is cheap to change
here, on paper, rather than after it is built.

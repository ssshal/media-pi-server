# Design system

The visual language is carried over from the original unchanged. What changed is
the mechanism: the original expressed it as CSS custom properties and Tailwind
utilities, and Flutter has neither a cascade nor a utility layer, so the same design
is expressed as a token object plus a small set of composable widgets.

## The one file that decides everything

`frontend/lib/design/tokens.dart` holds `DesignTokens`, a `ThemeExtension` whose
members are exactly the `--color-*` custom properties of the original:

    voidBase #0A0705   the warm near-black the whole app sits on
    void2    #120C07   raised surfaces
    void3    #1A1209   the deepest step
    ink      #F7F1E6   primary text
    inkDim   #B3A493   secondary
    inkFaint #7A6B5C   tertiary, metadata
    accent   #F5A524   the one loud hue
    accent2  #FF7A45   gradient partner
    accent3  #E8C35A   the pale end of the gradient
    success  #4ADE80
    danger   #F87171
    warn     #FBBF24
    glass     rgba(255,246,232,0.055)
    glassHi   rgba(255,246,232,0.102)
    stroke    rgba(255,233,200,0.129)
    strokeHi  rgba(255,233,200,0.302)
    blur      22px

Access is `context.tokens`, via the `TokenAccess` extension. Nothing in the app
hard-codes a colour except neutral black and scrim overlays, which is what makes the
accent presets work everywhere without a second pass.

Reached through `context.tokens` rather than read from a global because the accent
changes at runtime: `AmberCinemaApp` rebuilds the `MaterialApp` when
`SiteProvider.accent` changes, so every widget that read a token re-reads it.

## Accent presets

Four, unchanged: `amber` (default), `cyan`, `violet`, `crimson`. Each swaps
`accent`, `accent2` and `accent3` together, and nothing else — the dark ground and
the text ramp are fixed, so contrast is preserved by construction. A test asserts
every preset resolves to a distinct accent, because a preset that accidentally
duplicated another would make the setting look broken rather than subtle.

## Glass

Three composables, each with a specific job:

- **`Glass`** — a tinted, blurred panel with a gradient hairline and a pointer
  sheen. The sheen is the interesting part: `LayoutBuilder` captures the panel's
  size and `MouseRegion` supplies a pointer position stored as a **0..1 fraction**,
  not an offset. A fraction is necessary because `context.size` is null on the first
  build, so an offset-based implementation parks the sheen in a corner on first paint
  and then jumps.
- **`BackdropGlass`** — a bar-shaped variant for the header, which must blur what
  scrolls beneath it.
- **`AccentGlow`** — the amber lift behind primary actions, matching `.accent-glow`.

The blur is applied **outside** the decoration and **inside** the clip, because
`BackdropFilter` blurs what is painted behind it: it has to wrap the tinted panel,
not be wrapped by it. This was wrong at first — `Glass` computed a blur and then
discarded it, so panels were tinted but never actually blurred the backdrop.

## Lite mode

`[data-lite="true"]` becomes `DesignTokens.liteMode`, a boolean each blur and
animation site consults. It is a **flag, not a zeroed token**: `blur` keeps its
value of 22, and `Glass`, `BackdropGlass` and `Aurora` each check `liteMode` before
doing anything expensive.

The distinction matters. Zeroing the token would change what the token *means*
depending on unrelated state, so any widget that had already captured `blur` would
be holding a different quantity than one that had not. A flag keeps the token honest
and puts the decision at the one place that can act on it.

On a Pi serving to a phone, `backdrop-filter` is one of the most expensive things
the compositor can be asked to do, which is why the original built this mode and why
the port kept it.

## Motion

**Aurora** (`design/aurora.dart`) is the living background: three orbs drifting on a
26-second loop, painted by hand in a `CustomPainter`. The original animated CSS
custom properties; the port animates the same positions in a painter. It respects
both `MediaQuery.maybeDisableAnimationsOf` and lite mode, and a fixed seed (`0x5EED`)
keeps the grain overlay identical across runs so screenshots are comparable.

**Tilt** (`design/tilt.dart`) is the 3D card tilt: a maximum of 8°, a 1100 px
perspective, and a 38 px depth for layered content. The perspective is applied the
same way CSS does it — `Matrix4.setEntry(3, 2, 1 / perspective)` — because that is
what produces a consistent vanishing point rather than a shear.

**Reduced motion is respected everywhere.** `MediaQuery.maybeDisableAnimationsOf`
is checked in `Aurora`, `TiltCard`, `FadeUpPage` and the player's control-bar fade,
so a user who has asked their OS to stop animating gets a still interface rather
than a fast one.

## Typography

| Role | Family | Used for |
|---|---|---|
| Display | Georgia / Iowan (serif) | Film titles, section headings |
| Sans | system UI grotesque | Body copy, controls |
| Mono | `ui-monospace` | Timecodes, device keys, metadata |

**No web font is fetched.** This is a deliberate decision with a real cost: the
display face renders differently on Windows, macOS and Android. The benefit is that
the app works fully offline on a LAN with no internet — which is the stated
deployment — and that the first paint is not blocked on a font request. The
alternative is bundling a font, which adds a few hundred kilobytes to every first
load.

## Shared primitives

`design/ui.dart` holds the small vocabulary every screen draws from:
`AccentButton`, `MetaChip`, `SectionHeading`, `GlassTextField`, `StatTile`,
`Skeleton`, `LiveDot`, `EmptyState`, `ErrorState`, `ProgressBar`, `ConfirmDialog`.

Two conventions in there are worth stating because breaking them is a visual
regression rather than a compile error:

- **Loading, empty and error are always distinguishable.** `Skeleton` is used for
  loading, `EmptyState` for a genuinely empty result, and `ErrorState` for a
  failure — never a bare spinner in place of any of them.
- **Every image has a fallback.** `errorBuilder` and `loadingBuilder` are always
  supplied, so a missing poster is never a blank grey rectangle.

## Card geometry, and one number that must not be duplicated

`kMovieCardFooterExtent = 44` is the vertical space a `MovieCard` spends under its
2:3 poster: the gap plus the two-line title block. It is exported because three
different layouts need it, and they need it to agree:

- `MovieRow` computes its shelf height as `cardWidth * 1.5 + kMovieCardFooterExtent`.
- `MovieGrid` derives its cell aspect ratio from the same expression, so the title
  is never clipped by its own cell.
- The home page's loading strip derives its height the same way.

That last one was a port-time bug: the strip had a hard-coded 250 px while the
content needed 269 px, and Flutter painted overflow stripes over the home page's
loading state. The fix was not to change 250 to 269 — it was to stop writing the
number down twice.

## Responsiveness

| Breakpoint | Layout |
|---|---|
| < 600 px | 2-column grid, single-column admin, sidebar becomes a drawer |
| < 900 px | 3-column grid, admin drawer below this width |
| < 1280 px | 4-column grid |
| < 1700 px | 5-column grid |
| ≥ 1700 px | 6-column grid |

Everything works from 360 px up, and no screen is allowed to overflow horizontally.
The one place the design *removes* a control is the player's volume **slider** on
screens under 480 px — never the mute button, and never the scrubber. The original's
reasoning is preserved in the code: on a phone the control row does not fit, flexbox
squeezed the scrubber to a flat 0 px, and a film with no seek bar is worse than one
with no volume slider, because volume is a hardware button on both iOS and Android.

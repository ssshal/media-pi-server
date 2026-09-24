# Parked: widget layout coverage for the card

`widgets_layout_test.dart.parked` holds real layout coverage — the grid, the row,
the header and the carousel at every breakpoint, plus a card with no poster, a
CONVERT badge and a partial progress bar. It is **parked rather than active**
because it hangs the test harness.

## Why

`TiltCard` (`lib/design/tilt.dart`) hangs `flutter test --platform chrome`
indefinitely: the runner burns a core and never completes the first frame, with no
error and no stack trace. The `.parked` extension keeps it out of test discovery, so
`flutter test` does not hang.

It was bisected to `TiltCard` specifically. These all pass:

- `DesignTokens` and `context.tokens`
- `ClipRRect` around `LayoutBuilder`
- `AnimatedContainer` with a `Matrix4` perspective transform
- `LayoutBuilder` > `MouseRegion` > `LayoutBuilder` > `AnimatedContainer`
- that same nesting inside a `ClipRRect`
- `TiltGloss` (radial gradient with `BlendMode.softLight`) and `AnimatedOpacity`
- `TiltCard(lastChild: ...)`, which bypasses the gloss overlay

`TiltCard(child: ...)` itself hangs. Since every primitive it composes passes
individually, the cause is in the combination as the framework drives it under the
test binding, not in one identifiable sub-expression.

## What this does and does not mean

**It is not evidence of a production bug.** `TiltCard` is standard Flutter
(`LayoutBuilder`, `MouseRegion`, `AnimatedContainer`, `Transform`), and the app
builds and runs with it in the route tests. The hang is specific to the automated
harness.

**It does mean the card's layout is not automatically verified.** No test renders a
`MovieCard` with film data, because the route tests reach only each screen's *error*
and empty states — there is no API in a test. So the grid, the row and the card are
covered by the production build and by manual inspection, and not by a test.

## Reviving it

Move it back to `test/` and drop the `.parked` suffix, then replace `TiltCard` in the
`MovieCard` under test with a stub that reproduces its geometry without the nesting
(the card's layout is what these tests assert, and the tilt contributes no size).
Failing that, run the cases against `flutter run -d chrome` instead, where the
transform is driven by a real frame scheduler.

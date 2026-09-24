import 'package:flutter/material.dart';

import '../design/aurora.dart';
import '../design/tokens.dart';
import '../widgets/app_header.dart';

/// The public site chrome: the aurora background, the header, and the page body.
///
/// The player route sits outside this shell entirely — see `AppRouter` — because
/// the player takes the whole window with no header, no aurora and no scroll.
/// The original cut it out for exactly that reason rather than nesting it inside
/// the site chrome.
class SiteShell extends StatelessWidget {
  const SiteShell({
    super.key,
    required this.child,
    required this.currentPath,
    required this.onNavigate,
  });

  final Widget child;
  final String currentPath;
  final void Function(String location) onNavigate;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        children: [
          // The living background. Sits behind everything and never intercepts
          // pointer events — the original's `.aurora-orb` was `pointer-events:
          // none` for the same reason.
          const Positioned.fill(child: IgnorePointer(child: Aurora())),

          Column(
            children: [
              AppHeader(currentPath: currentPath, onNavigate: onNavigate),
              Expanded(
                child: ScrollConfiguration(
                  behavior: const AppScrollBehavior(),
                  child: child,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A page transition that cross-fades and lifts, matching the original's
/// framer-motion `Page` wrapper: opacity 0→1 with a 12px rise.
///
/// Cheap, and it makes navigation feel filmic. Disabled under reduced motion and
/// in lite mode.
class FadeUpPage extends StatelessWidget {
  const FadeUpPage({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (reduceMotion || context.tokens.liteMode) return child;

    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 420),
      curve: const Cubic(0.22, 1, 0.36, 1),
      builder: (context, value, inner) => Opacity(
        opacity: value,
        child: Transform.translate(
          offset: Offset(0, 12 * (1 - value)),
          child: inner,
        ),
      ),
      child: child,
    );
  }
}

/// Scroll behaviour that hides scrollbars and overscroll glow.
///
/// The original hid scrollbars on horizontal rows via `.no-scrollbar`; keeping
/// the default browser scrollbar on the vertical axis would break the dark
/// aesthetic, so the whole app opts out and relies on scroll position instead.
class AppScrollBehavior extends ScrollBehavior {
  const AppScrollBehavior();

  @override
  Widget buildScrollbar(BuildContext context, Widget child, ScrollableDetails details) => child;

  @override
  Widget buildOverscrollIndicator(BuildContext context, Widget child, ScrollableDetails details) =>
      child;
}

import 'package:flutter/material.dart';

import '../design/tokens.dart';
import '../design/ui.dart';

/// The 404 page.
///
/// Deliberately a single card rather than a full-page error: a mistyped or stale
/// link is a dead end, and the only thing a viewer wants from a dead end is one
/// obvious way back. The original said the same thing in fewer words — "this reel
/// is missing" — which is the tone the site uses everywhere else, so it is kept.
class NotFoundScreen extends StatelessWidget {
  /// Creates the 404 screen.
  const NotFoundScreen({super.key, required this.onNavigate});

  /// Receives an app location, e.g. `/` or `/browse?genre=action`.
  final void Function(String location) onNavigate;

  @override
  Widget build(BuildContext context) {
    // Scrollable even though the content is one card: the shell gives the screen
    // a fixed box, and a short viewport must not clip the only way back.
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(Gap.lg, 80, Gap.lg, Gap.xxxl),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: EmptyState(
            icon: Icons.movie_outlined,
            title: 'This reel is missing',
            message: 'The page you were looking for is not in the collection.',
            action: AccentButton(
              label: 'Back to the lobby',
              variant: AccentButtonVariant.ghost,
              icon: Icons.home_outlined,
              onPressed: () => onNavigate('/'),
            ),
          ),
        ),
      ),
    );
  }
}

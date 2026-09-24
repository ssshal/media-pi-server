import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';

import 'package:amber_cinema/app.dart';
import 'package:amber_cinema/core/site_provider.dart';
import 'package:amber_cinema/design/tokens.dart';
import 'package:amber_cinema/shell/router.dart';

/// Renders the real app against a stubbed API and asserts the shell comes up.
void main() {
  testWidgets('app boots and renders the public shell', (tester) async {
    // A large surface so the responsive layouts pick a desktop branch.
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);

    final site = SiteProvider();

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<AppRouter>.value(value: AppRouter.instance),
          ChangeNotifierProvider<SiteProvider>.value(value: site),
        ],
        child: const AmberCinemaApp(),
      ),
    );

    // The first frame must not throw. Everything after this is network-bound,
    // and the point of the test is that the shell, router and theme construct
    // correctly with no API reachable — which is the state a fresh clone is in.
    await tester.pump(const Duration(milliseconds: 100));

    expect(tester.takeException(), isNull);
    expect(find.byType(MaterialApp), findsOneWidget);
  });

  test('every accent preset resolves to a distinct accent colour', () {
    final seen = <String, Color>{};

    for (final name in DesignTokens.presetNames) {
      final tokens = DesignTokens.amber().withPreset(name);
      seen[name] = tokens.accent;
    }

    expect(seen.length, DesignTokens.presetNames.length);
    expect(seen.values.toSet().length, seen.length,
        reason: 'each preset must have its own accent, or the setting does nothing');
  });

  test('lite mode is a flag each blur site consults, and leaves accent alone', () {
    final full = DesignTokens.amber();
    final lite = DesignTokens.amber(liteMode: true);

    expect(full.liteMode, isFalse);
    expect(lite.liteMode, isTrue);

    // `blur` deliberately keeps its value in lite mode. Lite mode is a *flag*
    // that Glass and BackdropGlass check before applying a BackdropFilter, not a
    // value that gets zeroed: the same token set may be held by a widget that has
    // already read `blur` and by one that has not, and zeroing it would silently
    // change the meaning of the token rather than the behaviour of a widget.
    expect(lite.blur, full.blur);

    // Nothing about the palette changes, so toggling lite mode cannot alter the
    // accent preset or the contrast of the text.
    expect(lite.accent, full.accent);
    expect(lite.accent2, full.accent2);
    expect(lite.accent3, full.accent3);
    expect(lite.voidBase, full.voidBase);
    expect(lite.ink, full.ink);
  });
}

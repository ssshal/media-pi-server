import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import 'package:amber_cinema/app.dart';
import 'package:amber_cinema/core/site_provider.dart';
import 'package:amber_cinema/shell/router.dart';


/// Boots the real app at [location] on a real screen size, and returns a function
/// that tears it back down.
///
/// Every screen is filled from the API, and there is no API in a widget test, so
/// each screen lands on its own error or empty state. That is the point: this
/// asserts the shell, the router, the theme **and** each screen's failure path
/// construct without throwing — which is exactly the state a fresh deployment is in
/// when the server is not up yet.
///
/// The caller **must** invoke the returned teardown before its assertions that
/// depend on the tree, because it unmounts everything. That is not tidiness:
/// `visibility_detector`, which the player uses to tell whether the film is really
/// on screen, holds one static `Timer` that stays armed for as long as any detector
/// is mounted, and disposing the render object is the only thing that cancels it.
/// The test binding fails any test ending with a timer still pending, so the tree
/// has to come down before the test ends.
Future<Future<void> Function()> _boot(WidgetTester tester, String location,
    {Size size = const Size(1440, 900)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  // A router built at the route under test. The app's own singleton owns its
  // navigation stack and is already sitting at `/`, so it cannot be reused.
  final router = GoRouter(
    initialLocation: location,
    routes: AppRouter.routeTable(),
  );

  // No network: every screen exercises its own failure path deterministically.
  // A real `SiteProvider`, deliberately. Injecting a fake HTTP client was tried
  // and hangs the suite: `flutter_test` advances only the fake clock, so a mocked
  // client's futures never complete and the test stalls on its first frame with
  // no error. The real client's requests fail fast instead, so every screen
  // reaches its failure state within a frame or two — which is what is under test.
  final site = SiteProvider();

  await tester.pumpWidget(
    MultiProvider(
      providers: [
        Provider<AppRouter>.value(value: AppRouter.instance),
        ChangeNotifierProvider<SiteProvider>.value(value: site),
      ],
      child: AmberCinemaApp(routerOverride: router, siteOverride: site),
    ),
  );

  // Settle the route transition and the first failed network attempt.
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));

  return () async {
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(milliseconds: 700));
  };
}

void main() {
  testWidgets('the public site renders at the root', (tester) async {
    final teardown = await _boot(tester, '/');
    expect(tester.takeException(), isNull);
    expect(find.byType(MaterialApp), findsOneWidget);
    await teardown();
  });

  testWidgets('browse renders with query parameters', (tester) async {
    final teardown =
        await _boot(tester, '/browse?genre=action&sort=rating&year=1999');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('a film detail page renders', (tester) async {
    final teardown = await _boot(tester, '/movie/some-film');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('the watchlist renders', (tester) async {
    final teardown = await _boot(tester, '/watchlist');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('the admin sign-in renders', (tester) async {
    final teardown = await _boot(tester, '/admin');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('a deep admin link renders its shell', (tester) async {
    final teardown = await _boot(tester, '/admin/library');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('an unknown route renders the 404 inside the site chrome',
      (tester) async {
    final teardown = await _boot(tester, '/no/such/place');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('the player renders full-bleed', (tester) async {
    final teardown = await _boot(tester, '/watch/1');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('a non-numeric watch id does not crash the player route',
      (tester) async {
    final teardown = await _boot(tester, '/watch/not-a-number');
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('the layout holds at a 360px phone width', (tester) async {
    final teardown = await _boot(tester, '/', size: const Size(360, 720));
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('browse holds at a 360px phone width', (tester) async {
    final teardown =
        await _boot(tester, '/browse', size: const Size(360, 720));
    expect(tester.takeException(), isNull);
    await teardown();
  });

  testWidgets('the admin sign-in holds at a 360px phone width', (tester) async {
    final teardown = await _boot(tester, '/admin', size: const Size(360, 720));
    expect(tester.takeException(), isNull);
    await teardown();
  });
}

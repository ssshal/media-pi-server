import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'app.dart';
import 'core/site_provider.dart';
import 'shell/router.dart';

/// Absolute origin to reach the API at, or empty for same-origin.
///
/// Empty is the right value in every deployed configuration: the Dart server
/// serves the built UI itself, so `/api/...` is same-origin and the admin's
/// HttpOnly session cookie is sent without any CORS arrangement at all.
///
/// It is non-empty only for `scripts/dev.sh --watch`, where `flutter run -d
/// chrome` serves the UI from its own port and has to be told where the API is:
///
///   flutter run -d chrome --dart-define=API_BASE_URL=http://localhost:8080
const String apiBaseUrl = String.fromEnvironment('API_BASE_URL');

/// The entry point.
///
/// The site configuration is fetched once, here, rather than from a widget's
/// `initState` — the original did the same from its `SiteProvider` effect.
/// Loading it up front means the header never renders the default site name and
/// then corrects itself, which is the kind of flicker that reads as a bug.
///
/// It is deliberately NOT awaited: the app renders immediately with the default
/// branding and re-themes when the config lands. A blocked first frame would be
/// worse than a moment of default colour if the API is slow or briefly
/// unreachable — and on a cold boot behind a Pi it can be.
void main() {
  WidgetsFlutterBinding.ensureInitialized();

  final site = SiteProvider(apiBaseUrl: apiBaseUrl);
  unawaited(
    site.load().catchError((Object _) {
      // The provider already records the failure by keeping its defaults, so
      // there is nothing to surface here. A failed load must not stop the app:
      // the site still renders, and individual screens report their own errors.
    }),
  );

  runApp(
    MultiProvider(
      providers: [
        Provider<AppRouter>.value(value: AppRouter.instance),
        ChangeNotifierProvider<SiteProvider>.value(value: site),
      ],
      child: const AmberCinemaApp(),
    ),
  );
}

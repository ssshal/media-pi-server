import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import '../design/tokens.dart';
import '../features/admin/admin_shell.dart';
import '../features/admin/carousel_screen.dart';
import '../features/admin/dashboard_screen.dart';
import '../features/admin/edit_movie_screen.dart';
import '../features/admin/library_screen.dart';
import '../features/admin/login_screen.dart';
import '../features/admin/settings_screen.dart';
import '../features/admin/upload_screen.dart';
import '../features/browse/browse_screen.dart';
import '../features/detail/detail_screen.dart';
import '../features/home/home_screen.dart';
import '../features/not_found_screen.dart';
import '../features/watch/watch_screen.dart';
import '../features/watchlist/watchlist_screen.dart';
import 'site_shell.dart';

/// The route table.
///
/// Replaces react-router-dom. Two structural rules are carried over from the
/// original `App.tsx`, both of which were load-bearing:
///
///   1. **The player is outside the site chrome.** `/watch/:id` renders with no
///      header, no aurora and no scroll, because a film should get the whole
///      window. It is still a *matched route* — the original learned this the
///      hard way: a component rendered outside the route tree has no params, so
///      it received nothing to play and sat on its loading state forever.
///
///   2. **The admin panel is outside the public chrome** too, but for a
///      different reason: it is a working tool, and the aurora and hero styling
///      would be in the way. It has its own shell with a sidebar.
///
/// Screens never import go_router. They receive an `onNavigate` callback, which
/// keeps each screen testable in isolation and keeps routing decisions here.
class AppRouter {
  AppRouter() {
    _router = _build();
  }

  /// The instance the app provides through the widget tree.
  ///
  /// A single instance is required, not merely convenient: go_router keeps the
  /// navigation stack inside the [GoRouter] object, so a second one would be a
  /// second, disconnected history.
  static final AppRouter instance = AppRouter();

  late final GoRouter _router;

  /// The router itself, for `MaterialApp.router`.
  GoRouter get router => _router;

  /// One navigator per surface, so the public site and the admin panel keep
  /// independent stacks. Static because the route table is static: a test builds
  /// its own router from that table, and sharing the keys is what keeps the
  /// navigator identity attached to the routes rather than to one router object.
  static final GlobalKey<NavigatorState> _rootKey = GlobalKey<NavigatorState>();
  static final GlobalKey<NavigatorState> _adminKey =
      GlobalKey<NavigatorState>();

  /// Navigates to an app location, e.g. `/browse?genre=action`.
  ///
  /// `go` rather than `push`: this app has no back-stack semantics of its own,
  /// and the browser's back button already works through the history API.
  void navigate(String location) => instance._router.go(location);

  /// The navigation callback handed to every screen built by the static route
  /// table. It goes through [instance], which is the router the app runs on.
  static void staticNavigate(String location) => instance._router.go(location);

  GoRouter _build() {
    return GoRouter(
      navigatorKey: _rootKey,
      initialLocation: '/',
      // Unknown locations land on the 404 page rather than throwing, which is
      // what someone pasting a stale link should see.
      errorBuilder: (context, state) => _NotFoundRoute(path: state.uri.path),
      routes: routeTable(),
    );
  }

  /// The route table on its own, so a test can build a router at an arbitrary
  /// starting location. A [GoRouter] owns its navigation stack, so a test cannot
  /// reuse the process-wide instance — which is already sitting at `/`.
  static List<RouteBase> routeTable() {
    return [
      // ------------------------------------------------------- the player
      //
      // Full window: black ground, no chrome. Declared before the shells so a
      // film is never wrapped in a header it does not want.
      GoRoute(
        path: '/watch/:id',
        builder: (context, state) {
          final id = int.tryParse(state.pathParameters['id'] ?? '');
          if (id == null) return const _FullBleedNotFound();

          return WatchScreen(movieId: id, onNavigate: staticNavigate);
        },
      ),

      // ------------------------------------------------------ the admin
      //
      // A nested shell so the sidebar persists across admin pages.
      ShellRoute(
        navigatorKey: _adminKey,
        builder: (context, state, child) => AdminShell(
          currentPath: state.uri.path,
          onNavigate: staticNavigate,
          child: child,
        ),
        routes: [
          GoRoute(
            path: '/admin',
            builder: (context, state) =>
                LoginScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/admin/dashboard',
            builder: (context, state) =>
                DashboardScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/admin/library',
            builder: (context, state) =>
                LibraryScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/admin/movie/:id',
            builder: (context, state) => EditMovieScreen(
              movieId: int.tryParse(state.pathParameters['id'] ?? '') ?? 0,
              onNavigate: staticNavigate,
            ),
          ),
          GoRoute(
            path: '/admin/upload',
            builder: (context, state) =>
                UploadScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/admin/carousel',
            builder: (context, state) =>
                CarouselScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/admin/settings',
            builder: (context, state) =>
                SettingsScreen(onNavigate: staticNavigate),
          ),
        ],
      ),

      // ------------------------------------------------- the public site
      ShellRoute(
        builder: (context, state, child) => SiteShell(
          currentPath: state.uri.path,
          onNavigate: staticNavigate,
          child: child,
        ),
        routes: [
          GoRoute(
            path: '/',
            builder: (context, state) => HomeScreen(onNavigate: staticNavigate),
          ),
          GoRoute(
            path: '/browse',
            builder: (context, state) {
              final q = state.uri.queryParameters;
              return BrowseScreen(
                initialQ: q['q'],
                initialGenre: q['genre'],
                initialYear: int.tryParse(q['year'] ?? ''),
                initialSort: q['sort'],
                onNavigate: staticNavigate,
                // Filter changes are pushed back into the URL so a filtered
                // view is shareable and survives a refresh — the original got
                // this free from react-router's search params.
                onQueryChanged: staticNavigate,
              );
            },
          ),
          GoRoute(
            path: '/movie/:slug',
            builder: (context, state) => DetailScreen(
              slug: state.pathParameters['slug'] ?? '',
              onNavigate: staticNavigate,
            ),
          ),
          GoRoute(
            path: '/watchlist',
            builder: (context, state) =>
                WatchlistScreen(onNavigate: staticNavigate),
          ),
        ],
      ),
    ];
  }
}

/// The 404 page, rendered inside the public shell so it keeps the header and the
/// way back that the header provides.
class _NotFoundRoute extends StatelessWidget {
  const _NotFoundRoute({required this.path});

  final String path;

  @override
  Widget build(BuildContext context) {
    final navigate = context.read<AppRouter>().navigate;

    return SiteShell(
      currentPath: path,
      onNavigate: navigate,
      child: NotFoundScreen(onNavigate: navigate),
    );
  }
}

/// A 404 inside the full-bleed player layout.
///
/// Kept separate because the player shell has no header to navigate away with,
/// so this one offers an explicit way back rather than a bare message on black.
class _FullBleedNotFound extends StatelessWidget {
  const _FullBleedNotFound();

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Scaffold(
      backgroundColor: Colors.black,
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'No film here',
              style: TextStyle(
                fontFamily: Typo.display,
                fontSize: 28,
                color: t.ink,
              ),
            ),
            const SizedBox(height: 12),
            TextButton(
              onPressed: () => context.read<AppRouter>().navigate('/'),
              child: Text(
                'Back to the cinema',
                style: TextStyle(color: t.accent),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

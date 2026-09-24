import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import 'core/site_provider.dart';
import 'design/tokens.dart';
import 'shell/router.dart';

/// The Amber Cinema web client.
///
/// Replaces the original React `App.tsx` + `lib/site.tsx` pair. The theme is
/// built from [DesignTokens] rather than from a stylesheet: the original applied
/// the accent preset by setting `data-accent` on the document element and letting
/// a CSS attribute selector swap three custom properties. Flutter has no
/// cascade, so [SiteProvider] exposes the resolved token set and this widget
/// rebuilds the whole [MaterialApp] when it changes — same three colours, same
/// four presets, one place that decides them.
class AmberCinemaApp extends StatelessWidget {
  const AmberCinemaApp({super.key, this.routerOverride, this.siteOverride});

  /// Router to use instead of the one from the provider tree.
  ///
  /// Exists so a test can mount the real app at a chosen location. A `GoRouter`
  /// holds its own navigation stack, so a test needs one built at the route under
  /// test rather than the process-wide singleton, which is already somewhere else.
  final GoRouter? routerOverride;

  /// Site provider to use instead of the one from the provider tree, so a test can
  /// supply one with a stubbed API client.
  final SiteProvider? siteOverride;

  @override
  Widget build(BuildContext context) {
    final site = siteOverride ?? context.watch<SiteProvider>();
    final tokens = DesignTokens.amber(liteMode: site.lite).withPreset(site.accent);

    return MaterialApp.router(
      title: site.config.siteName,
      debugShowCheckedModeBanner: false,
      routerConfig: routerOverride ?? context.read<AppRouter>().router,
      theme: _buildTheme(tokens),
      builder: (context, child) {
        // A dark ground under everything, so the first frame is not white — the
        // original's `color-scheme: dark` plus a `background-color` on `body`.
        return ColoredBox(
          color: tokens.voidBase,
          child: child ?? const SizedBox.shrink(),
        );
      },
    );
  }

  /// Builds a Material theme whose every relevant surface is driven by the design
  /// tokens, so nothing falls back to Material's default purple or grey.
  ThemeData _buildTheme(DesignTokens t) {
    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      scaffoldBackgroundColor: t.voidBase,
      canvasColor: t.voidBase,
      colorScheme: ColorScheme.dark(
        primary: t.accent,
        onPrimary: t.voidBase,
        secondary: t.accent2,
        onSecondary: t.voidBase,
        surface: t.void2,
        onSurface: t.ink,
        error: t.danger,
        onError: t.voidBase,
      ),
      // The design uses a high-contrast serif for titles over a neutral grotesque
      // for UI. Georgia/Iowan and the platform UI face give that pairing without
      // fetching a web font — which matters because this app is served on a LAN
      // that may have no internet at all.
      textTheme: TextTheme(
        displayLarge: TextStyle(fontFamily: Typo.display, color: t.ink, height: 1.05),
        displayMedium: TextStyle(fontFamily: Typo.display, color: t.ink, height: 1.1),
        headlineMedium: TextStyle(fontFamily: Typo.display, color: t.ink),
        headlineSmall: TextStyle(fontFamily: Typo.display, color: t.ink),
        titleLarge: TextStyle(fontFamily: Typo.display, color: t.ink),
        bodyLarge: TextStyle(fontFamily: Typo.sans, color: t.ink),
        bodyMedium: TextStyle(fontFamily: Typo.sans, color: t.inkDim),
        bodySmall: TextStyle(fontFamily: Typo.sans, color: t.inkFaint),
        labelLarge: TextStyle(fontFamily: Typo.sans, color: t.ink),
      ),
      dividerColor: t.stroke,
      // Focus rings are an accessibility requirement here: the player is fully
      // keyboard-operable, so the focus state has to be visible against glass.
      focusColor: t.accent.withValues(alpha: 0.35),
      splashColor: t.accent.withValues(alpha: 0.08),
      highlightColor: t.accent.withValues(alpha: 0.04),
      extensions: [t],
    );
  }
}

/// Builds the token set for a preset name without needing a [BuildContext].
///
/// Used by the admin settings screen to render a colour swatch per preset.
DesignTokens tokensForPreset(String preset, {bool lite = false}) =>
    DesignTokens.amber(liteMode: lite).withPreset(preset);

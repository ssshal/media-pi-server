import 'package:flutter/material.dart';

/// Amber Cinema design tokens.
///
/// A direct port of the CSS custom properties in the original `src/index.css`.
/// The original leaned on Tailwind v4's `@theme` block plus a hand-written token
/// layer; Flutter has no cascade, so the same values live here as an
/// [ThemeExtension] and reach every widget through `Theme.of(context)`.
///
/// The design thesis, from the original's own notes: warm projector light in a
/// dark room. One accent hue does all the shouting, a high-contrast serif
/// carries titles (classic) over a neutral grotesque for UI (clean), and motion
/// imitates light (futuristic).
@immutable
class DesignTokens extends ThemeExtension<DesignTokens> {
  const DesignTokens({
    required this.voidBase,
    required this.void2,
    required this.void3,
    required this.ink,
    required this.inkDim,
    required this.inkFaint,
    required this.accent,
    required this.accent2,
    required this.accent3,
    required this.success,
    required this.danger,
    required this.warn,
    required this.glass,
    required this.glassHi,
    required this.stroke,
    required this.strokeHi,
    required this.blur,
    required this.liteMode,
  });

  /// The amber default, matching `--color-*` in the original stylesheet.
  factory DesignTokens.amber({bool liteMode = false}) => DesignTokens(
        voidBase: const Color(0xFF0A0705),
        void2: const Color(0xFF120C07),
        void3: const Color(0xFF1A1209),
        ink: const Color(0xFFF7F1E6),
        inkDim: const Color(0xFFB3A493),
        inkFaint: const Color(0xFF7A6B5C),
        accent: const Color(0xFFF5A524),
        accent2: const Color(0xFFFF7A45),
        accent3: const Color(0xFFE8C35A),
        success: const Color(0xFF4ADE80),
        danger: const Color(0xFFF87171),
        warn: const Color(0xFFFBBF24),
        glass: const Color(0x0EFFF6E8),
        glassHi: const Color(0x1AFFF6E8),
        stroke: const Color(0x21FFE9C8),
        strokeHi: const Color(0x4DFFE9C8),
        blur: 22,
        liteMode: liteMode,
      );

  // --- grounds -------------------------------------------------------------
  /// The near-black the whole app sits on.
  final Color voidBase;
  final Color void2;
  final Color void3;

  // --- text ----------------------------------------------------------------
  final Color ink;
  final Color inkDim;
  final Color inkFaint;

  // --- accent --------------------------------------------------------------
  /// The one loud hue. Swapped wholesale by the admin's accent presets.
  final Color accent;
  final Color accent2;
  final Color accent3;

  // --- status --------------------------------------------------------------
  final Color success;
  final Color danger;
  final Color warn;

  // --- glass surfaces ------------------------------------------------------
  /// `--glass`: the fill of a glass panel.
  final Color glass;

  /// `--glass-hi`: the stronger fill used by `.glass-strong`.
  final Color glassHi;

  /// `--stroke`: hairline border on every glass surface.
  final Color stroke;

  /// `--stroke-hi`: the brighter hairline used on hover and focus.
  final Color strokeHi;

  /// `--blur`: backdrop blur radius in logical pixels. Zero in lite mode.
  final double blur;

  /// Lite mode disables blur and animation for low-powered devices — the
  /// original's `[data-lite="true"]` attribute, which the user toggles by hand.
  final bool liteMode;

  /// The accent trio for a named preset.
  ///
  /// Presets exist because taste varies and the token layer makes them nearly
  /// free: swapping three colours re-skins every surface, including the player.
  static ({Color a, Color a2, Color a3}) preset(String name) {
    switch (name) {
      case 'cyan':
        return (a: const Color(0xFF22D3EE), a2: const Color(0xFF6366F1), a3: const Color(0xFF67E8F9));
      case 'violet':
        return (a: const Color(0xFF8B5CF6), a2: const Color(0xFFD946EF), a3: const Color(0xFFA78BFA));
      case 'crimson':
        return (a: const Color(0xFFF43F5E), a2: const Color(0xFFFB923C), a3: const Color(0xFFFDA4AF));
      case 'amber':
      default:
        return (a: const Color(0xFFF5A524), a2: const Color(0xFFFF7A45), a3: const Color(0xFFE8C35A));
    }
  }

  /// All preset names, in menu order. Used by the admin settings screen.
  static const List<String> presetNames = ['amber', 'cyan', 'violet', 'crimson'];

  /// This token set with a different accent preset applied.
  DesignTokens withPreset(String name) {
    final p = preset(name);
    return copyWith(accent: p.a, accent2: p.a2, accent3: p.a3);
  }

  /// The radial gradient that lights up primary actions.
  LinearGradient get accentGradient => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [accent, accent2],
      );

  /// The glass panel fill: a 135° gradient from 9% to 2.8% white, as in `.glass`.
  LinearGradient get glassGradient => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [glass.withValues(alpha: 0.09), glass.withValues(alpha: 0.028)],
      );

  /// The stronger glass fill used on the header and modals.
  LinearGradient get glassStrongGradient => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [glassHi.withValues(alpha: 0.14), glassHi.withValues(alpha: 0.05)],
      );

  /// The gradient hairline that catches the light on a panel's top-left edge.
  LinearGradient get edgeLightGradient => LinearGradient(
        begin: const Alignment(-1, -1),
        end: const Alignment(1, 1),
        colors: [
          const Color(0x8CFFD696), // amber highlight, 55% alpha
          const Color(0x0DFFFFFF), // 5% white at 40% of the run
          Colors.transparent,
        ],
        stops: const [0.0, 0.4, 0.7],
      );

  /// Ambient shadow under a glass panel, plus the inset top highlight and
  /// bottom shade that make it read as a physical pane rather than a flat box.
  List<BoxShadow> glassShadows() => [
        const BoxShadow(color: Color(0x73000000), blurRadius: 32, offset: Offset(0, 8)),
        const BoxShadow(color: Color(0x24FFF6E8), blurRadius: 0, offset: Offset(0, 1), spreadRadius: 0),
        const BoxShadow(color: Color(0x33000000), blurRadius: 0, offset: Offset(0, -1)),
      ];

  /// The amber glow applied to primary buttons and active states.
  List<BoxShadow> accentGlow() => [
        BoxShadow(color: accent.withValues(alpha: 0.45), blurRadius: 0, spreadRadius: 1),
        BoxShadow(color: accent.withValues(alpha: 0.30), blurRadius: 32, offset: const Offset(0, 8)),
      ];

  @override
  DesignTokens copyWith({
    Color? voidBase,
    Color? void2,
    Color? void3,
    Color? ink,
    Color? inkDim,
    Color? inkFaint,
    Color? accent,
    Color? accent2,
    Color? accent3,
    Color? success,
    Color? danger,
    Color? warn,
    Color? glass,
    Color? glassHi,
    Color? stroke,
    Color? strokeHi,
    double? blur,
    bool? liteMode,
  }) {
    return DesignTokens(
      voidBase: voidBase ?? this.voidBase,
      void2: void2 ?? this.void2,
      void3: void3 ?? this.void3,
      ink: ink ?? this.ink,
      inkDim: inkDim ?? this.inkDim,
      inkFaint: inkFaint ?? this.inkFaint,
      accent: accent ?? this.accent,
      accent2: accent2 ?? this.accent2,
      accent3: accent3 ?? this.accent3,
      success: success ?? this.success,
      danger: danger ?? this.danger,
      warn: warn ?? this.warn,
      glass: glass ?? this.glass,
      glassHi: glassHi ?? this.glassHi,
      stroke: stroke ?? this.stroke,
      strokeHi: strokeHi ?? this.strokeHi,
      blur: blur ?? this.blur,
      liteMode: liteMode ?? this.liteMode,
    );
  }

  @override
  DesignTokens lerp(ThemeExtension<DesignTokens>? other, double t) {
    if (other is! DesignTokens) return this;
    return DesignTokens(
      voidBase: Color.lerp(voidBase, other.voidBase, t)!,
      void2: Color.lerp(void2, other.void2, t)!,
      void3: Color.lerp(void3, other.void3, t)!,
      ink: Color.lerp(ink, other.ink, t)!,
      inkDim: Color.lerp(inkDim, other.inkDim, t)!,
      inkFaint: Color.lerp(inkFaint, other.inkFaint, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      accent2: Color.lerp(accent2, other.accent2, t)!,
      accent3: Color.lerp(accent3, other.accent3, t)!,
      success: Color.lerp(success, other.success, t)!,
      danger: Color.lerp(danger, other.danger, t)!,
      warn: Color.lerp(warn, other.warn, t)!,
      glass: Color.lerp(glass, other.glass, t)!,
      glassHi: Color.lerp(glassHi, other.glassHi, t)!,
      stroke: Color.lerp(stroke, other.stroke, t)!,
      strokeHi: Color.lerp(strokeHi, other.strokeHi, t)!,
      blur: blur + (other.blur - blur) * t,
      liteMode: t < 0.5 ? liteMode : other.liteMode,
    );
  }
}

/// Convenience accessor so screens can write `context.tokens` instead of
/// `Theme.of(context).extension<DesignTokens>()!`.
extension TokenAccess on BuildContext {
  /// The active design tokens.
  DesignTokens get tokens => Theme.of(this).extension<DesignTokens>()!;

  /// Shorthand for the most-used token.
  Color get accent => tokens.accent;
}

/// Spacing scale. The original used Tailwind's 4px rhythm via utilities; this
/// keeps the same rhythm explicit rather than scattering magic numbers.
abstract final class Gap {
  static const double xs = 4;
  static const double sm = 8;
  static const double md = 12;
  static const double lg = 16;
  static const double xl = 24;
  static const double xxl = 32;
  static const double xxxl = 48;

  static const SizedBox hXs = SizedBox(height: xs);
  static const SizedBox hSm = SizedBox(height: sm);
  static const SizedBox hMd = SizedBox(height: md);
  static const SizedBox hLg = SizedBox(height: lg);
  static const SizedBox hXl = SizedBox(height: xl);
  static const SizedBox hXxl = SizedBox(height: xxl);
  static const SizedBox hXxxl = SizedBox(height: xxxl);

  static const SizedBox wXs = SizedBox(width: xs);
  static const SizedBox wSm = SizedBox(width: sm);
  static const SizedBox wMd = SizedBox(width: md);
  static const SizedBox wLg = SizedBox(width: lg);
  static const SizedBox wXl = SizedBox(width: xl);
  static const SizedBox wXxl = SizedBox(width: xxl);
}

/// Corner radii, matching `--radius-card` and `--radius-panel`.
abstract final class Radii {
  static const double card = 20;
  static const double panel = 28;
  static const double chip = 99;
  static const double control = 12;

  static const BorderRadius cardRadius = BorderRadius.all(Radius.circular(card));
  static const BorderRadius panelRadius = BorderRadius.all(Radius.circular(panel));
  static const BorderRadius chipRadius = BorderRadius.all(Radius.circular(chip));
  static const BorderRadius controlRadius = BorderRadius.all(Radius.circular(control));
}

/// Typography.
///
/// The original loaded Playfair Display, Inter and JetBrains Mono from Google
/// Fonts. This port deliberately does NOT fetch web fonts: the whole point of
/// the design is a high-contrast serif for titles over a clean grotesque for UI,
/// and every platform already ships a good pair (Georgia / Iowan Old Style for
/// the serif, the system UI face for the grotesque). Avoiding the CDN keeps the
/// app fully functional on a LAN with no internet — which is the deployment
/// target — and removes a render-blocking round trip.
abstract final class Typo {
  /// High-contrast serif used for film titles and section headings.
  static const String display = 'Georgia, "Iowan Old Style", "Times New Roman", serif';

  /// Neutral grotesque used for all interface text.
  static const String sans = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  /// Monospace used for the player clock and ids, which read as instrumentation.
  static const String mono = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
}

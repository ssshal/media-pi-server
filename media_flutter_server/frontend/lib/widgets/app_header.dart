import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/site_provider.dart';
import '../design/glass.dart';
import '../design/tokens.dart';

/// The site header: brand, navigation, search and the lite-mode switch.
///
/// It navigates through an [AppHeader.onNavigate] callback rather than a router
/// so the widget has no opinion about how the app routes; the caller decides, and
/// the same header can be dropped into a preview or a test with a stub.
///
/// Two breakpoints matter. Below [_wideBreakpoint] the inline navigation and
/// search fold into a menu panel — the original did the same with Tailwind's
/// `md:` variants, and it is the difference between a usable header and an
/// overflowing one at 360px.
class AppHeader extends StatefulWidget {
  const AppHeader({
    super.key,
    required this.onNavigate,
    required this.currentPath,
    this.showAdmin = true,
  });

  /// Called with a location: `/`, `/browse`, `/browse?q=…`, `/watchlist`, or
  /// `/admin`.
  final ValueChanged<String> onNavigate;

  /// The current location, used to mark the active link. A query string is
  /// tolerated and ignored.
  final String currentPath;

  /// Hides the admin link for viewers who are not administrators.
  final bool showAdmin;

  @override
  State<AppHeader> createState() => _AppHeaderState();
}

class _AppHeaderState extends State<AppHeader> {
  /// Below this the nav and search move into the menu panel. Chosen so a
  /// 360–880px window never has to squeeze a brand, four links, a search field
  /// and two buttons onto one line.
  static const double _wideBreakpoint = 880;

  final TextEditingController _search = TextEditingController();

  bool _menuOpen = false;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  /// The path without its query, so `/browse?q=dune` still marks Browse.
  String get _path => widget.currentPath.split('?').first;

  bool _isActive(String to) {
    if (to == '/') return _path.isEmpty || _path == '/';
    return _path == to || _path.startsWith('$to/');
  }

  void _submitSearch(String raw) {
    final query = raw.trim();
    setState(() => _menuOpen = false);
    widget.onNavigate(
      query.isEmpty ? '/browse' : '/browse?q=${Uri.encodeQueryComponent(query)}',
    );
  }

  void _go(String to) {
    setState(() => _menuOpen = false);
    widget.onNavigate(to);
  }

  @override
  Widget build(BuildContext context) {
    final site = context.watch<SiteProvider>();
    final lite = site.lite;

    final links = <({String to, String label, IconData icon})>[
      (to: '/', label: 'Home', icon: Icons.home_outlined),
      (to: '/browse', label: 'Browse', icon: Icons.grid_view_outlined),
      (to: '/watchlist', label: 'Watchlist', icon: Icons.bookmark_border_rounded),
      if (widget.showAdmin)
        (to: '/admin', label: 'Admin', icon: Icons.shield_outlined),
    ];

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final wide = width >= _wideBreakpoint;
        final outer = width < 640 ? Gap.md : 20.0;

        return Padding(
          // The header floats over the page rather than pushing it down, which
          // is why the top inset is inside this widget and not the caller's
          // layout.
          padding: EdgeInsets.fromLTRB(outer, Gap.md, outer, 0),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 1600),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  BackdropGlass(
                    borderRadius: const BorderRadius.all(Radius.circular(18)),
                    padding: const EdgeInsets.symmetric(
                      horizontal: Gap.md,
                      vertical: Gap.sm,
                    ),
                    child: Row(
                      children: [
                        ConstrainedBox(
                          constraints: BoxConstraints(
                            maxWidth: math.min(240, width * 0.45),
                          ),
                          child: _Brand(
                            name: site.config.siteName,
                            compact: width < 640,
                            onTap: () => _go('/'),
                          ),
                        ),
                        if (wide) ...[
                          Gap.wSm,
                          for (final link in links)
                            _HeaderLink(
                              label: link.label,
                              active: _isActive(link.to),
                              onTap: () => _go(link.to),
                            ),
                        ],
                        if (wide)
                          Expanded(
                            child: Align(
                              alignment: Alignment.centerRight,
                              child: ConstrainedBox(
                                constraints: const BoxConstraints(maxWidth: 384),
                                child: _SearchField(
                                  controller: _search,
                                  onSubmitted: _submitSearch,
                                ),
                              ),
                            ),
                          )
                        else
                          const Spacer(),
                        Gap.wSm,
                        _LiteToggle(
                          value: lite,
                          onChanged: site.setLite,
                        ),
                        if (!wide) ...[
                          Gap.wXs,
                          _RoundIconButton(
                            icon: _menuOpen
                                ? Icons.close_rounded
                                : Icons.menu_rounded,
                            tooltip: _menuOpen ? 'Close menu' : 'Open menu',
                            onTap: () => setState(() => _menuOpen = !_menuOpen),
                          ),
                        ],
                      ],
                    ),
                  ),
                  if (_menuOpen && !wide) ...[
                    Gap.hSm,
                    BackdropGlass(
                      borderRadius: const BorderRadius.all(Radius.circular(18)),
                      padding: const EdgeInsets.all(Gap.md),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          _SearchField(
                            controller: _search,
                            onSubmitted: _submitSearch,
                          ),
                          Gap.hSm,
                          for (final link in links)
                            _MenuLink(
                              label: link.label,
                              icon: link.icon,
                              active: _isActive(link.to),
                              onTap: () => _go(link.to),
                            ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// The brand lockup: the accent tile with the site's initial, then its name.
///
/// The name is set in the display serif and turns to the glow on hover, the same
/// treatment the original gave the site title.
class _Brand extends StatefulWidget {
  const _Brand({required this.name, required this.compact, required this.onTap});

  final String name;
  final bool compact;
  final VoidCallback onTap;

  @override
  State<_Brand> createState() => _BrandState();
}

class _BrandState extends State<_Brand> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final initial = widget.name.trim().isEmpty
        ? 'A'
        : widget.name.trim()[0].toUpperCase();

    return Semantics(
      button: true,
      label: '${widget.name}, home',
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          onTap: widget.onTap,
          behavior: HitTestBehavior.opaque,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              DecoratedBox(
                decoration: BoxDecoration(
                  gradient: t.accentGradient,
                  borderRadius: BorderRadius.circular(10),
                  boxShadow: [
                    BoxShadow(
                      color: t.accent.withValues(alpha: 0.5),
                      blurRadius: 20,
                    ),
                  ],
                ),
                child: SizedBox(
                  width: 32,
                  height: 32,
                  child: Center(
                    child: Text(
                      initial,
                      style: TextStyle(
                        fontFamily: Typo.display,
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: t.voidBase,
                      ),
                    ),
                  ),
                ),
              ),
              Gap.wSm,
              Flexible(
                child: Text(
                  widget.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: Typo.display,
                    fontSize: widget.compact ? 16 : 17,
                    height: 1.2,
                    letterSpacing: -0.2,
                    color: _hovered ? t.accent3 : t.ink,
                    shadows: _hovered
                        ? [
                            Shadow(
                              color: t.accent.withValues(alpha: 0.55),
                              blurRadius: 24,
                            ),
                          ]
                        : null,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// One inline navigation link: a pill that fills with a wash of the accent when
/// it is the current page.
class _HeaderLink extends StatefulWidget {
  const _HeaderLink({
    required this.label,
    required this.active,
    required this.onTap,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  State<_HeaderLink> createState() => _HeaderLinkState();
}

class _HeaderLinkState extends State<_HeaderLink> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final bg = widget.active
        ? t.accent.withValues(alpha: 0.15)
        : (_hovered ? t.ink.withValues(alpha: 0.05) : Colors.transparent);
    final fg = widget.active ? t.accent : (_hovered ? t.ink : t.inkDim);

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: Semantics(
          selected: widget.active,
          button: true,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: bg,
              borderRadius: Radii.chipRadius,
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
              child: Text(
                widget.label,
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 13,
                  height: 1.2,
                  color: fg,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The same link, laid out as a full-width row inside the menu panel.
class _MenuLink extends StatelessWidget {
  const _MenuLink({
    required this.label,
    required this.icon,
    required this.active,
    required this.onTap,
  });

  final String label;
  final IconData icon;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final fg = active ? t.accent : t.inkDim;

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        onTap: onTap,
        behavior: HitTestBehavior.opaque,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: active ? t.accent.withValues(alpha: 0.12) : Colors.transparent,
            borderRadius: Radii.controlRadius,
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: Gap.md,
              vertical: Gap.md,
            ),
            child: Row(
              children: [
                Icon(icon, size: 16, color: fg),
                Gap.wSm,
                Expanded(
                  child: Text(
                    label,
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 14,
                      color: fg,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The header's search field: a pill, because at this size a bordered box with a
/// 12px radius reads as a form control rather than part of the chrome.
class _SearchField extends StatelessWidget {
  const _SearchField({required this.controller, required this.onSubmitted});

  final TextEditingController controller;
  final ValueChanged<String> onSubmitted;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return TextField(
      controller: controller,
      textInputAction: TextInputAction.search,
      onSubmitted: onSubmitted,
      style: TextStyle(
        fontFamily: Typo.sans,
        fontSize: 13,
        color: t.ink,
      ),
      cursorColor: t.accent,
      decoration: InputDecoration(
        isDense: true,
        hintText: 'Search the collection…',
        hintStyle: TextStyle(
          fontFamily: Typo.sans,
          fontSize: 13,
          color: t.inkFaint,
        ),
        prefixIcon: Icon(Icons.search, size: 16, color: t.inkFaint),
        prefixIconConstraints: const BoxConstraints(minWidth: 38, minHeight: 38),
        filled: true,
        fillColor: t.ink.withValues(alpha: 0.04),
        contentPadding: const EdgeInsets.symmetric(vertical: 10),
        border: OutlineInputBorder(
          borderRadius: Radii.chipRadius,
          borderSide: BorderSide(color: t.stroke),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: Radii.chipRadius,
          borderSide: BorderSide(color: t.stroke),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: Radii.chipRadius,
          borderSide: BorderSide(color: t.accent.withValues(alpha: 0.6)),
        ),
      ),
    );
  }
}

/// The lite-mode switch.
///
/// Lite mode is a viewer's own decision — blur and animation are the two things
/// this design spends the most of, and on an old laptop or a low-end phone the
/// viewer knows before the app does. Lit in the accent when on, so its state is
/// readable without hovering for the tooltip.
class _LiteToggle extends StatelessWidget {
  const _LiteToggle({required this.value, required this.onChanged});

  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Tooltip(
      message: value
          ? 'Lite mode is on — animations and blur reduced'
          : 'Enable Lite mode for older devices',
      child: Semantics(
        button: true,
        toggled: value,
        label: 'Toggle Lite mode',
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: GestureDetector(
            onTap: () => onChanged(!value),
            behavior: HitTestBehavior.opaque,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: value ? t.accent.withValues(alpha: 0.15) : Colors.transparent,
                border: Border.all(
                  color: value ? t.accent.withValues(alpha: 0.5) : t.stroke,
                ),
                shape: BoxShape.circle,
              ),
              child: SizedBox(
                width: 36,
                height: 36,
                child: Icon(
                  value ? Icons.flash_off_rounded : Icons.flash_on_rounded,
                  size: 17,
                  color: value ? t.accent : t.inkFaint,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A round glass button: the menu toggle, and anything else the header needs in
/// its right-hand cluster.
class _RoundIconButton extends StatelessWidget {
  const _RoundIconButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Tooltip(
      message: tooltip,
      child: Semantics(
        button: true,
        label: tooltip,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: GestureDetector(
            onTap: onTap,
            behavior: HitTestBehavior.opaque,
            child: DecoratedBox(
              decoration: BoxDecoration(
                border: Border.all(color: t.stroke),
                shape: BoxShape.circle,
              ),
              child: SizedBox(
                width: 36,
                height: 36,
                child: Icon(icon, size: 18, color: t.inkDim),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// One entry in the admin sidebar.
class _AdminNavItem {
  const _AdminNavItem({
    required this.location,
    required this.label,
    required this.icon,
  });

  final String location;
  final String label;
  final IconData icon;
}

/// Where the admin can go.
///
/// The original had a separate Inbox route; here it is the second tab of the
/// upload screen, because dropping files into the server's inbox folder and
/// uploading one through the browser are the same task — only the way the bytes
/// reach the server differs.
const List<_AdminNavItem> _adminNav = [
  _AdminNavItem(
    location: '/admin/dashboard',
    label: 'Dashboard',
    icon: Icons.dashboard_outlined,
  ),
  _AdminNavItem(
    location: '/admin/library',
    label: 'Library',
    icon: Icons.movie_outlined,
  ),
  _AdminNavItem(
    location: '/admin/upload',
    label: 'Add a film',
    icon: Icons.cloud_upload_outlined,
  ),
  _AdminNavItem(
    location: '/admin/carousel',
    label: 'Carousel',
    icon: Icons.view_carousel_outlined,
  ),
  _AdminNavItem(
    location: '/admin/settings',
    label: 'Settings',
    icon: Icons.settings_outlined,
  ),
];

/// The admin chrome: a sidebar, the page body, and the session gate.
///
/// Deliberately different from [SiteShell]: no aurora, no hero, no header. This
/// is a working tool, and the public site's styling would be in the way.
///
/// It also owns the session check. The admin area is cookie-protected on the
/// server, so this does not *enforce* anything — it only decides what to paint.
/// A stale cookie or a server restart means the next API call comes back 401,
/// which is why the check is re-run on every navigation rather than once at
/// startup: an admin who left the tab open overnight should be sent back to the
/// password prompt when they click a link, not shown an empty table.
class AdminShell extends StatefulWidget {
  const AdminShell({
    super.key,
    required this.child,
    required this.currentPath,
    required this.onNavigate,
  });

  /// The page being framed, rendered by the router.
  final Widget child;

  /// The current location, e.g. `/admin/library`.
  final String currentPath;

  /// Navigates to an app location. Screens never import a router themselves.
  final void Function(String location) onNavigate;

  @override
  State<AdminShell> createState() => _AdminShellState();
}

class _AdminShellState extends State<AdminShell> {
  /// `null` until the first session probe answers. The sidebar is not painted
  /// until then, so a signed-out visitor never sees a flash of admin chrome.
  bool? _authenticated;

  /// True while the sign-out request is in flight, so the button shows it.
  bool _signingOut = false;

  /// Whether the wide-screen sidebar is collapsed to icons only.
  bool _collapsed = false;

  /// Set when the operator signs out, and cleared once a session is confirmed
  /// somewhere other than the sign-in route.
  ///
  /// Without it, a sign-out whose request failed would leave the cookie valid —
  /// and the next session probe would helpfully bounce the admin straight back
  /// to the dashboard they just asked to leave.
  bool _justSignedOut = false;

  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  /// The sign-in route. The router renders [LoginScreen] here, inside this
  /// shell, so the shell has to know to step out of its own way.
  bool get _isSignInRoute =>
      widget.currentPath == '/admin' || widget.currentPath == '/admin/';

  @override
  void initState() {
    super.initState();
    _checkSession();
  }

  @override
  void didUpdateWidget(AdminShell old) {
    super.didUpdateWidget(old);
    // Re-check whenever the admin moves: cheap (one HEAD-ish request) and it
    // catches a session that expired between two pages.
    if (old.currentPath != widget.currentPath) {
      _checkSession();
      if (_scaffoldKey.currentState?.isDrawerOpen ?? false) {
        _scaffoldKey.currentState?.closeDrawer();
      }
    }
  }

  /// Asks the server who we are and redirects to sign-in when the cookie is
  /// gone.
  Future<void> _checkSession() async {
    final api = context.read<SiteProvider>().api;

    try {
      await api.adminMe();
      if (!mounted) return;
      setState(() {
        _authenticated = true;
        // A confirmed session on a real admin page means the operator is signed
        // in again, so the sign-out latch can be released.
        if (!_isSignInRoute) _justSignedOut = false;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _authenticated = false);
      // Only redirect when we are somewhere that needs a session: sending the
      // sign-in route to itself would be a no-op at best.
      if (err.isUnauthorized && !_isSignInRoute) {
        widget.onNavigate('/admin');
      }
    } catch (_) {
      // A network blip is not a missing session. Leave the chrome up and let
      // the screens themselves surface their own request failures.
      if (mounted) setState(() => _authenticated = _authenticated ?? true);
    }
  }

  /// Signs out and returns to the password prompt.
  ///
  /// The local state is dropped even when the request fails — the operator
  /// asked to leave, and the alternative is a sign-out button that appears to
  /// do nothing. The failure is reported rather than swallowed.
  Future<void> _signOut() async {
    final api = context.read<SiteProvider>().api;
    final messenger = ScaffoldMessenger.maybeOf(context);

    setState(() => _signingOut = true);
    String? failure;
    try {
      await api.adminLogout();
    } catch (err) {
      failure = err is ApiError ? err.message : 'Could not reach the server to sign out.';
    }

    if (!mounted) return;
    setState(() {
      _signingOut = false;
      _authenticated = false;
      _justSignedOut = true;
    });

    if (failure != null) {
      messenger?.showSnackBar(
        SnackBar(
          content: Text('Sign-out note: $failure'),
          behavior: SnackBarBehavior.floating,
        ),
      );
    }

    widget.onNavigate('/admin');
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    // Already signed in and sitting on the password prompt: send them to the
    // dashboard, exactly as the original's AdminGate did by rendering the
    // dashboard at the `/admin` index route.
    if (_authenticated == true && _isSignInRoute && !_justSignedOut) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _isSignInRoute) widget.onNavigate('/admin/dashboard');
      });
    }

    if (_isSignInRoute || _authenticated == false) {
      return Scaffold(
        backgroundColor: t.voidBase,
        body: SafeArea(child: widget.child),
      );
    }

    if (_authenticated == null) {
      return Scaffold(
        backgroundColor: t.voidBase,
        body: const Center(child: Skeleton(width: 160, height: 160)),
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        // Below ~900px the sidebar becomes a drawer. That is the width where a
        // 228px rail would leave a table too little room to be worth reading.
        final narrow = constraints.maxWidth < 900;

        if (narrow) {
          return Scaffold(
            key: _scaffoldKey,
            backgroundColor: t.voidBase,
            drawer: Drawer(
              backgroundColor: t.void2,
              child: SafeArea(
                child: _Sidebar(
                  currentPath: widget.currentPath,
                  collapsed: false,
                  signingOut: _signingOut,
                  onNavigate: widget.onNavigate,
                  onSignOut: _signOut,
                ),
              ),
            ),
            body: SafeArea(
              child: Column(
                children: [
                  _NarrowBar(
                    onOpenDrawer: () => _scaffoldKey.currentState?.openDrawer(),
                    signingOut: _signingOut,
                    onSignOut: _signOut,
                  ),
                  Expanded(child: _body()),
                ],
              ),
            ),
          );
        }

        return Scaffold(
          key: _scaffoldKey,
          backgroundColor: t.voidBase,
          body: SafeArea(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _Sidebar(
                  currentPath: widget.currentPath,
                  collapsed: _collapsed,
                  signingOut: _signingOut,
                  onNavigate: widget.onNavigate,
                  onSignOut: _signOut,
                  onToggleCollapse: () => setState(() => _collapsed = !_collapsed),
                ),
                Expanded(child: _body()),
              ],
            ),
          ),
        );
      },
    );
  }

  /// The page body, scrolled by the shell so every admin screen can simply
  /// return a column.
  Widget _body() {
    return ScrollConfiguration(
      behavior: const _AdminScrollBehavior(),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(Gap.lg, Gap.lg, Gap.lg, Gap.xxl),
        child: Center(
          child: ConstrainedBox(
            // The original capped the admin at 1600px so the tables do not
            // stretch into unreadable lines on an ultrawide monitor.
            constraints: const BoxConstraints(maxWidth: 1600),
            child: widget.child,
          ),
        ),
      ),
    );
  }
}

/// The persistent rail on wide screens and the drawer's contents on narrow ones.
class _Sidebar extends StatelessWidget {
  const _Sidebar({
    required this.currentPath,
    required this.collapsed,
    required this.signingOut,
    required this.onNavigate,
    required this.onSignOut,
    this.onToggleCollapse,
  });

  final String currentPath;
  final bool collapsed;
  final bool signingOut;
  final void Function(String location) onNavigate;
  final Future<void> Function() onSignOut;

  /// Absent in the drawer, where there is nothing to collapse to.
  final VoidCallback? onToggleCollapse;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final siteName = context.watch<SiteProvider>().config.siteName;

    return Glass(
      margin: const EdgeInsets.fromLTRB(Gap.lg, Gap.lg, 0, Gap.lg),
      padding: const EdgeInsets.all(Gap.md),
      borderRadius: Radii.cardRadius,
      sheen: false,
      width: collapsed ? 76 : 228,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Gap.sm, Gap.sm, Gap.sm, Gap.md),
            child: Row(
              children: [
                Icon(Icons.movie_filter_outlined, size: 18, color: t.accent),
                if (!collapsed) ...[
                  Gap.wSm,
                  Expanded(
                    child: Text(
                      siteName.toUpperCase(),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: Typo.mono,
                        fontSize: 10,
                        letterSpacing: 1.4,
                        color: t.inkFaint,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          for (final item in _adminNav)
            _NavTile(
              item: item,
              active: _isActive(currentPath, item.location),
              collapsed: collapsed,
              onTap: () => onNavigate(item.location),
            ),
          Gap.hSm,
          Divider(height: 1, color: t.stroke),
          Gap.hSm,
          _SignOutTile(
            collapsed: collapsed,
            busy: signingOut,
            onPressed: onSignOut,
          ),
          if (onToggleCollapse != null) ...[
            Gap.hXs,
            _CollapseTile(collapsed: collapsed, onPressed: onToggleCollapse!),
          ],
        ],
      ),
    );
  }

  /// `/admin` is the sign-in route, not the dashboard, so the dashboard entry
  /// must not light up while the password is being typed.
  static bool _isActive(String currentPath, String location) {
    if (location == '/admin/dashboard') return currentPath == '/admin/dashboard';
    return currentPath == location || currentPath.startsWith('$location/');
  }
}

/// One sidebar link.
class _NavTile extends StatelessWidget {
  const _NavTile({
    required this.item,
    required this.active,
    required this.collapsed,
    required this.onTap,
  });

  final _AdminNavItem item;
  final bool active;
  final bool collapsed;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final color = active ? t.accent : t.inkDim;

    return Padding(
      padding: const EdgeInsets.only(bottom: 2),
      child: Material(
        color: active ? t.accent.withValues(alpha: 0.15) : Colors.transparent,
        borderRadius: Radii.cardRadius,
        child: InkWell(
          onTap: onTap,
          borderRadius: Radii.cardRadius,
          splashColor: t.accent.withValues(alpha: 0.10),
          child: Tooltip(
            message: collapsed ? item.label : '',
            child: Padding(
              padding: EdgeInsets.symmetric(
                horizontal: collapsed ? 0 : Gap.md,
                vertical: Gap.md,
              ),
              child: Row(
                mainAxisAlignment: collapsed ? MainAxisAlignment.center : MainAxisAlignment.start,
                children: [
                  Icon(item.icon, size: 17, color: color),
                  if (!collapsed) ...[
                    Gap.wMd,
                    Expanded(
                      child: Text(
                        item.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontFamily: Typo.sans,
                          fontSize: 13,
                          color: active ? t.accent : t.inkDim,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The sign-out control, which reports its own progress.
class _SignOutTile extends StatelessWidget {
  const _SignOutTile({
    required this.collapsed,
    required this.busy,
    required this.onPressed,
  });

  final bool collapsed;
  final bool busy;
  final Future<void> Function() onPressed;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Material(
      color: Colors.transparent,
      borderRadius: Radii.cardRadius,
      child: InkWell(
        onTap: busy ? null : onPressed,
        borderRadius: Radii.cardRadius,
        child: Tooltip(
          message: collapsed ? 'Sign out' : '',
          child: Padding(
            padding: EdgeInsets.symmetric(
              horizontal: collapsed ? 0 : Gap.md,
              vertical: Gap.md,
            ),
            child: Row(
              mainAxisAlignment: collapsed ? MainAxisAlignment.center : MainAxisAlignment.start,
              children: [
                if (busy)
                  SizedBox(
                    width: 15,
                    height: 15,
                    child: CircularProgressIndicator(strokeWidth: 1.6, color: t.accent),
                  )
                else
                  Icon(Icons.logout, size: 16, color: t.inkFaint),
                if (!collapsed) ...[
                  Gap.wMd,
                  Text(
                    busy ? 'Signing out…' : 'Sign out',
                    style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkFaint),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Shrinks the rail to icons on wide screens.
class _CollapseTile extends StatelessWidget {
  const _CollapseTile({required this.collapsed, required this.onPressed});

  final bool collapsed;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Material(
      color: Colors.transparent,
      borderRadius: Radii.cardRadius,
      child: InkWell(
        onTap: onPressed,
        borderRadius: Radii.cardRadius,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: Gap.sm),
          child: Center(
            child: Tooltip(
              message: collapsed ? 'Expand the sidebar' : 'Collapse the sidebar',
              child: Icon(
                collapsed ? Icons.chevron_right : Icons.chevron_left,
                size: 16,
                color: t.inkFaint,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The phone-width top bar, which opens the drawer.
class _NarrowBar extends StatelessWidget {
  const _NarrowBar({
    required this.onOpenDrawer,
    required this.signingOut,
    required this.onSignOut,
  });

  final VoidCallback onOpenDrawer;
  final bool signingOut;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final siteName = context.watch<SiteProvider>().config.siteName;

    return Padding(
      padding: const EdgeInsets.fromLTRB(Gap.md, Gap.md, Gap.md, 0),
      child: Glass(
        padding: const EdgeInsets.symmetric(horizontal: Gap.sm, vertical: Gap.xs),
        borderRadius: Radii.controlRadius,
        sheen: false,
        strong: true,
        child: Row(
          children: [
            IconButton(
              onPressed: onOpenDrawer,
              icon: Icon(Icons.menu, size: 20, color: t.ink),
              tooltip: 'Admin menu',
            ),
            Expanded(
              child: Text(
                siteName,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontFamily: Typo.display, fontSize: 15, color: t.ink),
              ),
            ),
            if (signingOut)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Gap.md),
                child: SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 1.6, color: t.accent),
                ),
              )
            else
              IconButton(
                onPressed: onSignOut,
                icon: Icon(Icons.logout, size: 18, color: t.inkFaint),
                tooltip: 'Sign out',
              ),
          ],
        ),
      ),
    );
  }
}

/// Drag-to-scroll with a mouse and trackpad, as well as touch.
///
/// On a laptop the library table is the main thing an admin scrolls, and a
/// trackpad two-finger gesture is the natural way to do it.
class _AdminScrollBehavior extends MaterialScrollBehavior {
  const _AdminScrollBehavior();

  @override
  Set<PointerDeviceKind> get dragDevices => const {
        PointerDeviceKind.touch,
        PointerDeviceKind.mouse,
        PointerDeviceKind.trackpad,
        PointerDeviceKind.stylus,
      };
}

import 'package:flutter/foundation.dart';

import 'api_client.dart';
import 'device.dart';
import 'models.dart';

/// Site-wide state: branding, the accent preset, and lite mode.
///
/// The direct successor to the original's React `SiteProvider` context. In React
/// the accent was applied by setting `data-accent` on the document element and
/// letting a CSS attribute selector swap three custom properties; Flutter has no
/// cascade, so the resolved [DesignTokens] are exposed here and the app rebuilds
/// its theme when they change. Same three colours, same four presets, one place
/// that decides them.
class SiteProvider extends ChangeNotifier {
  /// [apiBaseUrl] is empty for same-origin, which is every deployed setup. It is
  /// non-empty only when a development UI is served from a different port than
  /// the API — see [apiBaseUrl] in `main.dart`.
  SiteProvider({String apiBaseUrl = '', ApiClient? api})
      : _api = api ?? ApiClient(baseUrl: apiBaseUrl);

  final ApiClient _api;

  /// The HTTP client, shared with every screen through this provider so there is
  /// exactly one connection pool and one place that knows the base URL.
  ApiClient get api => _api;

  SiteConfig _config = SiteConfig.fallback;
  SiteConfig get config => _config;

  String _accent = 'amber';

  /// The active accent preset name: `amber`, `cyan`, `violet` or `crimson`.
  String get accent => _accent;

  bool _lite = false;

  /// Lite mode disables blur and animation for low-powered devices.
  bool get lite => _lite;

  bool _loaded = false;

  /// False until the first `/api/config` response lands, so the shell can hold a
  /// splash instead of flashing the default branding and then correcting it.
  bool get loaded => _loaded;

  /// Film ids the viewer has saved, mirrored locally so a heart icon paints
  /// filled on first paint rather than after a round trip.
  List<int> _watchlist = const [];
  List<int> get watchlistIds => _watchlist;

  /// Loads configuration and restores local preferences.
  ///
  /// A failure here is deliberately non-fatal: the default branding stays and the
  /// app remains usable, which is what the original did — it kept serving the
  /// public site from cache rather than showing an error page for a config blip.
  Future<void> load() async {
    _lite = DeviceStore.isLite();
    _watchlist = DeviceStore.watchlistCache();
    notifyListeners();

    try {
      final fetched = await _api.config();
      _config = fetched;
      _accent = fetched.accent;
      _loaded = true;
      notifyListeners();
    } catch (_) {
      // Keep the defaults if the API is unreachable.
      _loaded = true;
      notifyListeners();
    }
  }

  /// Re-reads configuration. Called by the admin settings screen after a save, so
  /// the site name and accent change without a reload.
  Future<void> reload() => load();

  /// Switches the accent preset and persists nothing — the value is authoritative
  /// on the server, which is what makes it consistent across every viewer.
  void applyAccent(String name) {
    if (_accent == name) return;
    _accent = name;
    notifyListeners();
  }

  /// Turns lite mode on or off and persists the choice for this browser.
  void setLite(bool on) {
    if (_lite == on) return;
    _lite = on;
    DeviceStore.setLite(on);
    notifyListeners();
  }

  /// True when a film is in the local watchlist mirror.
  bool isSaved(int movieId) => _watchlist.contains(movieId);

  /// Adds or removes a film, keeping the local mirror in step with the server.
  ///
  /// The mirror is written first so the icon responds immediately; the request
  /// follows. A failed request leaves the mirror ahead of the server until the
  /// next load, which is the same trade the original made for a snappy toggle.
  Future<void> toggleSaved(int movieId) async {
    final wasSaved = isSaved(movieId);
    final next = wasSaved
        ? (_watchlist.where((id) => id != movieId).toList())
        : ([..._watchlist, movieId]);

    _watchlist = next;
    DeviceStore.setWatchlistCache(next);
    notifyListeners();

    try {
      await _api.toggleWatchlist(movieId, add: !wasSaved);
    } catch (_) {
      // Roll back so the UI does not claim a save that did not happen.
      _watchlist = wasSaved
          ? ([..._watchlist, movieId])
          : (_watchlist.where((id) => id != movieId).toList());
      DeviceStore.setWatchlistCache(_watchlist);
      notifyListeners();
    }
  }
}

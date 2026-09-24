import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:web/web.dart' as web;

import 'models.dart';

/// Identity, without accounts.
///
/// The whole "remember where you were" feature rests on one opaque random id
/// held in localStorage. There is no login, no cookie requirement and nothing
/// server-side that identifies a person — clearing site data is a complete reset.
///
/// The storage keys are byte-identical to the original React client's, so a
/// browser that has already been using the old UI keeps its device key, its
/// watchlist and every resume position across the swap. That was a deliberate
/// constraint: the resume data is not on the server, so losing it would mean
/// losing it for good.
class DeviceStore {
  DeviceStore._();

  static const String deviceKeyStorage = 'ac_device';
  static const String progressStorage = 'ac_progress';
  static const String watchlistStorage = 'ac_watchlist';
  static const String countedStorage = 'ac_counted';
  static const String liteStorage = 'ac_lite';

  /// Device keys must match what the server accepts, or every watchlist call is
  /// a 400: `[A-Za-z0-9_-]{8,64}`.
  static final RegExp _keyPattern = RegExp(r'^[A-Za-z0-9_-]{8,64}$');

  static String? _read(String key) {
    if (!kIsWeb) return null;
    try {
      return web.window.localStorage.getItem(key);
    } catch (_) {
      // Private mode, or storage disabled by policy.
      return null;
    }
  }

  static void _write(String key, String value) {
    if (!kIsWeb) return;
    try {
      web.window.localStorage.setItem(key, value);
    } catch (_) {
      // Quota or policy. Callers that care handle it themselves.
    }
  }

  static void _remove(String key) {
    if (!kIsWeb) return;
    try {
      web.window.localStorage.removeItem(key);
    } catch (_) {
      // Nothing to do.
    }
  }

  /// The stable identity for this browser, minted on first use.
  ///
  /// An existing key that does not match the server's format is replaced rather
  /// than sent and rejected, which is what kept a stale/imported value from
  /// breaking the watchlist permanently.
  static String deviceKey() {
    final existing = _read(deviceKeyStorage);
    if (existing != null && _keyPattern.hasMatch(existing)) return existing;

    // crypto.randomUUID() without the dashes: 32 chars, inside the accepted
    // range, and still 122 bits of randomness.
    final key = _randomUuid().replaceAll('-', '');
    _write(deviceKeyStorage, key);
    return key;
  }

  /// A RFC 4122 version 4 UUID, matching `crypto.randomUUID()`.
  static String _randomUuid() {
    final random = math.Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
        '${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  // ------------------------------------------------------------- progress

  /// Every stored resume position, keyed by film id.
  static Map<String, LocalProgress> allProgress() {
    final raw = _read(progressStorage);
    if (raw == null || raw.isEmpty) return {};

    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return {};

      final out = <String, LocalProgress>{};
      decoded.forEach((key, value) {
        if (value is Map) {
          out[key.toString()] = LocalProgress.fromJson(value.cast<String, dynamic>());
        }
      });
      return out;
    } catch (_) {
      return {};
    }
  }

  /// The position this browser holds for one film, or null.
  static LocalProgress? progressFor(int movieId) => allProgress()['$movieId'];

  /// Writes a resume position.
  ///
  /// Synchronous by design — this is what replaced the original's `sendBeacon`.
  /// A normal async write would be cancelled when the page is torn down;
  /// `localStorage.setItem` completes during teardown anyway.
  static void saveProgress(
    int movieId,
    double positionSec,
    double durationSec, {
    bool completed = false,
  }) {
    final all = allProgress();
    all['$movieId'] = LocalProgress(
      positionSec: positionSec,
      durationSec: durationSec,
      completed: completed,
      updatedAt: DateTime.now().millisecondsSinceEpoch,
    );

    try {
      _write(progressStorage, jsonEncode(all.map((k, v) => MapEntry(k, v.toJson()))));
    } catch (_) {
      // Quota exceeded — drop the oldest entries rather than failing playback.
      // A browser that fills its quota would otherwise stop saving positions
      // entirely, which is the exact data loss this feature exists to prevent.
      final entries = all.entries.toList()
        ..sort((a, b) => b.value.updatedAt.compareTo(a.value.updatedAt));
      final kept = {for (final e in entries.take(60)) e.key: e.value};
      _write(progressStorage, jsonEncode(kept.map((k, v) => MapEntry(k, v.toJson()))));
    }
  }

  /// Forgets a resume position.
  static void clearProgress(int movieId) {
    final all = allProgress()..remove('$movieId');
    _write(progressStorage, jsonEncode(all.map((k, v) => MapEntry(k, v.toJson()))));
  }

  // ------------------------------------------------------------ view count

  /// True the first time this browser reports a given film as played.
  ///
  /// Keeps the dashboard's popularity counter meaningful: without it, every page
  /// reload would count as another view. This is aggregate bookkeeping only — the
  /// server learns that a film was played, never by whom.
  static bool shouldCountView(int movieId) {
    try {
      final raw = _read(countedStorage);
      final decoded = raw == null ? <dynamic>[] : jsonDecode(raw);
      final ids = decoded is List
          ? decoded.whereType<num>().map((n) => n.toInt()).toList()
          : <int>[];

      if (ids.contains(movieId)) return false;
      ids.add(movieId);

      // Bounded so the list cannot grow without limit on a long-lived browser.
      final trimmed = ids.length > 500 ? ids.sublist(ids.length - 500) : ids;
      _write(countedStorage, jsonEncode(trimmed));
      return true;
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------------- watchlist

  /// A local mirror of the watchlist ids, so a heart icon paints filled on first
  /// paint instead of flickering after a round trip.
  static List<int> watchlistCache() {
    try {
      final raw = _read(watchlistStorage);
      if (raw == null) return const [];
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded.whereType<num>().map((n) => n.toInt()).toList();
    } catch (_) {
      return const [];
    }
  }

  static void setWatchlistCache(List<int> ids) => _write(watchlistStorage, jsonEncode(ids));

  // ------------------------------------------------------------- lite mode

  /// Lite mode disables blur and animation, for low-powered devices or personal
  /// preference. The original set a `data-lite` attribute on the root element;
  /// this port keeps the flag in the same storage key and re-themes in Flutter.
  static bool isLite() => _read(liteStorage) == 'true';

  static void setLite(bool on) {
    if (on) {
      _write(liteStorage, 'true');
    } else {
      _remove(liteStorage);
    }
  }
}

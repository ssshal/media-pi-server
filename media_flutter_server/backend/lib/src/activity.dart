import 'dart:async';
import 'dart:convert';

/// One viewer currently watching something.
class Viewer {
  Viewer({
    required this.deviceKey,
    required this.movieId,
    required this.title,
    required this.startedAt,
    required this.lastSeen,
  });

  final String deviceKey;
  final int movieId;
  final String title;

  /// When this viewer *started this film*. A viewer who switches films gets a
  /// new start time, so "watching for 40 minutes" never means "browsing for 40
  /// minutes".
  final int startedAt;

  /// Epoch millis of the last presence ping.
  int lastSeen;

  Map<String, dynamic> toJson() => {
        // Truncated on purpose: the dashboard only needs to tell viewers apart,
        // and a full device key is a capability for the watchlist API.
        'deviceKey':
            deviceKey.length > 8 ? deviceKey.substring(0, 8) : deviceKey,
        'title': title,
        'minutes': ((DateTime.now().millisecondsSinceEpoch - startedAt) / 60000)
            .round(),
      };
}

/// A live SSE subscriber.
class _Subscriber {
  _Subscriber(this.write, this.close, this.onClose);

  /// Writes one already-framed SSE payload to the client.
  final void Function(String payload) write;

  /// Closes the underlying stream when the registry is shut down.
  final void Function() close;

  /// Invoked when the subscriber is dropped because a write failed.
  final void Function() onClose;
}

/// In-memory registry of who is watching what right now, powering the admin
/// dashboard's live-viewer widget over Server-Sent Events.
///
/// Deliberately not persisted: it describes *this moment*, and a restart should
/// legitimately report zero viewers rather than resurrect stale ones.
class ActivityRegistry {
  ActivityRegistry({this.idleTimeout = const Duration(seconds: 30)});

  /// A viewer that has not pinged within this window is dropped. Without it a
  /// closed tab would count as a viewer forever.
  final Duration idleTimeout;

  final Map<String, Viewer> _viewers = {};
  final Set<_Subscriber> _subscribers = {};
  Timer? _timer;

  /// Starts the 5-second sweep-and-broadcast loop.
  void start() {
    _timer ??= Timer.periodic(const Duration(seconds: 5), (_) {
      sweep();
      broadcast();
    });
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    for (final sub in _subscribers.toList()) {
      try {
        sub.close();
      } catch (_) {
        // Already closed by the client.
      }
    }
    _subscribers.clear();
  }

  /// Drops viewers whose last ping is older than [idleTimeout].
  void sweep() {
    final cutoff =
        DateTime.now().millisecondsSinceEpoch - idleTimeout.inMilliseconds;
    _viewers.removeWhere((_, v) => v.lastSeen < cutoff);
  }

  /// Records that [deviceKey] is watching [movieId] right now.
  ///
  /// Called from both the presence endpoint and the Range-streaming route, so a
  /// viewer shows up on the dashboard even if the ping request is lost.
  void touch(String deviceKey, int movieId, String title) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final existing = _viewers[deviceKey];

    _viewers[deviceKey] = Viewer(
      deviceKey: deviceKey,
      movieId: movieId,
      title: title,
      // Keep the original start time when the same film keeps playing; reset it
      // when the viewer moves to another film.
      startedAt: (existing != null && existing.movieId == movieId)
          ? existing.startedAt
          : now,
      lastSeen: now,
    );
  }

  /// Removes a viewer that explicitly said it was leaving.
  void detach(String deviceKey) => _viewers.remove(deviceKey);

  /// The current viewer set, swept first so the count is never stale.
  Map<String, dynamic> snapshot() {
    sweep();
    return {
      'count': _viewers.length,
      'viewers': _viewers.values.map((v) => v.toJson()).toList(),
    };
  }

  /// How many viewers are registered right now.
  int get count {
    sweep();
    return _viewers.length;
  }

  /// Registers an SSE subscriber.
  ///
  /// The caller owns the response body; this only holds a write function so
  /// broadcasts can be pushed to it. [write] must not throw for a merely slow
  /// client — but if it does, the subscriber is dropped rather than poisoning
  /// every later broadcast.
  void subscribe({
    required void Function(String payload) write,
    void Function()? close,
    void Function()? onClose,
  }) {
    _subscribers.add(_Subscriber(write, close ?? () {}, onClose ?? () {}));
  }

  /// Removes a subscriber by identity of its write function.
  ///
  /// Called from the stream's `onCancel`, so a closed tab stops receiving
  /// broadcasts on the next tick rather than after the next failed write.
  void unsubscribe(void Function(String payload) write) {
    _subscribers.removeWhere((s) => identical(s.write, write));
  }

  /// True while at least one admin dashboard is listening.
  bool get hasSubscribers => _subscribers.isNotEmpty;

  /// Writes the current snapshot to every subscriber.
  ///
  /// A write that throws means the socket is gone, so that subscriber is dropped
  /// instead of poisoning every later broadcast.
  void broadcast() {
    if (_subscribers.isEmpty) return;

    final payload = 'data: ${jsonEncode(snapshot())}\n\n';
    final dead = <_Subscriber>[];

    for (final sub in _subscribers) {
      try {
        sub.write(payload);
      } catch (_) {
        dead.add(sub);
      }
    }

    for (final sub in dead) {
      _subscribers.remove(sub);
      sub.onClose();
    }
  }
}

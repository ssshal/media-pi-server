import 'dart:async';
import 'dart:js_interop';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:video_player/video_player.dart';
import 'package:visibility_detector/visibility_detector.dart';
import 'package:web/web.dart' as web;

import '../../core/api_client.dart';
import '../../core/device.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// How far playback has to move before the position is written to localStorage.
const double _saveEverySec = 5;

/// A position shorter than this is not worth offering to resume from — it is
/// almost always the first few seconds of a film the viewer barely started, and
/// the notice would be more interruption than help.
const double _resumeMinSec = 15;

/// Within this much of the end, the film counts as finished.
const double _completeWithinSec = 30;

/// The heartbeat that keeps this viewer on the admin dashboard's live feed.
const Duration _presenceEvery = Duration(seconds: 15);

/// How long the controls stay up after the last pointer movement.
const Duration _controlsLinger = Duration(seconds: 3);

/// Below this width the volume *slider* is dropped.
const double _narrowWidth = 480;

/// Arrow keys, J and L all seek by this much.
const double _seekStep = 10;

/// The film player.
///
/// A hand-written player over `package:video_player`, which on Flutter Web drives
/// a real `<video>` element and therefore issues HTTP Range requests against the
/// streaming route exactly as the browser did in the React version — which is what
/// lets several people watch at once on a Pi with no hardware video encoder.
///
/// What lives here, and why each piece is not "simplified away":
///
///   * **Resume before play, never after.** See [_progressArmed] — this encodes a
///     measured data-loss bug.
///   * **Save on any 5-second movement, in either direction.** The original's
///     throttle assumed playback only moves forward.
///   * **A synchronous localStorage write on a seek, on pause and on the way
///     out.** No beacon, no async flush.
///   * **A full-viewport shell with a hand-built control bar**, because there is
///     no Plyr on this side.
class WatchScreen extends StatefulWidget {
  /// Creates the player for one film.
  const WatchScreen({super.key, required this.movieId, required this.onNavigate});

  /// The film to play. An id rather than a slug: ids never change, so a bookmark
  /// or a resume entry keeps pointing at the right file after a rename.
  final int movieId;

  /// Receives an app location, e.g. `/movie/heat` for the way back.
  final void Function(String location) onNavigate;

  @override
  State<WatchScreen> createState() => _WatchScreenState();
}

class _WatchScreenState extends State<WatchScreen> with WidgetsBindingObserver {
  final GlobalKey _visibilityKey = GlobalKey();

  VideoPlayerController? _controller;

  /// The HTTP client, held as a field rather than reached for through `context`.
  ///
  /// Teardown has to save the position and release presence, and `dispose` runs
  /// once the element is defunct — an ancestor lookup from there fails in debug
  /// mode. Caching the client is what lets the last write happen at all.
  ApiClient? _api;

  Movie? _movie;

  /// A failure that happened before playback: the film is gone, or the library
  /// could not be reached.
  String? _loadError;

  /// A failure that happened during playback: this browser cannot decode the file.
  String? _playbackError;

  /// The position the "Resumed from …" notice reports, or null when there is
  /// nothing to report.
  ///
  /// The position itself is a local in [_load] rather than a field: it is decided,
  /// applied and finished with in one place, and keeping it out of the state is
  /// part of why nothing can write it back by accident.
  double? _resumedFrom;

  /// The last position handed to localStorage.
  double _lastSaved = 0;

  /// Whether this session has finished READING the stored position.
  ///
  /// This is the whole fix, in one flag. A fresh player used to be able to write a
  /// position before it had read the existing one: it autoplayed from 0:00 while a
  /// "Resume?" pill sat on top, and because it saves every five seconds it wrote
  /// ~0:05 over the stored 42:17 within five seconds of the page opening. A seeded
  /// 2700s position was measured becoming 5.14s. Nothing may be written until the
  /// stored position has been applied and this is true. Ordering — not timing — is
  /// what makes it safe.
  bool _progressArmed = false;

  bool _ready = false;
  bool _completionWritten = false;
  bool _viewCounted = false;

  /// The player's own view of the tab: hidden means the viewer is not present.
  bool _visible = true;

  /// True while a `leave` ping has been sent and not yet cancelled by a return.
  bool _presenceLeft = false;

  bool _controlsVisible = true;
  bool _fullscreen = false;
  bool _wasPlaying = false;

  double _volume = 1;
  double _volumeBeforeMute = 1;

  Timer? _saveTimer;
  Timer? _presenceTimer;
  Timer? _hideTimer;
  Timer? _noticeTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _listenForFullscreenChanges();
    unawaited(_load());
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    _presenceTimer?.cancel();
    _hideTimer?.cancel();
    _noticeTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);

    // Save and say goodbye while the controller still exists: after the dispose
    // below there is no position left to read. The write is synchronous
    // localStorage, so it completes even as the tab is being torn down.
    _flushProgress();
    _leavePresence();

    _controller?.removeListener(_onControllerTick);
    _controller?.dispose();
    _controller = null;

    if (kIsWeb) {
      try {
        web.document.onfullscreenchange = null;
      } catch (_) {
        // Nothing to do: the listener goes with the page anyway.
      }
    }

    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // The second half of the hidden-tab signal. `visibility_detector` watches the
    // widget's own visibility, which is the right signal for the player being
    // scrolled away; the lifecycle signal is the right one for the browser tab
    // itself, and on web the two do not always agree.
    if (state == AppLifecycleState.hidden || state == AppLifecycleState.paused) {
      _onHidden();
    } else if (state == AppLifecycleState.resumed) {
      _onVisible();
    }
  }

  // ---------------------------------------------------------------- loading

  Future<void> _load() async {
    setState(() {
      _loadError = null;
      _playbackError = null;
      _ready = false;
      // Nothing may be written until this session has read the stored position
      // again, including after a retry.
      _progressArmed = false;
    });

    final api = context.read<SiteProvider>().api;
    _api = api;

    Movie movie;
    try {
      // The route carries an id, and the public library is addressed by slug, so
      // the film is resolved through the id lookup the resume shelf already uses.
      final found = await api.lookupMovies(<int>[widget.movieId]);
      if (!mounted) return;
      if (found.isEmpty) {
        setState(() => _loadError = 'This film is no longer in the library.');
        return;
      }
      movie = found.first;
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _loadError = err.message);
      return;
    } catch (_) {
      if (!mounted) return;
      setState(() => _loadError = 'The film could not be loaded.');
      return;
    }

    // Read the stored position BEFORE the player exists.
    //
    // Deciding where to start has to happen before there is anything that could
    // write a position, which is what makes the ordering safe by construction
    // rather than by hoping two asynchronous paths do not interleave.
    final saved = DeviceStore.progressFor(movie.id);
    var resumeAt = 0.0;
    if (saved != null && saved.positionSec > _resumeMinSec && saved.durationSec > 0) {
      final nearEnd = saved.fraction >= 0.95;
      if (!saved.completed && !nearEnd) resumeAt = saved.positionSec;
    }

    final controller = VideoPlayerController.networkUrl(
      Uri.parse(streamUrl(movie.id)),
    );
    controller.addListener(_onControllerTick);

    setState(() {
      _movie = movie;
      _resumedFrom = resumeAt > 0 ? resumeAt : null;
      _controller?.removeListener(_onControllerTick);
      _controller = controller;
      _completionWritten = false;
    });

    if (resumeAt > 0) {
      // Informational only — it gets out of the way on its own.
      _noticeTimer?.cancel();
      _noticeTimer = Timer(const Duration(seconds: 8), () {
        if (mounted) setState(() => _resumedFrom = null);
      });
    }

    try {
      await controller.initialize();
    } catch (err) {
      if (!mounted) return;
      setState(() => _playbackError = _decodeMessage(movie, err));
      return;
    }
    if (!mounted) return;

    final duration = _durationSeconds(controller);

    // Apply the position FIRST — this is the equivalent of `loadedmetadata`, and
    // it happens before any `play()` this screen can issue.
    if (resumeAt > 0 && duration > 0 && resumeAt < duration - 5) {
      await controller.seekTo(_asDuration(resumeAt));
    }
    if (!mounted) return;

    // Having read the stored position, the session may now write one. `_lastSaved`
    // starts at the resumed position rather than at zero, so the first throttled
    // save is measured from where the viewer actually is.
    _lastSaved = _currentSeconds(controller);
    _progressArmed = true;

    setState(() {
      _ready = true;
      _volume = 1;
    });

    // Aggregate popularity, counted once per browser per film — a reload must not
    // inflate it. (DeviceStore.shouldCountView decides by writing the id down.)
    if (!_viewCounted && DeviceStore.shouldCountView(movie.id)) {
      _viewCounted = true;
      unawaited(api.markViewed(movie.id).catchError((Object _) {}));
    }

    _startHeartbeat(movie.id);
    _scheduleHide();
  }

  /// Starts the presence heartbeat and the save clock.
  void _startHeartbeat(int movieId) {
    final api = _api;
    if (api == null) return;

    // Touch presence immediately, so the dashboard shows the viewer without
    // waiting a full interval.
    unawaited(api.presence(movieId).catchError((Object _) => 0));
    _presenceLeft = false;

    _presenceTimer?.cancel();
    _presenceTimer = Timer.periodic(_presenceEvery, (_) {
      // Not tied to the play state on purpose: a paused viewer is still in the
      // room, and the original touched presence on mount rather than on play.
      if (!_visible) return;
      unawaited(api.presence(movieId).catchError((Object _) => 0));
    });

    // The save check runs on its own clock rather than off the position stream.
    // The plugin emits position updates that drive the UI, but a single missed
    // update must not be able to skip the write that protects the viewer's place.
    _saveTimer?.cancel();
    _saveTimer = Timer.periodic(const Duration(seconds: 1), (_) => _tickSave());
  }

  // ------------------------------------------------------------- progress

  double _durationSeconds(VideoPlayerController controller) =>
      controller.value.duration.inMilliseconds / 1000.0;

  double _currentSeconds(VideoPlayerController controller) =>
      controller.value.position.inMilliseconds / 1000.0;

  static Duration _asDuration(double seconds) =>
      Duration(milliseconds: (seconds * 1000).round());

  /// The once-a-second save check.
  void _tickSave() {
    if (!mounted) return;
    if (!_progressArmed) return; // nothing may be written before the read

    final controller = _controller;
    final movie = _movie;
    if (controller == null || movie == null) return;

    final duration = _durationSeconds(controller);
    if (duration <= 0) return;

    final position = _currentSeconds(controller);

    // Near the end, mark the film finished instead of leaving a resume point
    // nobody wants. Consumers filter on `completed`, so it stops being offered as
    // something to continue — and the record is kept rather than deleted, because
    // `completed` is the only place that fact can live.
    if (duration - position <= _completeWithinSec) {
      if (!_completionWritten) {
        _completionWritten = true;
        DeviceStore.saveProgress(movie.id, duration, duration, completed: true);
      }
      return;
    }

    // `abs()` is the fix, not a nicety. The check used to be one-directional
    // (currentTime - lastSaved >= 5), which assumed playback only ever moves
    // forward. It does not: after restoring a saved position, a backwards seek
    // left the delta negative, so nothing was written until playback had passed
    // the old mark again — quietly losing up to a whole film's worth of progress.
    if ((position - _lastSaved).abs() >= _saveEverySec) {
      _lastSaved = position;
      DeviceStore.saveProgress(movie.id, position, duration);
    }
  }

  /// Writes the current position now.
  ///
  /// Synchronous by design: [DeviceStore.saveProgress] is `localStorage.setItem`,
  /// which still lands while the tab is closing — the reason an async beacon used
  /// to be needed here, and the reason one is not used now.
  void _flushProgress() {
    if (!_progressArmed) return;

    final controller = _controller;
    final movie = _movie;
    if (controller == null || movie == null) return;

    final duration = _durationSeconds(controller);
    if (duration <= 0) return;

    final position = _currentSeconds(controller);
    if (duration - position <= _completeWithinSec) {
      _completionWritten = true;
      DeviceStore.saveProgress(movie.id, duration, duration, completed: true);
      return;
    }

    _lastSaved = position;
    DeviceStore.saveProgress(movie.id, position, duration);
  }

  // -------------------------------------------------------------- presence

  void _leavePresence() {
    final movie = _movie;
    final api = _api;
    if (movie == null || api == null || _presenceLeft) return;
    _presenceLeft = true;

    // Fire and forget: the ping is the last thing this screen does, and nothing
    // waits on the answer.
    unawaited(api.presence(movie.id, leave: true).catchError((Object _) => 0));
  }

  void _onHidden() {
    if (!_visible) return;
    _visible = false;
    _flushProgress();
    _leavePresence();
  }

  void _onVisible() {
    if (_visible) return;
    _visible = true;
    _presenceLeft = false;

    final movie = _movie;
    final api = _api;
    if (movie == null || api == null) return;
    unawaited(api.presence(movie.id).catchError((Object _) => 0));
  }

  // -------------------------------------------------------------- playback

  void _onControllerTick() {
    if (!mounted) return;
    final controller = _controller;
    if (controller == null) return;

    final value = controller.value;

    // The plugin reports a decode failure through the value rather than by
    // throwing, so it is picked up here as well as around `initialize()`.
    if (value.hasError && _playbackError == null) {
      setState(() => _playbackError = _decodeMessage(_movie, null));
      return;
    }

    if (value.isPlaying != _wasPlaying) {
      _wasPlaying = value.isPlaying;
      if (value.isPlaying) {
        _scheduleHide();
      } else {
        // Always visible while paused.
        _hideTimer?.cancel();
        setState(() => _controlsVisible = true);
      }
    }

    // Drives the clock, the scrubber and the buffered-range indicator.
    setState(() {});
  }

  /// Plays or pauses.
  ///
  /// Returns early unless [_progressArmed] — this can only be reached once the
  /// stored position has been read and applied, which is what keeps a fresh
  /// session from writing 0:05 over someone's 42:17.
  Future<void> _togglePlay() async {
    final controller = _controller;
    if (controller == null || !_ready || !_progressArmed) return;

    if (controller.value.isPlaying) {
      await controller.pause();
      _flushProgress();
      if (mounted) setState(() => _controlsVisible = true);
    } else {
      await controller.play();
      _bumpControls();
    }
  }

  /// Seeks, and saves immediately.
  ///
  /// A seek is the one moment where the position can jump by an hour, so waiting
  /// for the throttle would leave the stored position miles behind if the tab went
  /// away in between.
  Future<void> _seekTo(double seconds) async {
    final controller = _controller;
    final movie = _movie;
    if (controller == null || movie == null) return;

    final duration = _durationSeconds(controller);
    final target = duration <= 0
        ? math.max(seconds, 0).toDouble()
        : seconds.clamp(0.0, duration).toDouble();

    await controller.seekTo(_asDuration(target));
    if (!_progressArmed) return;

    _lastSaved = target;
    DeviceStore.saveProgress(movie.id, target, duration);
  }

  Future<void> _seekBy(double delta) async {
    final controller = _controller;
    if (controller == null) return;
    await _seekTo(_currentSeconds(controller) + delta);
  }

  void _setVolume(double value) {
    final controller = _controller;
    if (controller == null) return;

    setState(() {
      _volume = value;
      if (value > 0) _volumeBeforeMute = value;
    });
    unawaited(controller.setVolume(value));
  }

  void _toggleMute() {
    final controller = _controller;
    if (controller == null) return;

    final next = _volume > 0 ? 0.0 : (_volumeBeforeMute > 0 ? _volumeBeforeMute : 1.0);
    setState(() => _volume = next);
    unawaited(controller.setVolume(next));
  }

  // ----------------------------------------------------------- fullscreen

  void _listenForFullscreenChanges() {
    if (!kIsWeb) return;
    try {
      // Fullscreening the document rather than the video element keeps the
      // control bar on screen — the same reasoning as the original's
      // `fullscreen: { container: ".player-shell" }`: the chrome outside the
      // player has to come along, or the title and the way out disappear.
      web.document.onfullscreenchange = ((web.Event _) {
        if (!mounted) return;
        setState(() => _fullscreen = web.document.fullscreenElement != null);
      }).toJS;
    } catch (_) {
      // Not fatal: the toggle below simply has nothing to report.
    }
  }

  Future<void> _toggleFullscreen() async {
    if (!kIsWeb) return;
    try {
      if (web.document.fullscreenElement != null) {
        await web.document.exitFullscreen().toDart;
      } else {
        final element = web.document.documentElement;
        if (element != null) await element.requestFullscreen().toDart;
      }
    } catch (_) {
      // iOS Safari refuses element fullscreen, and a browser with the API
      // disabled throws a TypeError. The shell is already the size of the
      // viewport, so there is nothing to recover from and nothing to report.
    }
  }

  // ------------------------------------------------------------- controls

  /// Shows the control bar and restarts the countdown.
  void _bumpControls() {
    if (!mounted) return;
    if (!_controlsVisible) setState(() => _controlsVisible = true);
    _scheduleHide();
  }

  /// Hides the bar after a few still seconds, but only while playing.
  void _scheduleHide() {
    _hideTimer?.cancel();
    if (!(_controller?.value.isPlaying ?? false)) return;

    _hideTimer = Timer(_controlsLinger, () {
      if (!mounted) return;
      if (!(_controller?.value.isPlaying ?? false)) return;
      setState(() => _controlsVisible = false);
    });
  }

  /// Whether a text field currently owns the keyboard.
  ///
  /// Every shortcut below is suppressed while this is true. That is not merely
  /// polite: Space and the arrow keys are how someone types in the admin panel's
  /// search box, and a global handler that steals them makes the field unusable.
  bool _textFieldHasFocus() {
    final context = FocusManager.instance.primaryFocus?.context;
    if (context == null) return false;
    if (context.widget is EditableText) return true;
    return context.findAncestorWidgetOfExactType<EditableText>() != null;
  }

  void _runPlayerAction(_PlayerAction action) {
    switch (action) {
      case _PlayerAction.togglePlay:
        unawaited(_togglePlay());
      case _PlayerAction.seekBackward:
        unawaited(_seekBy(-_seekStep));
      case _PlayerAction.seekForward:
        unawaited(_seekBy(_seekStep));
      case _PlayerAction.fullscreen:
        unawaited(_toggleFullscreen());
      case _PlayerAction.mute:
        _toggleMute();
      case _PlayerAction.back:
        _goBack();
    }
  }

  void _goBack() {
    final movie = _movie;
    // Escape only leaves when the browser is not in fullscreen — while it is, the
    // key is the browser's own way out of it.
    if (_fullscreen) return;
    widget.onNavigate(movie == null ? '/' : '/movie/${movie.slug}');
  }

  /// Retries a failed load from scratch.
  Future<void> _retry() async {
    final existing = _controller;
    if (existing != null) {
      existing.removeListener(_onControllerTick);
      await existing.dispose();
    }
    _controller = null;
    setState(() {
      _playbackError = null;
      _loadError = null;
      _ready = false;
    });
    await _load();
  }

  /// The plain-language explanation shown when a file will not play.
  ///
  /// A black rectangle with no explanation was the original bug this replaced.
  /// Phones reject containers desktop Chrome accepts, and this library is full of
  /// them, so naming the codecs is what lets an operator queue the right
  /// conversion rather than guessing.
  String _decodeMessage(Movie? movie, Object? error) {
    final detail = error is PlatformException && (error.message?.isNotEmpty ?? false)
        ? ' (${error.message})'
        : '';
    if (movie == null) {
      return 'This film could not be played. The file may be missing or unreadable.$detail';
    }
    return 'This browser cannot decode this file — ${_codecLabel(movie.videoCodec)} video, '
        '${_codecLabel(movie.audioCodec)} audio, ${movie.width}×${movie.height}. '
        'It may need converting first.$detail';
  }

  String _codecLabel(String codec) => codec.isEmpty ? 'unknown' : codec.toUpperCase();

  // ----------------------------------------------------------------- build

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);

    if (_loadError != null) {
      return _Shell(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(Gap.xl),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: ErrorState(message: _loadError!, onRetry: () => unawaited(_retry())),
            ),
          ),
        ),
      );
    }

    return _Shell(
      child: VisibilityDetector(
        key: _visibilityKey,
        onVisibilityChanged: (info) {
          // A widget that is scrolled out of view, or a tab that is hidden, means
          // the viewer is not there — so the position is written and presence is
          // released, rather than leaving them on the dashboard as a live viewer
          // for as long as the tab stays in the background.
          if (info.visibleFraction > 0) {
            _onVisible();
          } else {
            _onHidden();
          }
        },
        child: Focus(
          autofocus: true,
          child: Shortcuts(
            shortcuts: const <ShortcutActivator, Intent>{
              SingleActivator(LogicalKeyboardKey.space): _PlayerIntent(_PlayerAction.togglePlay),
              SingleActivator(LogicalKeyboardKey.keyK): _PlayerIntent(_PlayerAction.togglePlay),
              SingleActivator(LogicalKeyboardKey.arrowLeft): _PlayerIntent(_PlayerAction.seekBackward),
              SingleActivator(LogicalKeyboardKey.arrowRight): _PlayerIntent(_PlayerAction.seekForward),
              SingleActivator(LogicalKeyboardKey.keyJ): _PlayerIntent(_PlayerAction.seekBackward),
              SingleActivator(LogicalKeyboardKey.keyL): _PlayerIntent(_PlayerAction.seekForward),
              SingleActivator(LogicalKeyboardKey.keyF): _PlayerIntent(_PlayerAction.fullscreen),
              SingleActivator(LogicalKeyboardKey.keyM): _PlayerIntent(_PlayerAction.mute),
              SingleActivator(LogicalKeyboardKey.escape): _PlayerIntent(_PlayerAction.back),
            },
            child: Actions(
              actions: <Type, Action<Intent>>{
                _PlayerIntent: CallbackAction<_PlayerIntent>(
                  onInvoke: (intent) {
                    if (_textFieldHasFocus()) return null;
                    _runPlayerAction(intent.action);
                    return null;
                  },
                ),
              },
              child: Listener(
                // Pointer movement anywhere in the shell brings the bar back. A
                // tap does too, which matters on a phone where there is no hover.
                onPointerMove: (_) => _bumpControls(),
                onPointerHover: (_) => _bumpControls(),
                onPointerDown: (_) => _bumpControls(),
                child: MouseRegion(
                  cursor: _controlsVisible ? MouseCursor.defer : SystemMouseCursors.none,
                  onHover: (_) => _bumpControls(),
                  child: SizedBox(
                    width: size.width,
                    height: size.height,
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        const ColoredBox(color: Colors.black),
                        _poster(),
                        _stage(),
                        // Below the bars on purpose: a film that is slow to find
                        // its first frame must not lock the viewer out of the way
                        // back or of the controls.
                        if (!_ready && _playbackError == null) _loadingOverlay(),
                        _topBar(),
                        _centrePlay(),
                        _bottomBar(),
                        _resumeNotice(),
                        if (_playbackError != null) _errorCard(),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The artwork shown until the first frame is decoded.
  ///
  /// The original set `video.poster`; [VideoPlayerController] has no poster slot,
  /// and a black rectangle while a 40GB file finds its first keyframe is the
  /// difference between "loading" and "broken".
  Widget _poster() {
    final movie = _movie;
    if (movie == null || _ready) return const SizedBox.shrink();

    final image = artworkUrl(movie, ArtworkKind.backdrop) ?? artworkUrl(movie, ArtworkKind.poster);
    if (image == null) return const SizedBox.shrink();

    return Opacity(
      opacity: 0.45,
      child: Image.network(
        image,
        fit: BoxFit.cover,
        errorBuilder: (context, _, _) => const SizedBox.shrink(),
        loadingBuilder: (context, child, progress) => progress == null ? child : const SizedBox.shrink(),
      ),
    );
  }

  /// The picture.
  ///
  /// `BoxFit.contain` by construction: an [AspectRatio] inside a full-size box
  /// letterboxes whatever the film's shape is, so a 2.39:1 scope print and a 4:3
  /// one both sit undistorted on black. A tap toggles playback, which is what
  /// `clickToPlay` gave the original for free.
  Widget _stage() {
    final controller = _controller;

    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => unawaited(_togglePlay()),
      child: Center(
        child: controller == null || !_ready
            ? const SizedBox.shrink()
            : AspectRatio(
                aspectRatio: controller.value.aspectRatio > 0 ? controller.value.aspectRatio : 16 / 9,
                child: VideoPlayer(controller),
              ),
      ),
    );
  }

  /// Title and the way out, faded rather than removed.
  ///
  /// Kept in the tree permanently and faded with opacity: a node that is mounted
  /// and unmounted under the pointer loses its hover state every time the bar
  /// animates, which makes the bar lurch as the pointer crosses it.
  Widget _topBar() {
    final movie = _movie;
    final t = context.tokens;
    final narrow = MediaQuery.sizeOf(context).width < _narrowWidth;

    return AnimatedOpacity(
      opacity: _controlsVisible ? 1 : 0,
      duration: _fadeDuration(context),
      child: IgnorePointer(
        ignoring: !_controlsVisible,
        child: Align(
          alignment: Alignment.topCenter,
          child: Container(
            padding: EdgeInsets.fromLTRB(narrow ? Gap.md : Gap.xl, Gap.md, narrow ? Gap.md : Gap.xl, Gap.xxl),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Colors.black.withValues(alpha: 0.85),
                  Colors.black.withValues(alpha: 0.35),
                  Colors.transparent,
                ],
              ),
            ),
            child: Row(
              children: [
                _ChromeButton(
                  icon: Icons.arrow_back,
                  label: 'Back to details',
                  onPressed: _goBack,
                ),
                Gap.wMd,
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        movie?.title ?? 'Loading…',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontFamily: Typo.display, fontSize: 17, color: t.ink),
                      ),
                      if (movie != null)
                        Text(
                          '${movie.displayYear} · ${_codecLabel(movie.videoCodec)} '
                          '${movie.width}×${movie.height}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// The large play button shown over a paused film.
  Widget _centrePlay() {
    final controller = _controller;
    if (!_ready || controller == null || _playbackError != null) return const SizedBox.shrink();
    if (controller.value.isPlaying) return const SizedBox.shrink();

    return IgnorePointer(
      child: Center(
        child: AnimatedOpacity(
          opacity: _controlsVisible ? 1 : 0.5,
          duration: _fadeDuration(context),
          child: Container(
            width: 76,
            height: 76,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Colors.black.withValues(alpha: 0.45),
              border: Border.all(color: context.tokens.stroke),
            ),
            child: Icon(Icons.play_arrow_rounded, size: 40, color: context.tokens.accent),
          ),
        ),
      ),
    );
  }

  /// The control bar: scrubber, transport, clock, volume, fullscreen.
  Widget _bottomBar() {
    final t = context.tokens;
    final controller = _controller;
    final narrow = MediaQuery.sizeOf(context).width < _narrowWidth;

    final position = controller == null ? 0.0 : _currentSeconds(controller);
    final duration = controller == null ? 0.0 : _durationSeconds(controller);
    final buffered = controller?.value.buffered ?? const <DurationRange>[];

    return AnimatedOpacity(
      opacity: _controlsVisible ? 1 : 0,
      duration: _fadeDuration(context),
      child: IgnorePointer(
        ignoring: !_controlsVisible,
        child: Align(
          alignment: Alignment.bottomCenter,
          child: Container(
            padding: EdgeInsets.fromLTRB(Gap.lg, Gap.xxl, Gap.lg, Gap.md),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.bottomCenter,
                end: Alignment.topCenter,
                colors: [
                  Colors.black.withValues(alpha: 0.88),
                  Colors.black.withValues(alpha: 0.4),
                  Colors.transparent,
                ],
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _Scrubber(
                  position: position,
                  duration: duration,
                  buffered: buffered,
                  onSeek: (seconds) => unawaited(_seekTo(seconds)),
                ),
                Gap.hSm,
                Row(
                  children: [
                    _ChromeButton(
                      icon: (controller?.value.isPlaying ?? false)
                          ? Icons.pause_rounded
                          : Icons.play_arrow_rounded,
                      label: (controller?.value.isPlaying ?? false) ? 'Pause' : 'Play',
                      onPressed: () => unawaited(_togglePlay()),
                    ),
                    Gap.wSm,
                    Text(
                      formatClock(position),
                      style: TextStyle(fontFamily: Typo.mono, fontSize: 12, color: t.ink),
                    ),
                    Text(
                      ' / ${formatClock(duration)}',
                      style: TextStyle(fontFamily: Typo.mono, fontSize: 12, color: t.inkFaint),
                    ),
                    const Spacer(),

                    // Mute is NEVER hidden, at any width.
                    //
                    // On a phone the control row does not fit: the original
                    // dropped the volume control and flexbox squeezed the scrubber
                    // to a flat 0px, which is a film with no seek bar — worse than
                    // one with no volume slider, since volume is a hardware button
                    // on both iOS and Android and the scrubber is not. So on a
                    // narrow screen only the SLIDER goes; the mute button stays.
                    _ChromeButton(
                      icon: _volume > 0 ? Icons.volume_up_rounded : Icons.volume_off_rounded,
                      label: _volume > 0 ? 'Mute' : 'Unmute',
                      onPressed: _toggleMute,
                    ),
                    if (!narrow) ...[
                      Gap.wSm,
                      SizedBox(
                        width: 104,
                        child: SliderTheme(
                          data: SliderThemeData(
                            trackHeight: 3,
                            activeTrackColor: t.accent,
                            inactiveTrackColor: Colors.white.withValues(alpha: 0.22),
                            thumbColor: t.accent,
                            overlayColor: t.accent.withValues(alpha: 0.16),
                            thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
                            overlayShape: const RoundSliderOverlayShape(overlayRadius: 14),
                          ),
                          child: Slider(
                            value: _volume.clamp(0.0, 1.0).toDouble(),
                            onChanged: _setVolume,
                            semanticFormatterCallback: (value) => 'Volume ${(value * 100).round()}%',
                          ),
                        ),
                      ),
                    ],
                    Gap.wSm,
                    _ChromeButton(
                      icon: _fullscreen ? Icons.fullscreen_exit_rounded : Icons.fullscreen_rounded,
                      label: _fullscreen ? 'Exit full screen' : 'Full screen',
                      onPressed: () => unawaited(_toggleFullscreen()),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// The "resumed from" notice.
  ///
  /// The film has ALREADY resumed by the time this appears — this is a report,
  /// not an offer, which is the whole point of the fix it belongs to.
  Widget _resumeNotice() {
    final at = _resumedFrom;
    if (at == null) return const SizedBox.shrink();

    final t = context.tokens;

    return Align(
      alignment: Alignment.topCenter,
      child: Padding(
        padding: const EdgeInsets.only(top: 90),
        child: Material(
          color: Colors.transparent,
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: Gap.lg),
            padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.sm),
            decoration: BoxDecoration(
              color: t.voidBase.withValues(alpha: 0.82),
              borderRadius: Radii.chipRadius,
              border: Border.all(color: t.stroke),
            ),
            child: Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: Gap.md,
              runSpacing: Gap.sm,
              children: [
                Text(
                  'Resumed from ${formatClock(at)}',
                  style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
                ),
                AccentButton(
                  label: 'Start over',
                  variant: AccentButtonVariant.ghost,
                  onPressed: () {
                    // Seeking to zero saves zero, so the restart is durable
                    // immediately rather than in five seconds' time.
                    unawaited(_seekTo(0));
                    setState(() => _resumedFrom = null);
                  },
                ),
                _ChromeButton(
                  icon: Icons.close,
                  label: 'Dismiss',
                  onPressed: () => setState(() => _resumedFrom = null),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// Buffering before the first frame, and again if the film stalls mid-play.
  Widget _loadingOverlay() {
    final t = context.tokens;
    final buffering = _controller?.value.isBuffering ?? false;

    return ColoredBox(
      color: Colors.black.withValues(alpha: 0.85),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              width: 30,
              height: 30,
              child: CircularProgressIndicator(strokeWidth: 2.4, color: t.accent),
            ),
            Gap.hMd,
            Text(
              buffering ? 'Buffering…' : 'Preparing the film…',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
            ),
          ],
        ),
      ),
    );
  }

  /// A decode failure, explained rather than left as a black screen.
  Widget _errorCard() {
    final t = context.tokens;
    final movie = _movie;

    return ColoredBox(
      color: t.voidBase.withValues(alpha: 0.9),
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(Gap.xl),
          child: Container(
            constraints: const BoxConstraints(maxWidth: 520),
            padding: const EdgeInsets.all(Gap.xl),
            decoration: BoxDecoration(
              color: t.void2.withValues(alpha: 0.9),
              borderRadius: Radii.panelRadius,
              border: Border.all(color: t.stroke),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  'Cannot play this film',
                  style: TextStyle(fontFamily: Typo.display, fontSize: 20, color: t.ink),
                ),
                Gap.hSm,
                Text(
                  _playbackError!,
                  textAlign: TextAlign.center,
                  style: TextStyle(fontFamily: Typo.sans, fontSize: 13, height: 1.5, color: t.inkDim),
                ),
                Gap.hLg,
                Wrap(
                  spacing: Gap.md,
                  runSpacing: Gap.sm,
                  alignment: WrapAlignment.center,
                  children: [
                    AccentButton(
                      label: 'Try again',
                      icon: Icons.refresh,
                      variant: AccentButtonVariant.ghost,
                      onPressed: () => unawaited(_retry()),
                    ),
                    AccentButton(
                      label: 'Back to details',
                      onPressed: () => widget.onNavigate(
                        movie == null ? '/' : '/movie/${movie.slug}',
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// How long a control-bar fade takes.
  ///
  /// Zero under reduced motion or in lite mode — an opacity animation running
  /// every time the pointer crosses the picture is exactly the kind of motion
  /// those settings exist to stop.
  Duration _fadeDuration(BuildContext context) {
    final t = context.tokens;
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    return (reduceMotion || t.liteMode) ? Duration.zero : const Duration(milliseconds: 240);
  }
}

/// A plain circular button for the player chrome.
///
/// Deliberately not [AccentButton]: these sit over a moving picture and have to
/// stay legible against white and black alike, so they carry their own scrim
/// rather than the page's glass.
class _ChromeButton extends StatelessWidget {
  const _ChromeButton({required this.icon, required this.label, required this.onPressed});

  final IconData icon;
  final String label;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Tooltip(
      message: label,
      child: Material(
        color: Colors.black.withValues(alpha: 0.35),
        shape: const CircleBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onPressed,
          child: SizedBox(
            width: 40,
            height: 40,
            child: Icon(icon, size: 20, color: t.ink, semanticLabel: label),
          ),
        ),
      ),
    );
  }
}

/// The scrubber: played, buffered and remaining, in one bar.
class _Scrubber extends StatelessWidget {
  const _Scrubber({
    required this.position,
    required this.duration,
    required this.buffered,
    required this.onSeek,
  });

  final double position;
  final double duration;

  /// The ranges the browser has already fetched, as video_player reports them.
  final List<DurationRange> buffered;

  final void Function(double seconds) onSeek;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;

        void emit(Offset local) {
          if (duration <= 0 || width <= 0) return;
          final fraction = (local.dx / width).clamp(0.0, 1.0).toDouble();
          onSeek(fraction * duration);
        }

        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapDown: (details) => emit(details.localPosition),
          onHorizontalDragStart: (details) => emit(details.localPosition),
          onHorizontalDragUpdate: (details) => emit(details.localPosition),
          child: Semantics(
            slider: true,
            label: 'Seek',
            value: '${formatClock(position)} of ${formatClock(duration)}',
            child: SizedBox(
              // A 28px hit target around a 4px bar: a 4px drag target is
              // unusable with a mouse and impossible with a thumb.
              height: 28,
              child: CustomPaint(
                painter: _ScrubberPainter(
                  position: position,
                  duration: duration,
                  buffered: buffered,
                  accent: t.accent,
                  accent2: t.accent2,
                  track: Colors.white.withValues(alpha: 0.22),
                  buffer: Colors.white.withValues(alpha: 0.38),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Paints the scrubber.
///
/// Three layers, in the order a viewer reads them: what has been played, what has
/// been buffered, and what is left. The buffered bar is the one that answers "is
/// it worth waiting, or is it going to stall again".
class _ScrubberPainter extends CustomPainter {
  const _ScrubberPainter({
    required this.position,
    required this.duration,
    required this.buffered,
    required this.accent,
    required this.accent2,
    required this.track,
    required this.buffer,
  });

  final double position;
  final double duration;
  final List<DurationRange> buffered;
  final Color accent;
  final Color accent2;
  final Color track;
  final Color buffer;

  @override
  void paint(Canvas canvas, Size size) {
    const height = 4.0;
    final top = (size.height - height) / 2;
    final full = Rect.fromLTWH(0, top, size.width, height);
    final radius = const Radius.circular(2);

    canvas.drawRRect(RRect.fromRectAndRadius(full, radius), Paint()..color = track);

    if (duration > 0) {
      for (final range in buffered) {
        final start = (range.start.inMilliseconds / 1000.0) / duration;
        final end = (range.end.inMilliseconds / 1000.0) / duration;
        final left = start.clamp(0.0, 1.0).toDouble() * size.width;
        final right = end.clamp(0.0, 1.0).toDouble() * size.width;
        if (right <= left) continue;
        canvas.drawRRect(
          RRect.fromRectAndRadius(Rect.fromLTWH(left, top, right - left, height), radius),
          Paint()..color = buffer,
        );
      }

      final played = (position / duration).clamp(0.0, 1.0).toDouble() * size.width;
      if (played > 0) {
        canvas.drawRRect(
          RRect.fromRectAndRadius(Rect.fromLTWH(0, top, played, height), radius),
          Paint()
            ..shader = LinearGradient(colors: [accent, accent2]).createShader(
              Rect.fromLTWH(0, top, size.width, height),
            ),
        );

        // The head of the bar, so a paused film still shows where it is.
        canvas.drawCircle(
          Offset(played, size.height / 2),
          6,
          Paint()..color = accent,
        );
      }
    }
  }

  @override
  bool shouldRepaint(_ScrubberPainter old) =>
      old.position != position ||
      old.duration != duration ||
      old.buffered != buffered ||
      old.accent != accent ||
      old.track != track;
}

/// The player's outer shell: full viewport, black, no chrome of its own.
///
/// The size comes from [MediaQuery] rather than a fixed height, which is the
/// Flutter equivalent of `100dvh`: on a phone the visible viewport shrinks as the
/// browser's toolbars slide in, and a shell sized from the layout viewport would
/// hang its control bar below the fold.
class _Shell extends StatelessWidget {
  const _Shell({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);

    return Scaffold(
      backgroundColor: Colors.black,
      body: SizedBox(
        width: size.width,
        height: size.height,
        child: child,
      ),
    );
  }
}

/// What a player shortcut asked for.
enum _PlayerAction { togglePlay, seekBackward, seekForward, fullscreen, mute, back }

/// A keyboard intent, so [Shortcuts] and [Actions] have something to pass.
class _PlayerIntent extends Intent {
  const _PlayerIntent(this.action);

  final _PlayerAction action;
}

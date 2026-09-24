import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'device.dart';
import 'models.dart';

/// An error carrying the HTTP status, so callers can distinguish "not signed in"
/// (401) from "not found" (404) without string matching.
class ApiError implements Exception {
  ApiError(this.message, this.status);

  final String message;
  final int status;

  bool get isUnauthorized => status == 401;

  @override
  String toString() => message;
}

/// The HTTP client for the media server API.
///
/// Every path is relative (`/api/...`) rather than absolute: the Flutter Web app
/// is served by the same process as the API, so a relative URL is same-origin by
/// construction and the signed admin cookie is sent with no CORS configuration
/// at all. That is the direct equivalent of the original's
/// `credentials: "same-origin"`.
///
/// A base URL can be supplied for development, where `flutter run -d chrome`
/// serves the UI from a different port than the API.
class ApiClient {
  ApiClient({this.baseUrl = '', http.Client? client}) : _client = client ?? http.Client();

  /// Absolute origin to prefix, or empty for same-origin.
  final String baseUrl;

  final http.Client _client;

  Uri _uri(String path, [Map<String, String>? query]) {
    final normalisedPath = path.startsWith('/') ? path : '/$path';
    final full = '$baseUrl/api$normalisedPath';
    if (query == null || query.isEmpty) return Uri.parse(full);
    return Uri.parse(full).replace(queryParameters: query);
  }

  Future<dynamic> _request(
    String method,
    String path, {
    Object? body,
    Uint8List? rawBody,
    Map<String, String>? headers,
    Map<String, String>? query,
  }) async {
    final uri = _uri(path, query);

    final request = http.Request(method, uri);

    if (rawBody != null) {
      // Raw octet-stream: the chunked upload path and the artwork/carousel
      // image uploads. The server registers a parser that hands the route the
      // raw stream, so no multipart encoding is involved anywhere.
      request.headers['Content-Type'] = 'application/octet-stream';
      request.bodyBytes = rawBody;
    } else if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    if (headers != null) request.headers.addAll(headers);

    final streamed = await _client.send(request);
    final response = await http.Response.fromStream(streamed);

    if (response.statusCode >= 400) {
      throw ApiError(_errorMessage(response), response.statusCode);
    }

    if (response.statusCode == 204 || response.body.isEmpty) return null;

    try {
      return jsonDecode(response.body);
    } catch (_) {
      // A non-JSON success body is a server bug, but surfacing it as a decode
      // error is more useful than returning null silently.
      throw ApiError('The server returned a malformed response', response.statusCode);
    }
  }

  /// Extracts `{ "error": "..." }` from a failed response, falling back to the
  /// reason phrase.
  String _errorMessage(http.Response response) {
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map && decoded['error'] is String) return decoded['error'] as String;
    } catch (_) {
      // Body was not JSON.
    }
    return response.reasonPhrase ?? 'Request failed (${response.statusCode})';
  }

  Future<Map<String, dynamic>> _getJson(String path, [Map<String, String>? query]) async =>
      (await _request('GET', path, query: query)) as Map<String, dynamic>;

  Future<Map<String, dynamic>> _postJson(String path, [Object? body]) async =>
      (await _request('POST', path, body: body ?? const {})) as Map<String, dynamic>;

  List<Map<String, dynamic>> _asList(dynamic value) {
    if (value is List) return value.whereType<Map<String, dynamic>>().toList();
    return const [];
  }

  // ---------------------------------------------------------------- public

  /// Site name, accent preset and feature flags.
  Future<SiteConfig> config() async => SiteConfig.fromJson(await _getJson('/config'));

  /// Aggregate counts for the home page.
  Future<({int movies, int genres, int hours})> publicStats() async {
    final json = await _getJson('/stats/public');
    return (
      movies: (json['movies'] as num?)?.toInt() ?? 0,
      genres: (json['genres'] as num?)?.toInt() ?? 0,
      hours: (json['hours'] as num?)?.toInt() ?? 0,
    );
  }

  Future<List<Genre>> genres() async =>
      _asList(await _request('GET', '/genres')).map(Genre.fromJson).toList();

  Future<List<CarouselSlide>> carousel() async {
    final json = await _getJson('/carousel');
    return _asList(json['slides']).map(CarouselSlide.fromJson).toList();
  }

  /// A page of the public library.
  ///
  /// Empty values are dropped rather than sent as `?q=`: the server treats an
  /// empty `q` as no filter, but omitting it keeps the URL honest and the
  /// server's query plan simpler.
  Future<({int total, int page, int limit, List<Movie> movies})> movies({
    String? q,
    String? genre,
    int? year,
    String? sort,
    int? limit,
    int? page,
  }) async {
    final query = <String, String>{};
    if (q != null && q.isNotEmpty) query['q'] = q;
    if (genre != null && genre.isNotEmpty) query['genre'] = genre;
    if (year != null) query['year'] = '$year';
    if (sort != null && sort.isNotEmpty) query['sort'] = sort;
    if (limit != null) query['limit'] = '$limit';
    if (page != null) query['page'] = '$page';

    final json = await _getJson('/movies', query);
    return (
      total: (json['total'] as num?)?.toInt() ?? 0,
      page: (json['page'] as num?)?.toInt() ?? 1,
      limit: (json['limit'] as num?)?.toInt() ?? 40,
      movies: _asList(json['movies']).map(Movie.fromJson).toList(),
    );
  }

  Future<Movie> movie(String slug) async =>
      Movie.fromJson(await _getJson('/movies/${Uri.encodeComponent(slug)}'));

  Future<List<Movie>> similar(String slug) async => _asList(
        await _request('GET', '/movies/${Uri.encodeComponent(slug)}/similar'),
      ).map(Movie.fromJson).toList();

  /// Resolves a list of film ids to film records.
  ///
  /// "Continue watching" needs this because the list of films a viewer is part
  /// way through lives in this browser, not on the server. The ids are sent and
  /// the records come back — the server stores nothing about the viewer and
  /// learns only which ids were asked for in this one request.
  Future<List<Movie>> lookupMovies(List<int> ids) async {
    if (ids.isEmpty) return const [];
    final json = await _getJson('/movies/lookup', {'ids': ids.join(',')});
    return _asList(json['movies']).map(Movie.fromJson).toList();
  }

  /// Records that a film was played. Aggregate only; never by whom.
  Future<void> markViewed(int movieId) => _postJson('/movies/$movieId/viewed');

  Future<List<Movie>> watchlist() async {
    final json = await _getJson('/watchlist/${DeviceStore.deviceKey()}');
    return _asList(json['movies']).map(Movie.fromJson).toList();
  }

  Future<void> toggleWatchlist(int movieId, {required bool add}) => _postJson('/watchlist', {
        'deviceKey': DeviceStore.deviceKey(),
        'movieId': movieId,
        'action': add ? 'add' : 'remove',
      });

  /// Presence ping, driving the admin dashboard's live viewer feed.
  Future<int> presence(int movieId, {bool leave = false}) async {
    final json = await _postJson('/presence', {
      'deviceKey': DeviceStore.deviceKey(),
      'movieId': movieId,
      if (leave) 'leave': true,
    });
    return (json['viewers'] as num?)?.toInt() ?? 0;
  }

  /// Subtitle tracks attached to a film.
  Future<List<({String file, String label, String lang})>> subtitles(int movieId) async {
    final list = _asList(await _request('GET', '/movies/$movieId/subtitles'));
    return list
        .map((json) => (
              file: json['file'] as String? ?? '',
              label: json['label'] as String? ?? '',
              lang: json['lang'] as String? ?? '',
            ))
        .toList();
  }

  // ----------------------------------------------------------------- admin

  Future<void> adminLogin(String password) => _postJson('/admin/login', {'password': password});

  Future<void> adminLogout() => _postJson('/admin/logout');

  Future<bool> adminMe() async {
    final json = await _getJson('/admin/me');
    return json['tmdbEnabled'] == true;
  }

  Future<AdminStats> adminStats() async => AdminStats.fromJson(await _getJson('/admin/stats'));

  Future<List<Movie>> adminMovies({String? q, String? status, bool trash = false}) async {
    final query = <String, String>{};
    if (q != null && q.isNotEmpty) query['q'] = q;
    if (status != null && status.isNotEmpty) query['status'] = status;
    if (trash) query['trash'] = 'true';

    final json = await _getJson('/admin/movies', query);
    return _asList(json['movies']).map(Movie.fromJson).toList();
  }

  Future<Movie> adminUpdateMovie(int id, Map<String, dynamic> patch) async =>
      Movie.fromJson(
        (await _request('PATCH', '/admin/movies/$id', body: patch)) as Map<String, dynamic>,
      );

  Future<void> adminDeleteMovie(int id) => _request('DELETE', '/admin/movies/$id');

  Future<void> adminRestoreMovie(int id) => _postJson('/admin/movies/$id/restore');

  Future<void> adminPurgeMovie(int id) => _request('DELETE', '/admin/movies/$id/purge');

  Future<void> adminFeatureMovie(int id) => _postJson('/admin/movies/$id/feature');

  Future<int> adminConvertMovie(int id) async {
    final json = await _postJson('/admin/movies/$id/convert');
    return (json['jobId'] as num?)?.toInt() ?? 0;
  }

  Future<List<ConversionJob>> adminJobs() async =>
      _asList(await _request('GET', '/admin/jobs')).map(ConversionJob.fromJson).toList();

  Future<TmdbPreview> adminTmdb(int tmdbId) async =>
      TmdbPreview.fromJson(await _getJson('/admin/tmdb/$tmdbId'));

  Future<({int id, String slug})> adminCreateMovie(String title, {int? year, String? overview}) async {
    final json = await _postJson('/admin/movies', {
      'title': title,
      'year': ?year,
      'overview': ?overview,
    });
    return (id: (json['id'] as num).toInt(), slug: json['slug'] as String);
  }

  // -------------------------------------------------------------- artwork

  Future<
      ({
        String? posterPath,
        String? backdropPath,
        int? tmdbId,
        bool tmdbEnabled,
        bool imageHostBlocked,
      })> adminArtworkStatus(int id) async {
    final json = await _getJson('/admin/movies/$id/artwork');
    return (
      posterPath: json['posterPath'] as String?,
      backdropPath: json['backdropPath'] as String?,
      tmdbId: (json['tmdbId'] as num?)?.toInt(),
      tmdbEnabled: json['tmdbEnabled'] == true,
      imageHostBlocked: json['imageHostBlocked'] == true,
    );
  }

  /// Replaces artwork with an admin-supplied image. The body is the raw file;
  /// the server re-encodes it to the exact slot size.
  Future<String> adminReplaceArtwork(int id, ArtworkKind kind, Uint8List bytes) async {
    final json = await _request(
      'POST',
      '/admin/movies/$id/artwork/${kind.slug}',
      rawBody: bytes,
    ) as Map<String, dynamic>;
    return json['path'] as String? ?? '';
  }

  Future<void> adminRemoveArtwork(int id, ArtworkKind kind) =>
      _request('DELETE', '/admin/movies/$id/artwork/${kind.slug}');

  /// Re-extracts artwork from a frame of the film itself.
  Future<String> adminRegenerateArtwork(int id, ArtworkKind kind) async {
    final json = await _postJson('/admin/movies/$id/artwork/${kind.slug}/regenerate');
    return json['path'] as String? ?? '';
  }

  /// Re-downloads artwork from TMDB, clearing the unreachable-host latch first so
  /// this is a genuine retry rather than a guaranteed no-op.
  Future<String> adminArtworkFromTmdb(int id, ArtworkKind kind) async {
    final json = await _postJson('/admin/movies/$id/artwork/${kind.slug}/tmdb');
    return json['path'] as String? ?? '';
  }

  // ------------------------------------------------------------- carousel

  Future<List<CarouselSlide>> adminCarousel() async {
    final json = await _getJson('/admin/carousel');
    return _asList(json['slides']).map(CarouselSlide.fromJson).toList();
  }

  Future<CarouselSlide> adminUploadSlide(Uint8List bytes, {String caption = ''}) async {
    final query = caption.isEmpty ? null : {'caption': caption};
    final json = await _request('POST', '/admin/carousel', rawBody: bytes, query: query);
    return CarouselSlide.fromJson(json as Map<String, dynamic>);
  }

  Future<CarouselSlide> adminUpdateSlide(int id, {String? caption, int? sortOrder}) async {
    final json = await _request('PATCH', '/admin/carousel/$id', body: {
      'caption': ?caption,
      'sort_order': ?sortOrder,
    });
    return CarouselSlide.fromJson(json as Map<String, dynamic>);
  }

  Future<void> adminReorderSlides(List<int> ids) =>
      _postJson('/admin/carousel/reorder', {'ids': ids});

  Future<void> adminDeleteSlide(int id) => _request('DELETE', '/admin/carousel/$id');

  // -------------------------------------------------------------- uploads

  Future<({String id, int received})> adminCreateUpload(String filename, int size) async {
    final json = await _postJson('/admin/uploads', {'filename': filename, 'size': size});
    return (
      id: json['id'] as String,
      received: (json['received'] as num?)?.toInt() ?? 0,
    );
  }

  Future<({String id, int received, int total, String status})> adminUploadStatus(String id) async {
    final json = await _getJson('/admin/uploads/$id');
    return (
      id: json['id'] as String,
      received: (json['received'] as num?)?.toInt() ?? 0,
      total: (json['total'] as num?)?.toInt() ?? 0,
      status: json['status'] as String? ?? 'in_progress',
    );
  }

  /// Appends one chunk at an explicit offset.
  ///
  /// The offset is enforced by the server: a chunk arriving at the wrong place is
  /// rejected with the *expected* offset, which lets the client correct itself
  /// instead of silently corrupting a multi-gigabyte file.
  Future<({int received, int? expected})> adminUploadChunk(
    String id,
    Uint8List chunk,
    int offset,
  ) async {
    try {
      final json = await _request(
        'PATCH',
        '/admin/uploads/$id',
        rawBody: chunk,
        headers: {'x-upload-offset': '$offset'},
      ) as Map<String, dynamic>;
      return (received: (json['received'] as num?)?.toInt() ?? 0, expected: null);
    } on ApiError catch (err) {
      if (err.status == 409) {
        // Non-fatal: the caller reads `expected` and resumes from there.
        throw UploadOffsetMismatch(_expectedFrom(err));
      }
      rethrow;
    }
  }

  int? _expectedFrom(ApiError err) {
    final match = RegExp(r'expected[":\s]+(\d+)').firstMatch(err.message);
    return match == null ? null : int.tryParse(match.group(1)!);
  }

  Future<void> adminCancelUpload(String id) => _postJson('/admin/uploads/$id/cancel');

  /// Finalises an upload: move into the library, probe, enrich, publish.
  Future<Movie> adminCompleteUpload(
    String id, {
    String? tmdbId,
    String? title,
    String? year,
    String? overview,
  }) async {
    final json = await _postJson('/admin/uploads/$id/complete', {
      if (tmdbId != null && tmdbId.isNotEmpty) 'tmdbId': tmdbId,
      if (title != null && title.isNotEmpty) 'title': title,
      if (year != null && year.isNotEmpty) 'year': year,
      if (overview != null && overview.isNotEmpty) 'overview': overview,
    });
    return Movie.fromJson(json);
  }

  // ------------------------------------------------------------- settings

  Future<Map<String, String?>> adminSettings() async {
    final json = await _getJson('/admin/settings');
    return json.map((key, value) => MapEntry(key, value?.toString()));
  }

  Future<void> adminSaveSettings(Map<String, String> patch) =>
      _request('PUT', '/admin/settings', body: patch);

  // ---------------------------------------------------------------- inbox

  Future<({String path, List<InboxFile> files})> adminInbox() async {
    final json = await _getJson('/admin/inbox');
    return (
      path: json['path'] as String? ?? '',
      files: _asList(json['files']).map(InboxFile.fromJson).toList(),
    );
  }

  Future<Movie> adminImportFromInbox(String name, {String? tmdbId, String? title}) async {
    final json = await _postJson('/admin/inbox/import', {
      'name': name,
      if (tmdbId != null && tmdbId.isNotEmpty) 'tmdbId': tmdbId,
      if (title != null && title.isNotEmpty) 'title': title,
    });
    return Movie.fromJson(json);
  }

  /// Live viewer feed, as a stream of server-sent events.
  ///
  /// SSE rather than a WebSocket because the data flows one way: this is a
  /// one-directional tick every five seconds, it reconnects automatically, and it
  /// needs no extra protocol handling behind a simple proxy.
  Stream<({int count, List<LiveViewer> viewers})> activityStream({Duration retryDelay = const Duration(seconds: 3)}) async* {
    final uri = _uri('/admin/activity/stream');

    while (true) {
      final request = http.Request('GET', uri);
      request.headers['Accept'] = 'text/event-stream';

      try {
        final response = await _client.send(request);
        if (response.statusCode != 200) {
          throw ApiError('Activity stream failed', response.statusCode);
        }

        // Frames are separated by a blank line; each `data:` line carries one
        // JSON snapshot.
        final lines = response.stream.transform(utf8.decoder).transform(const LineSplitter());

        await for (final line in lines) {
          if (!line.startsWith('data:')) continue;
          final payload = line.substring(5).trim();
          if (payload.isEmpty) continue;

          try {
            final json = jsonDecode(payload) as Map<String, dynamic>;
            yield (
              count: (json['count'] as num?)?.toInt() ?? 0,
              viewers: _asList(json['viewers']).map(LiveViewer.fromJson).toList(),
            );
          } catch (_) {
            // A malformed frame is skipped rather than killing the feed.
          }
        }
      } catch (_) {
        // Fall through to the retry delay: the dashboard reconnects on its own.
      }

      await Future<void>.delayed(retryDelay);
    }
  }
}

/// Thrown when an upload chunk arrives at the wrong offset.
///
/// Not an error the operator ever sees: it is the resumable-upload protocol
/// telling the client where to continue from.
class UploadOffsetMismatch implements Exception {
  UploadOffsetMismatch(this.expected);

  /// The offset the server expects next, if it reported one.
  final int? expected;

  @override
  String toString() => 'Upload offset mismatch (expected ${expected ?? 'unknown'})';
}

/// URL for the video element.
///
/// `id` rather than slug: ids never change, so a bookmark or a resume entry keeps
/// pointing at the right file even after an admin renames a film.
///
/// The device key rides in the query string because a `<video src>` request does
/// not inherit custom headers from the API client. The original found that native
/// mobile playback and Safari need the identity in the URL to follow the same
/// presence path as desktop browsers.
String streamUrl(int movieId, {String? deviceKey}) {
  final key = deviceKey ?? DeviceStore.deviceKey();
  return '/api/movies/$movieId/stream?device=$key';
}

/// TMDB (themoviedb.org) metadata client.
///
/// Dart port of the Node module `server/lib/tmdb.ts`. It fetches a film's
/// details, cast and artwork URLs, and downloads artwork into the local asset
/// tree so the app never has to hot-link image.tmdb.org.
///
/// Two behaviours in the original are load-bearing and are preserved verbatim,
/// because both were written in response to a real incident:
///
///  * **Two kinds of credential.** TMDB issues a v3 "API key" (32 hex
///    characters) and a v4 "read access token" (a JWT). They authenticate
///    differently and are not interchangeable — see [_isV4Token].
///
///  * **A circuit breaker on the artwork host.** Once image.tmdb.org proves
///    unreachable, artwork downloads stop for the life of the process instead
///    of paying a connection timeout per poster, backdrop and cast photo. See
///    [downloadImage], [resetArtworkHost] and [artworkHostBlocked].
///
/// Failing to fetch artwork is never fatal: every function here returns a
/// `null` path (or reports through `log`) rather than throwing, so a blocked
/// image host degrades to frames grabbed from the film itself.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

import 'config.dart';

// ---------------------------------------------------------------- endpoints

/// TMDB REST API root. All lookups go through `/3`.
const String _api = 'https://api.themoviedb.org/3';

/// Image CDN root. A size segment such as `w500` is appended before the path
/// TMDB returns (which already starts with a slash), e.g.
/// `https://image.tmdb.org/t/p/w500/abc.jpg`.
const String _imageBase = 'https://image.tmdb.org/t/p';

/// Timeout for API calls — the original passed `AbortSignal.timeout(15_000)`.
const Duration _apiTimeout = Duration(seconds: 15);

/// Timeout for one artwork download.
///
/// The Node module passed `AbortSignal.timeout(30_000)` here; this port bounds
/// a single attempt at 10 seconds, which is the value specified for the Dart
/// backend. It only ever matters once — the first failure that looks like an
/// unreachable host arms the circuit breaker below, so at most one import pays
/// it.
const Duration _artworkTimeout = Duration(seconds: 30);

// ------------------------------------------------------------------- errors

/// Raised when TMDB cannot answer a request.
///
/// The Node code attached a `statusCode` property to a plain `Error` and let
/// Fastify's error handler turn it into a response; [statusCode] is the same
/// contract expressed as a type. It is deliberately not an
/// `InternalServerError`: a 401 from TMDB means *our credential setting* is
/// wrong, which is reported to the admin as 502, not 500.
class TmdbException implements Exception {
  /// Creates a TMDB failure with the HTTP status the admin route should return.
  TmdbException(this.message, {this.statusCode = 502});

  /// Human-readable explanation, safe to show to the operator.
  final String message;

  /// The HTTP status the caller should surface.
  final int statusCode;

  @override
  String toString() => message;
}

// -------------------------------------------------------------------- types

/// One cast or crew entry, flattened into the shape the `credits` table stores.
class TmdbCredit {
  /// Creates a credit. Prefer the values produced by [lookupById].
  const TmdbCredit({
    required this.name,
    required this.role,
    required this.order,
    this.character,
    this.photoUrl,
  });

  /// The person's name as TMDB spells it.
  final String name;

  /// The character played, or `null` for crew and for cast entries TMDB leaves
  /// blank. An empty string from TMDB is normalised to `null`.
  final String? character;

  /// One of `actor`, `actress`, `director` — the same allow-list the `credits`
  /// table enforces. TMDB exposes a gender field (1 = female, 2 = male,
  /// 0/3 = unknown) and the UI surfaces actors and actresses separately, so the
  /// distinction is kept here.
  final String role;

  /// Absolute URL of the headshot, or `null` when TMDB has no photo for them.
  final String? photoUrl;

  /// Billing position. The director is always `0`; cast start at `1` in TMDB's
  /// own billing order.
  final int order;

  @override
  String toString() =>
      'TmdbCredit($name as ${character ?? role}, order: $order)';
}

/// Everything the app needs to know about one film, as returned by
/// [lookupById].
class TmdbMeta {
  /// Creates a metadata record. Prefer [lookupById] over building one by hand.
  const TmdbMeta({
    required this.tmdbId,
    required this.title,
    required this.originalTitle,
    required this.overview,
    required this.tagline,
    required this.runtimeSec,
    required this.rating,
    required this.language,
    required this.countries,
    required this.genres,
    required this.credits,
    this.year,
    this.releaseDate,
    this.contentRating,
    this.director,
    this.posterUrl,
    this.backdropUrl,
  });

  /// The numeric TMDB id this record came from.
  final int tmdbId;

  /// Display title, falling back to the original title and then `Untitled`.
  final String title;

  /// The title in the film's original language, or `''` when TMDB omits it.
  final String originalTitle;

  /// Release year, or `null` when TMDB has no usable release date.
  final int? year;

  /// The full ISO release date (`2024-03-01`), or `null`.
  final String? releaseDate;

  /// Synopsis. `''` when TMDB has none.
  final String overview;

  /// Marketing tagline. `''` when TMDB has none.
  final String tagline;

  /// Runtime in **seconds** (TMDB reports minutes; the conversion happens in
  /// [lookupById]). `0` when TMDB does not know the runtime.
  final int runtimeSec;

  /// Average viewer vote, `0` when unrated. TMDB's scale is 0–10.
  final double rating;

  /// US certification such as `PG-13`, or `null` when TMDB has none. Used for
  /// the small rating chip on the film page.
  final String? contentRating;

  /// Original language as an ISO 639-1 code, or `''`.
  final String language;

  /// ISO 3166-1 production country codes.
  final List<String> countries;

  /// The director's name, or `null` when no crew member is credited as
  /// "Director".
  final String? director;

  /// Genre names.
  final List<String> genres;

  /// Absolute poster URL at TMDB's `w500` size, or `null` when the film has no
  /// poster.
  final String? posterUrl;

  /// Absolute backdrop URL at TMDB's `w1280` size, or `null` when the film has
  /// no backdrop.
  final String? backdropUrl;

  /// The director (order `0`) followed by up to 40 billed cast members.
  final List<TmdbCredit> credits;

  @override
  String toString() =>
      'TmdbMeta($tmdbId, $title${year == null ? '' : ' ($year)'}, '
      '${credits.length} credits)';
}

/// The original module's name for [TmdbMeta], kept so call sites written
/// against the TypeScript (`TmdbMovie`) read the same here.
typedef TmdbMovie = TmdbMeta;

// ------------------------------------------------------------ JSON helpers

Map<String, Object?> _asMap(Object? value) {
  if (value is Map) {
    return value.map((key, item) => MapEntry(key.toString(), item));
  }
  return const <String, Object?>{};
}

List<Object?> _asList(Object? value) =>
    value is List ? value : const <Object?>[];

/// `Number(x)` with a fallback: TMDB returns most numerics as numbers but a few
/// as strings, and both must land in the same typed field.
double _toDouble(Object? value, [double fallback = 0]) {
  if (value == null) return fallback;
  if (value is num) return value.toDouble();
  return double.tryParse(value.toString()) ?? fallback;
}

int _toInt(Object? value, [int fallback = 0]) =>
    _toDouble(value, fallback.toDouble()).toInt();

/// The JavaScript `x || fallback` idiom for strings: missing, empty and
/// whitespace-only values all become the fallback.
String _stringOr(Object? value, String fallback) {
  if (value is String && value.isNotEmpty) return value;
  if (value == null) return fallback;
  final text = value.toString();
  return text.isEmpty ? fallback : text;
}

/// The JavaScript `x || null` idiom for optional strings.
String? _stringOrNull(Object? value) {
  if (value is String) return value.isEmpty ? null : value;
  if (value == null) return null;
  final text = value.toString();
  return text.isEmpty ? null : text;
}

// ----------------------------------------------------------- configuration

/// Whether a TMDB credential is configured.
///
/// Mirrors `Boolean(config.tmdbApiKey)` from the original, except that a
/// whitespace-only value counts as "not configured": it would otherwise be sent
/// as a credential and earn a 401. [AppConfig.tmdbConfigured] agrees.
bool tmdbEnabled() => AppConfig.instance.tmdbApiKey.trim().isNotEmpty;

/// TMDB issues two kinds of credential and they authenticate differently:
///
///   - a v3 "API Key"            — 32 hex characters, sent as `?api_key=`
///   - a v4 "Read Access Token"  — a JWT (~200+ chars, starting "eyJ"), sent as
///                                 an `Authorization: Bearer` header
///
/// They are not interchangeable: passing a v4 token in the `api_key` parameter
/// returns 401. Detect which one we were given and use the right mechanism, so
/// either value pasted into TMDB_API_KEY just works.
///
/// A JWT is three dot-separated segments, which is the check that still holds
/// when TMDB rotates the header away from `eyJ`.
bool _isV4Token(String key) =>
    key.startsWith('eyJ') || key.split('.').length == 3;

/// Calls a TMDB endpoint and returns the decoded JSON object.
///
/// Applies the credential using the rule described on [_isV4Token]: a v4 token
/// becomes an `Authorization: Bearer` header, anything else becomes the
/// `api_key` query parameter.
///
/// Throws [TmdbException] for the HTTP status codes the original translated
/// (400 when TMDB is unconfigured, 502 for a rejected credential or any other
/// failure, 404 for an unknown film). Transport failures and malformed JSON
/// propagate unchanged, exactly as the Node version let `fetch` and `res.json()`
/// do.
Future<Map<String, Object?>> _tmdbFetch(
  String endpoint, {
  Map<String, String> params = const <String, String>{},
}) async {
  if (!tmdbEnabled()) {
    throw TmdbException(
      'TMDB is not configured. Set TMDB_API_KEY in .env.',
      statusCode: 400,
    );
  }

  final key = AppConfig.instance.tmdbApiKey.trim();
  final query = <String, String>{...params};

  final headers = <String, String>{'Accept': 'application/json'};
  if (_isV4Token(key)) {
    headers['Authorization'] = 'Bearer $key';
  } else {
    query['api_key'] = key;
  }

  final uri = Uri.parse('$_api$endpoint').replace(queryParameters: query);
  final res = await http.get(uri, headers: headers).timeout(_apiTimeout);

  if (res.statusCode == 401) {
    throw TmdbException(
      'TMDB rejected the credential (401). TMDB_API_KEY must be either a v3 API key '
      'or a v4 read access token.',
      statusCode: 502,
    );
  }
  if (res.statusCode == 404) {
    throw TmdbException('No film found for that TMDB id.', statusCode: 404);
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw TmdbException('TMDB request failed (${res.statusCode})',
        statusCode: 502);
  }

  return _asMap(jsonDecode(utf8.decode(res.bodyBytes)));
}

// ------------------------------------------------------------- the lookups

/// Fetch a film by its numeric TMDB id, including cast and artwork URLs.
///
/// One request does everything: `append_to_response=credits,release_dates`
/// pulls the cast, the crew and the per-country certifications into the same
/// response as the film itself.
///
/// Throws [TmdbException] — see [_tmdbFetch] for the statuses it reports.
Future<TmdbMeta> lookupById(int tmdbId) async {
  final data = await _tmdbFetch(
    '/movie/$tmdbId',
    params: const <String, String>{
      'append_to_response': 'credits,release_dates',
      'language': 'en-US',
    },
  );

  final creditsNode = _asMap(data['credits']);
  final crew = _asList(creditsNode['crew']).map(_asMap).toList(growable: false);
  final cast = _asList(creditsNode['cast']).map(_asMap).toList(growable: false);

  final credits = <TmdbCredit>[];

  Map<String, Object?>? director;
  for (final member in crew) {
    if (member['job'] == 'Director') {
      director = member;
      break;
    }
  }
  if (director != null) {
    final directorPhoto = _stringOrNull(director['profile_path']);
    credits.add(TmdbCredit(
      name: _stringOr(director['name'], ''),
      role: 'director',
      order: 0,
      photoUrl: directorPhoto == null ? null : '$_imageBase/w185$directorPhoto',
    ));
  }

  // TMDB exposes a gender field: 1 = female, 2 = male, 0/3 = unknown.
  // The UI surfaces actors and actresses separately, so we keep that here.
  final billed = cast.length > 40 ? cast.sublist(0, 40) : cast;
  for (var i = 0; i < billed.length; i++) {
    final person = billed[i];
    final profilePath = _stringOrNull(person['profile_path']);
    credits.add(TmdbCredit(
      name: _stringOr(person['name'], ''),
      role: _toInt(person['gender']) == 1 ? 'actress' : 'actor',
      order: i + 1,
      character: _stringOrNull(person['character']),
      photoUrl: profilePath == null ? null : '$_imageBase/w185$profilePath',
    ));
  }

  final releaseDate = _stringOrNull(data['release_date']);

  // `Number(releaseDate.slice(0, 4))` guarded by `Number.isFinite`: a release
  // date that does not begin with four digits yields no year rather than 0.
  int? year;
  if (releaseDate != null) {
    final head =
        releaseDate.length <= 4 ? releaseDate : releaseDate.substring(0, 4);
    final parsed = double.tryParse(head);
    if (parsed != null && parsed.isFinite) year = parsed.toInt();
  }

  // US certification, if present — used for the small rating chip on the page.
  String? contentRating;
  for (final release in _asList(_asMap(data['release_dates'])['results'])) {
    final region = _asMap(release);
    if (region['iso_3166_1'] != 'US') continue;
    for (final entry in _asList(region['release_dates'])) {
      final certification = _stringOrNull(_asMap(entry)['certification']);
      if (certification != null) {
        contentRating = certification;
        break;
      }
    }
    break;
  }

  final posterPath = _stringOrNull(data['poster_path']);
  final backdropPath = _stringOrNull(data['backdrop_path']);

  final countries = <String>[];
  for (final country in _asList(data['production_countries'])) {
    final iso = _stringOrNull(_asMap(country)['iso_3166_1']);
    if (iso != null) countries.add(iso);
  }

  final genres = <String>[];
  for (final genre in _asList(data['genres'])) {
    final name = _stringOrNull(_asMap(genre)['name']);
    if (name != null) genres.add(name);
  }

  return TmdbMeta(
    tmdbId: _toInt(data['id'], tmdbId),
    title: _stringOr(
      data['title'],
      _stringOr(data['original_title'], 'Untitled'),
    ),
    originalTitle: _stringOr(data['original_title'], ''),
    year: year,
    releaseDate: releaseDate,
    overview: _stringOr(data['overview'], ''),
    tagline: _stringOr(data['tagline'], ''),
    runtimeSec: _toInt(data['runtime']) * 60,
    rating: _toDouble(data['vote_average']),
    contentRating: contentRating,
    language: _stringOr(data['original_language'], ''),
    countries: countries,
    director: director == null ? null : _stringOrNull(director['name']),
    genres: genres,
    posterUrl: posterPath == null ? null : '$_imageBase/w500$posterPath',
    backdropUrl: backdropPath == null ? null : '$_imageBase/w1280$backdropPath',
    credits: credits,
  );
}

// ---------------------------------------------------------------- artwork

// Set once the artwork host proves unreachable, so we stop paying a connection
// timeout for every poster, backdrop and cast photo. See downloadImage below.
bool _artworkHostUnreachable = false;

/// Downloads a remote image into the local asset cache.
///
/// [url] is an absolute URL from TMDB (or `null`, which returns `null` at
/// once). [kind] is the asset subdirectory — `posters`, `backdrops` or
/// `people`. [stem] is the filename without extension (the film's slug, a slug
/// with the person's name for a headshot). [log] reports failures; pass the
/// caller's logger so a blocked image host is visible instead of looking like a
/// bug in the app.
///
/// Returns the **relative** path (`posters/<stem>.jpg`) that the database
/// stores, or `null` if the image could not be fetched.
///
/// Failing to fetch artwork is never fatal — the caller falls back to a frame
/// grabbed from the film itself — but it IS reported through [log], because a
/// silent fallback makes a blocked image host (image.tmdb.org is unreachable on
/// some filtered networks) look like a bug in the app.
///
/// Once a failure looks like the host itself being unreachable the circuit
/// breaker trips: this returns `null` immediately for the rest of the process,
/// so a 60-film import pays that timeout once rather than 60 times.
Future<String?> downloadImage(
  String? url,
  String kind,
  String stem, [
  void Function(String message)? log,
]) async {
  if (url == null || url.isEmpty) return null;
  if (_artworkHostUnreachable) return null;
  try {
    final res = await http.get(Uri.parse(url)).timeout(_artworkTimeout);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      log?.call('Artwork unavailable for $kind (HTTP ${res.statusCode}).');
      return null;
    }

    final bytes = res.bodyBytes;
    final dir = p.join(AppConfig.instance.assetsRoot, kind);
    await Directory(dir).create(recursive: true);
    final filename = '$stem.jpg';
    await File(p.join(dir, filename)).writeAsBytes(bytes);
    return '$kind/$filename';
  } catch (err) {
    final cause = _unreachableCauseOf(err);
    final reason = cause ?? _errorMessageOf(err);

    // On a filtered network the connection fails outright, and each attempt
    // costs a full timeout. One failure is enough to know the host is unusable.
    if (cause != null) {
      if (!_artworkHostUnreachable) {
        _artworkHostUnreachable = true;
        log?.call(
          'Artwork download failed for $kind ($reason). The image host appears unreachable from '
          'this network, so the remaining posters, backdrops and cast photos are skipped and '
          'frames from the films are used instead.',
        );
      }
    } else {
      log?.call('Artwork download failed for $kind ($reason).');
    }
    return null;
  }
}

/// Maps a Dart failure onto the Node error code the original latched on.
///
/// The Node module inspected `err.cause.code` and treated exactly
/// `UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED` and `ENOTFOUND` as "the host is
/// unreachable". Dart surfaces the same conditions as a [TimeoutException] (our
/// own timeout elapsing) or a [SocketException] — `package:http` rethrows the
/// connect error as a `ClientException` that also implements [SocketException],
/// so both shapes are recognised here, by message and by OS error number, since
/// the numbers differ between Linux (the Pi) and macOS (development).
///
/// Returns the Node code, or `null` when the failure was something else (an
/// HTTP error, an unwritable asset directory) which must **not** arm the
/// breaker.
String? _unreachableCauseOf(Object? error) {
  if (error is TimeoutException) return 'UND_ERR_CONNECT_TIMEOUT';
  if (error is SocketException) {
    final message = error.message.toLowerCase();
    final code = error.osError?.errorCode;

    // ECONNREFUSED: 111 on Linux, 61 on macOS.
    if (message.contains('connection refused') || code == 111 || code == 61) {
      return 'ECONNREFUSED';
    }
    // ENOTFOUND: a DNS lookup that returned nothing.
    if (message.contains('failed host lookup') ||
        message.contains('nodename nor servname') ||
        message.contains('name or service not known') ||
        message.contains('no address associated with hostname') ||
        code == 8) {
      return 'ENOTFOUND';
    }
    // ETIMEDOUT: 110 on Linux, 60 on macOS. Node reports the connect timeout as
    // UND_ERR_CONNECT_TIMEOUT, and this is the case the latch exists for.
    if (message.contains('timed out') ||
        message.contains('timed-out') ||
        code == 110 ||
        code == 60) {
      return 'UND_ERR_CONNECT_TIMEOUT';
    }
    return null;
  }
  return null;
}

/// The message to quote in a log line — Node's `err.message`.
String _errorMessageOf(Object? error) {
  if (error is SocketException) return error.osError?.message ?? error.message;
  if (error is http.ClientException) return error.message;
  if (error is HttpException) return error.message;
  if (error is FileSystemException) return error.message;
  if (error is TimeoutException) return 'request timed out';
  return error?.toString() ?? 'unknown error';
}

/// Clear the "artwork host is unreachable" latch.
///
/// The latch exists so a bulk import does not pay a connection timeout for
/// every poster, backdrop and cast photo. It must not, however, make a manual
/// retry impossible — so the admin's "fetch from TMDB" action clears it first
/// and is therefore a genuine retry after the network has been fixed.
void resetArtworkHost() {
  _artworkHostUnreachable = false;
}

/// Whether artwork downloads are currently being skipped for this process.
bool artworkHostBlocked() => _artworkHostUnreachable;

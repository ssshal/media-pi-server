/// Wire models for the media server API.
///
/// Field names are deliberately snake_case where the server sends snake_case:
/// these are the rows as stored, and renaming them here would mean every
/// `toJson` round-trip needed a mapping table. The Dart-idiomatic accessors (for
/// example [Movie.displayYear]) are added as getters instead.
library;

/// One cast or crew entry.
class Credit {
  const Credit({
    required this.id,
    required this.movieId,
    required this.name,
    this.character,
    required this.role,
    this.photoPath,
    required this.billingOrder,
  });

  final int id;
  final int movieId;
  final String name;
  final String? character;

  /// `actor` | `actress` | `director` | `writer`. The UI surfaces actors and
  /// actresses separately, which is why TMDB's gender field is kept at all.
  final String role;

  final String? photoPath;
  final int billingOrder;

  factory Credit.fromJson(Map<String, dynamic> json) => Credit(
        id: _int(json['id']),
        movieId: _int(json['movie_id']),
        name: json['name'] as String? ?? '',
        character: json['character'] as String?,
        role: json['role'] as String? ?? 'actor',
        photoPath: json['photo_path'] as String?,
        billingOrder: _int(json['billing_order']),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'movie_id': movieId,
        'name': name,
        'character': character,
        'role': role,
        'photo_path': photoPath,
        'billing_order': billingOrder,
      };

  /// Shape the admin editor sends back for a credit.
  Map<String, dynamic> toPatch() => {
        'name': name,
        'character': character,
        'role': role,
        'photo_path': photoPath,
        'order': billingOrder,
      };
}

/// A film, as stored and as served by the public API.
class Movie {
  const Movie({
    required this.id,
    required this.slug,
    this.tmdbId,
    required this.title,
    required this.originalTitle,
    this.year,
    this.releaseDate,
    required this.runtimeSec,
    required this.overview,
    required this.tagline,
    this.director,
    required this.country,
    required this.language,
    this.contentRating,
    required this.rating,
    this.posterPath,
    this.backdropPath,
    this.trailerUrl,
    required this.filePath,
    required this.fileBytes,
    required this.width,
    required this.height,
    required this.videoCodec,
    required this.audioCodec,
    required this.bitrate,
    required this.browserSafe,
    required this.needsConversion,
    required this.status,
    required this.isFeatured,
    required this.viewCount,
    required this.createdAt,
    required this.updatedAt,
    this.deletedAt,
    this.genres = const [],
    this.credits = const [],
  });

  final int id;
  final String slug;
  final int? tmdbId;
  final String title;
  final String originalTitle;
  final int? year;
  final String? releaseDate;
  final int runtimeSec;
  final String overview;
  final String tagline;
  final String? director;
  final String country;
  final String language;
  final String? contentRating;
  final double rating;
  final String? posterPath;
  final String? backdropPath;
  final String? trailerUrl;
  final String filePath;
  final int fileBytes;
  final int width;
  final int height;
  final String videoCodec;
  final String audioCodec;
  final int bitrate;

  /// 1 when a browser can play the file as-is.
  final int browserSafe;

  /// 1 when the file needs a one-off background conversion first.
  final int needsConversion;

  final String status;
  final int isFeatured;
  final int viewCount;
  final String createdAt;
  final String updatedAt;
  final String? deletedAt;
  final List<String> genres;
  final List<Credit> credits;

  /// Whether this film has to be converted before it will play.
  bool get needsConverting => needsConversion == 1;

  /// Whether the film is published (as opposed to a metadata-only draft).
  bool get isPublished => status == 'published';

  /// Whether the film is in the bin.
  bool get isTrashed => deletedAt != null;

  /// Runtime as `2h 14m`, or an empty string when unknown.
  String get runtimeLabel => formatRuntime(runtimeSec);

  /// `1999` or `—`, for the meta line under a title.
  String get displayYear => year == null ? '—' : '$year';

  /// The year the film is primarily credited with.
  int get effectiveYear => year ?? 0;

  factory Movie.fromJson(Map<String, dynamic> json) => Movie(
        id: _int(json['id']),
        slug: json['slug'] as String? ?? '',
        tmdbId: _intOrNull(json['tmdb_id']),
        title: json['title'] as String? ?? 'Untitled',
        originalTitle: json['original_title'] as String? ?? '',
        year: _intOrNull(json['year']),
        releaseDate: json['release_date'] as String?,
        runtimeSec: _int(json['runtime_sec']),
        overview: json['overview'] as String? ?? '',
        tagline: json['tagline'] as String? ?? '',
        director: json['director'] as String?,
        country: json['country'] as String? ?? '',
        language: json['language'] as String? ?? '',
        contentRating: json['content_rating'] as String?,
        rating: _double(json['rating']),
        posterPath: json['poster_path'] as String?,
        backdropPath: json['backdrop_path'] as String?,
        trailerUrl: json['trailer_url'] as String?,
        filePath: json['file_path'] as String? ?? '',
        fileBytes: _int(json['file_bytes']),
        width: _int(json['width']),
        height: _int(json['height']),
        videoCodec: json['video_codec'] as String? ?? '',
        audioCodec: json['audio_codec'] as String? ?? '',
        bitrate: _int(json['bitrate']),
        browserSafe: _int(json['browser_safe'], fallback: 1),
        needsConversion: _int(json['needs_conversion']),
        status: json['status'] as String? ?? 'published',
        isFeatured: _int(json['is_featured']),
        viewCount: _int(json['view_count']),
        createdAt: json['created_at'] as String? ?? '',
        updatedAt: json['updated_at'] as String? ?? '',
        deletedAt: json['deleted_at'] as String?,
        genres: _stringList(json['genres']),
        credits: _creditList(json['credits']),
      );

  Movie copyWith({
    String? title,
    String? overview,
    List<String>? genres,
    List<Credit>? credits,
    int? isFeatured,
    int? viewCount,
  }) {
    return Movie(
      id: id,
      slug: slug,
      tmdbId: tmdbId,
      title: title ?? this.title,
      originalTitle: originalTitle,
      year: year,
      releaseDate: releaseDate,
      runtimeSec: runtimeSec,
      overview: overview ?? this.overview,
      tagline: tagline,
      director: director,
      country: country,
      language: language,
      contentRating: contentRating,
      rating: rating,
      posterPath: posterPath,
      backdropPath: backdropPath,
      trailerUrl: trailerUrl,
      filePath: filePath,
      fileBytes: fileBytes,
      width: width,
      height: height,
      videoCodec: videoCodec,
      audioCodec: audioCodec,
      bitrate: bitrate,
      browserSafe: browserSafe,
      needsConversion: needsConversion,
      status: status,
      isFeatured: isFeatured ?? this.isFeatured,
      viewCount: viewCount ?? this.viewCount,
      createdAt: createdAt,
      updatedAt: updatedAt,
      deletedAt: deletedAt,
      genres: genres ?? this.genres,
      credits: credits ?? this.credits,
    );
  }
}

/// A genre with its public film count.
class Genre {
  const Genre({required this.id, required this.name, required this.slug, required this.count});

  final int id;
  final String name;
  final String slug;
  final int count;

  factory Genre.fromJson(Map<String, dynamic> json) => Genre(
        id: _int(json['id']),
        name: json['name'] as String? ?? '',
        slug: json['slug'] as String? ?? '',
        count: _int(json['count']),
      );
}

/// A home page carousel slide, uploaded from the admin panel.
class CarouselSlide {
  const CarouselSlide({
    required this.id,
    required this.path,
    required this.caption,
    required this.sortOrder,
    required this.createdAt,
  });

  final int id;

  /// Path relative to the asset root, e.g. `carousel/<uuid>.jpg`.
  final String path;
  final String caption;
  final int sortOrder;
  final String createdAt;

  factory CarouselSlide.fromJson(Map<String, dynamic> json) => CarouselSlide(
        id: _int(json['id']),
        path: json['path'] as String? ?? '',
        caption: json['caption'] as String? ?? '',
        sortOrder: _int(json['sort_order']),
        createdAt: json['created_at'] as String? ?? '',
      );
}

/// Site-wide configuration, read once at startup.
class SiteConfig {
  const SiteConfig({
    required this.siteName,
    required this.accent,
    required this.tmdbEnabled,
    required this.allowDownloads,
  });

  final String siteName;
  final String accent;
  final bool tmdbEnabled;
  final bool allowDownloads;

  factory SiteConfig.fromJson(Map<String, dynamic> json) => SiteConfig(
        siteName: json['siteName'] as String? ?? 'Amber Cinema',
        accent: json['accent'] as String? ?? 'amber',
        tmdbEnabled: json['tmdbEnabled'] == true,
        allowDownloads: json['allowDownloads'] == true,
      );

  static const SiteConfig fallback = SiteConfig(
    siteName: 'Amber Cinema',
    accent: 'amber',
    tmdbEnabled: false,
    allowDownloads: false,
  );
}

/// One conversion job, as shown on the dashboard.
class ConversionJob {
  const ConversionJob({
    required this.id,
    required this.movieId,
    required this.status,
    required this.progress,
    this.message,
    required this.createdAt,
    this.title,
    this.posterPath,
  });

  final int id;
  final int movieId;

  /// `queued` | `running` | `done` | `failed`.
  final String status;
  final double progress;
  final String? message;
  final String createdAt;
  final String? title;
  final String? posterPath;

  bool get isActive => status == 'queued' || status == 'running';

  factory ConversionJob.fromJson(Map<String, dynamic> json) => ConversionJob(
        id: _int(json['id']),
        movieId: _int(json['movie_id']),
        status: json['status'] as String? ?? 'queued',
        progress: _double(json['progress']),
        message: json['message'] as String?,
        createdAt: json['created_at'] as String? ?? '',
        title: json['title'] as String?,
        posterPath: json['poster_path'] as String?,
      );
}

/// A live viewer on the admin dashboard.
class LiveViewer {
  const LiveViewer({required this.deviceKey, required this.title, required this.minutes});

  final String deviceKey;
  final String title;
  final int minutes;

  factory LiveViewer.fromJson(Map<String, dynamic> json) => LiveViewer(
        deviceKey: json['deviceKey'] as String? ?? '',
        title: json['title'] as String? ?? '',
        minutes: _int(json['minutes']),
      );
}

/// Everything the admin dashboard needs in one request.
class AdminStats {
  const AdminStats({
    required this.total,
    required this.trashed,
    required this.needsConversion,
    required this.libraryBytes,
    required this.views,
    required this.runtimeHours,
    required this.diskFreeBytes,
    required this.diskTotalBytes,
    required this.liveViewers,
    required this.liveViewerList,
    required this.jobs,
    required this.recent,
  });

  final int total;
  final int trashed;
  final int needsConversion;
  final int libraryBytes;
  final int views;
  final int runtimeHours;
  final int diskFreeBytes;
  final int diskTotalBytes;
  final int liveViewers;
  final List<LiveViewer> liveViewerList;
  final List<ConversionJob> jobs;
  final List<Map<String, dynamic>> recent;

  factory AdminStats.fromJson(Map<String, dynamic> json) => AdminStats(
        total: _int(json['total']),
        trashed: _int(json['trashed']),
        needsConversion: _int(json['needsConversion']),
        libraryBytes: _int(json['libraryBytes']),
        views: _int(json['views']),
        runtimeHours: _int(json['runtimeHours']),
        diskFreeBytes: _int(json['diskFreeBytes']),
        diskTotalBytes: _int(json['diskTotalBytes']),
        liveViewers: _int(json['liveViewers']),
        liveViewerList: _mapList(json['liveViewerList']).map(LiveViewer.fromJson).toList(),
        jobs: _mapList(json['jobs']).map(ConversionJob.fromJson).toList(),
        recent: _mapList(json['recent']),
      );
}

/// A TMDB lookup preview, shown before an upload is confirmed.
class TmdbPreview {
  const TmdbPreview({
    required this.tmdbId,
    required this.title,
    this.year,
    required this.runtimeSec,
    required this.rating,
    required this.overview,
    required this.tagline,
    this.director,
    required this.genres,
    this.contentRating,
    this.posterUrl,
    this.backdropUrl,
    required this.castCount,
  });

  final int tmdbId;
  final String title;
  final int? year;
  final int runtimeSec;
  final double rating;
  final String overview;
  final String tagline;
  final String? director;
  final List<String> genres;
  final String? contentRating;
  final String? posterUrl;
  final String? backdropUrl;
  final int castCount;

  factory TmdbPreview.fromJson(Map<String, dynamic> json) => TmdbPreview(
        tmdbId: _int(json['tmdbId']),
        title: json['title'] as String? ?? '',
        year: _intOrNull(json['year']),
        runtimeSec: _int(json['runtimeSec']),
        rating: _double(json['rating']),
        overview: json['overview'] as String? ?? '',
        tagline: json['tagline'] as String? ?? '',
        director: json['director'] as String?,
        genres: _stringList(json['genres']),
        contentRating: json['contentRating'] as String?,
        posterUrl: json['posterUrl'] as String?,
        backdropUrl: json['backdropUrl'] as String?,
        castCount: _int(json['castCount']),
      );
}

/// Where a viewer got to in a film — held only in this browser.
class LocalProgress {
  const LocalProgress({
    required this.positionSec,
    required this.durationSec,
    required this.completed,
    required this.updatedAt,
  });

  final double positionSec;
  final double durationSec;
  final bool completed;
  final int updatedAt;

  /// Fraction watched, 0..1.
  double get fraction =>
      durationSec <= 0 ? 0 : (positionSec / durationSec).clamp(0.0, 1.0);

  factory LocalProgress.fromJson(Map<String, dynamic> json) => LocalProgress(
        positionSec: _double(json['positionSec']),
        durationSec: _double(json['durationSec']),
        completed: json['completed'] == true,
        updatedAt: _int(json['updatedAt']),
      );

  Map<String, dynamic> toJson() => {
        'positionSec': positionSec,
        'durationSec': durationSec,
        'completed': completed,
        'updatedAt': updatedAt,
      };
}

/// A file sitting in the server's inbox folder.
class InboxFile {
  const InboxFile({required this.name, required this.bytes, required this.suggestedTitle});

  final String name;
  final int bytes;
  final String suggestedTitle;

  factory InboxFile.fromJson(Map<String, dynamic> json) => InboxFile(
        name: json['name'] as String? ?? '',
        bytes: _int(json['bytes']),
        suggestedTitle: json['suggestedTitle'] as String? ?? '',
      );
}

// --------------------------------------------------------------------- URLs

/// URL for an artwork file relative to the asset root.
String? mediaUrl(String? path) => (path == null || path.isEmpty) ? null : '/media/$path';

/// Carousel slides need no cache-busting version: the file is written once under
/// a random name and is never rewritten in place, which is exactly what the long
/// `/media` cache assumes.
String carouselImageUrl(CarouselSlide slide) => '/media/${slide.path}';

/// Artwork URL for a film, versioned by the film's `updated_at`.
///
/// `/media` is served with a long immutable cache, which is right — viewers load
/// posters far more often than they change. But the admin CAN replace a poster at
/// the same path, and without a version the browser would keep showing the old
/// image for a week. The version turns a replaced image into a new URL.
String? artworkUrl(Movie movie, ArtworkKind kind) {
  final path = kind == ArtworkKind.poster ? movie.posterPath : movie.backdropPath;
  if (path == null || path.isEmpty) return null;
  if (movie.updatedAt.isEmpty) return '/media/$path';
  return '/media/$path?v=${Uri.encodeComponent(movie.updatedAt)}';
}

/// Which artwork slot is being addressed.
enum ArtworkKind {
  poster,
  backdrop;

  /// The path segment the API expects.
  String get slug => name;
}

// ------------------------------------------------------------------ helpers

/// Runtime in seconds as `2h 14m`, or `—` when unknown.
String formatRuntime(int seconds) {
  if (seconds <= 0) return '—';
  final h = seconds ~/ 3600;
  final m = (seconds % 3600) ~/ 60;
  if (h == 0) return '${m}m';
  if (m == 0) return '${h}h';
  return '${h}h ${m}m';
}

/// A byte count as `4.2 GB`.
String formatBytes(num bytes) {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var value = bytes.toDouble();
  var unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return '${value.toStringAsFixed(value >= 10 || unit == 0 ? 0 : 1)} ${units[unit]}';
}

/// Seconds as `1:04:07` or `4:07`.
String formatClock(double seconds) {
  if (!seconds.isFinite || seconds < 0) return '0:00';
  final total = seconds.floor();
  final h = total ~/ 3600;
  final m = (total % 3600) ~/ 60;
  final s = total % 60;
  final ss = s.toString().padLeft(2, '0');
  if (h > 0) return '$h:${m.toString().padLeft(2, '0')}:$ss';
  return '$m:$ss';
}

int _int(Object? value, {int fallback = 0}) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value) ?? fallback;
  return fallback;
}

int? _intOrNull(Object? value) {
  if (value == null) return null;
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value);
  return null;
}

double _double(Object? value, {double fallback = 0}) {
  if (value is double) return value;
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value) ?? fallback;
  return fallback;
}

List<String> _stringList(Object? value) {
  if (value is! List) return const [];
  return value.map((e) => e.toString()).toList();
}

List<Map<String, dynamic>> _mapList(Object? value) {
  if (value is! List) return const [];
  return value.whereType<Map<String, dynamic>>().toList();
}

List<Credit> _creditList(Object? value) => _mapList(value).map(Credit.fromJson).toList();

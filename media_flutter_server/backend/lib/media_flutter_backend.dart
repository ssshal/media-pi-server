/// Amber Cinema — pure-Dart backend.
///
/// This library is the public surface of the server package: everything the
/// entry point (`bin/server.dart`) and the tests need. Modules are importable
/// individually under `lib/src/` when a narrower dependency is wanted.
library;

export 'src/activity.dart';
export 'src/auth.dart';
export 'src/config.dart';
export 'src/db.dart';
export 'src/ffprobe.dart';
export 'src/http.dart';
export 'src/ingest.dart';
export 'src/paths.dart';
export 'src/tmdb.dart';
export 'routes/admin.dart';
export 'routes/public.dart';
export 'routes/stream.dart';

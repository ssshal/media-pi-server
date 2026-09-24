import 'dart:convert';

import 'package:shelf/shelf.dart';

import 'package:crypto/crypto.dart';

import 'config.dart';

/// Name of the signed admin session cookie. Kept identical to the original so a
/// browser that already holds one keeps working across the swap.
const String sessionCookieName = 'ac_admin';

/// 14 days, matching the original expiry.
const Duration sessionTtl = Duration(days: 14);

/// HMAC of [payload] under `SESSION_SECRET`, base64url encoded.
String _hmac(String payload) {
  final key = utf8.encode(AppConfig.instance.sessionSecret);
  final mac = Hmac(sha256, key).convert(utf8.encode(payload));
  return base64Url.encode(mac.bytes).replaceAll('=', '');
}

/// Builds a signed token of the form `admin.<expiry>.<signature>`.
String createSessionToken() {
  final payload =
      'admin.${DateTime.now().millisecondsSinceEpoch + sessionTtl.inMilliseconds}';
  return '$payload.${_hmac(payload)}';
}

/// Verifies a session token: correct shape, subject, expiry in the future, and
/// a signature that matches byte for byte.
///
/// The MAC covers `subject.expiry`, so a tampered expiry cannot be paired with
/// the old signature. The comparison itself is length-checked and then
/// constant-time, because a byte-by-byte early exit leaks the secret.
bool verifySessionToken(String? token) {
  if (token == null || token.isEmpty) return false;

  final parts = token.split('.');
  if (parts.length != 3) return false;

  final subject = parts[0];
  final expiry = parts[1];
  final signature = parts[2];
  if (subject != 'admin') return false;

  final expected = _hmac('$subject.$expiry');
  final a = utf8.encode(signature);
  final b = utf8.encode(expected);
  if (a.length != b.length) return false;

  // Not `==`: a content comparison that stops at the first differing byte is a
  // timing oracle for the secret.
  if (!_constantTimeEquals(a, b)) return false;

  final expiresAt = int.tryParse(expiry);
  return expiresAt != null && expiresAt > DateTime.now().millisecondsSinceEpoch;
}

/// Compares two byte lists without an early exit on the first differing byte.
///
/// Both arguments must already have the same length; callers check that first
/// because a differing length would itself be observable.
bool _constantTimeEquals(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}

/// Constant-time password comparison.
///
/// A naive `==` short-circuits on the first wrong character, which turns
/// password guessing into a timing oracle.
bool checkPassword(String supplied) {
  final a = utf8.encode(supplied);
  final b = utf8.encode(AppConfig.instance.adminPassword);
  if (a.length != b.length) return false;
  return _constantTimeEquals(a, b);
}

/// The `Set-Cookie` header value that installs a fresh session.
///
/// `HttpOnly` keeps it away from page scripts and `SameSite=Strict` is what
/// stands in for CSRF tokens on this single-owner LAN service.
String buildSessionCookie() {
  final maxAge = sessionTtl.inSeconds;
  return '$sessionCookieName=${createSessionToken()}; Path=/; HttpOnly; '
      'SameSite=Strict; Max-Age=$maxAge';
}

/// The `Set-Cookie` header value that clears the session.
String buildClearSessionCookie() =>
    '$sessionCookieName=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';

/// Reads a single cookie out of a raw `Cookie` request header.
///
/// Dart's `HttpHeaders` does not parse cookies for a `HttpRequest`, and shelf
/// gives us the raw header string, so it is parsed here — tolerating the extra
/// attributes browsers append (`$Path`, `$Domain`).
String? readCookie(String? cookieHeader, String name) {
  if (cookieHeader == null || cookieHeader.isEmpty) return null;

  for (final part in cookieHeader.split(';')) {
    final trimmed = part.trim();
    if (!trimmed.startsWith('$name=')) continue;
    final value = trimmed.substring(name.length + 1);
    return value.isEmpty ? null : value;
  }
  return null;
}

/// True when the request carries a valid admin session.
///
/// Takes a shelf [Request], not an `dart:io` `HttpRequest`: every route in this
/// service is a shelf handler, and shelf exposes headers as a plain map.
bool isAdmin(Request request) => verifySessionToken(
    readCookie(request.headers['cookie'], sessionCookieName));

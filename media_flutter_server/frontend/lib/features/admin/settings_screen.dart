import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// Site-wide settings: branding, the featured film, downloads and lite mode.
///
/// The accent is previewed live as it is picked — the whole point of a token
/// layer is that changing three colours re-skins every surface, and an admin
/// choosing a palette should see the result rather than imagine it. The preview
/// is local until Save, so leaving without saving leaves the server's value
/// untouched; the next `reload()` puts the real one back.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, required this.onNavigate});

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  /// How long "Saved" shows before the button resets.
  static const Duration _savedLinger = Duration(milliseconds: 2500);

  late final ApiClient _api = context.read<SiteProvider>().api;

  late final TextEditingController _siteName =
      TextEditingController(text: context.read<SiteProvider>().config.siteName);

  late String _accent = context.read<SiteProvider>().accent;
  late bool _allowDownloads = context.read<SiteProvider>().config.allowDownloads;

  /// `null` means no featured film.
  int? _featuredId;

  /// Only needed for the picker; the public film list would do, but the admin
  /// list is the one that includes drafts, and a draft can be featured.
  List<Movie>? _movies;

  bool _loading = true;
  bool _saving = false;
  bool _saved = false;
  String? _error;
  Timer? _savedTimer;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _savedTimer?.cancel();
    _siteName.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final settings = await _api.adminSettings();
      final movies = await _api.adminMovies();

      if (!mounted) return;

      final name = settings['site_name'];
      final accent = settings['accent'];
      final downloads = settings['allow_downloads'];
      final featured = int.tryParse(settings['featured_movie_id'] ?? '');

      setState(() {
        if (name != null && name.isNotEmpty) _siteName.text = name;
        if (accent != null && accent.isNotEmpty) _accent = accent;
        if (downloads != null) _allowDownloads = downloads == 'true';
        // A featured id that no longer points at a film would crash the
        // dropdown, which asserts when its value is not among its items.
        _featuredId = movies.any((m) => m.id == featured) ? featured : null;
        _movies = movies;
        _loading = false;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _loading = false;
        _error = err.message;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = 'Could not read the current settings.';
        });
      }
    }
  }

  /// Writes every setting and re-reads the public config.
  ///
  /// `reload()` matters: the site name and the accent are served by
  /// `/api/config`, which the whole app reads, so without it the admin's own
  /// header would keep showing the old branding.
  Future<void> _save() async {
    if (_saving) return;

    final site = context.read<SiteProvider>();

    _savedTimer?.cancel();
    setState(() {
      _saving = true;
      _saved = false;
      _error = null;
    });

    final patch = <String, String>{
      'site_name': _siteName.text.trim(),
      'accent': _accent,
      'allow_downloads': _allowDownloads ? 'true' : 'false',
      // An empty string is how the server clears this one: it stores settings
      // as text and treats a missing key as "leave it alone".
      'featured_movie_id': _featuredId == null ? '' : '$_featuredId',
    };

    try {
      await _api.adminSaveSettings(patch);
      await site.reload();
      if (!mounted) return;
      setState(() {
        _saving = false;
        _saved = true;
      });
      _savedTimer = Timer(_savedLinger, () {
        if (mounted) setState(() => _saved = false);
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _saving = false;
        _error = err.message;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = 'Saving failed. The server did not accept the change.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final site = context.watch<SiteProvider>();

    if (_error != null && _movies == null) {
      return ErrorState(
        message: _error!,
        onRetry: () => unawaited(_load()),
        hint: 'GET /api/admin/settings',
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        Glass(
          padding: const EdgeInsets.all(Gap.xl),
          sheen: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              const SectionHeading(
                title: 'Appearance',
                subtitle: 'The accent colour is applied across the whole site, for every viewer.',
              ),
              Gap.hLg,
              Text(
                'ACCENT',
                style: TextStyle(
                  fontFamily: Typo.mono,
                  fontSize: 10,
                  letterSpacing: 1.4,
                  color: t.inkFaint,
                ),
              ),
              Gap.hSm,
              Wrap(
                spacing: Gap.md,
                runSpacing: Gap.md,
                children: [
                  for (final name in DesignTokens.presetNames)
                    _AccentSwatch(
                      name: name,
                      selected: _accent == name,
                      onTap: () {
                        // Local preview only; nothing is written until Save.
                        setState(() => _accent = name);
                        site.applyAccent(name);
                      },
                    ),
                ],
              ),
              Gap.hXl,
              GlassTextField(
                controller: _siteName,
                label: 'Site name',
                hint: 'Amber Cinema',
                enabled: !_saving,
              ),
              Gap.hXl,
              _SettingRow(
                title: 'Downloads',
                description: _allowDownloads
                    ? 'Viewers can download the original file of any published film.'
                    : 'Streaming only. Originals stay on the server.',
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _Pill(
                      label: 'Streaming only',
                      selected: !_allowDownloads,
                      onTap: () => setState(() => _allowDownloads = false),
                    ),
                    Gap.wSm,
                    _Pill(
                      label: 'Allow downloads',
                      selected: _allowDownloads,
                      onTap: () => setState(() => _allowDownloads = true),
                    ),
                  ],
                ),
              ),
              Gap.hXl,
              Text(
                'FEATURED FILM',
                style: TextStyle(
                  fontFamily: Typo.mono,
                  fontSize: 10,
                  letterSpacing: 1.4,
                  color: t.inkFaint,
                ),
              ),
              Gap.hXs,
              Text(
                'The film the home page hero promotes. Any film can be featured; only this setting '
                'decides which one is.',
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 11,
                  height: 1.5,
                  color: t.inkFaint,
                ),
              ),
              Gap.hSm,
              if (_loading && _movies == null)
                const Skeleton(height: 44)
              else
                _FeaturedPicker(
                  movies: _movies ?? const [],
                  value: _featuredId,
                  enabled: !_saving,
                  onChanged: (value) => setState(() => _featuredId = value),
                ),
              if (_error != null) ...[
                Gap.hLg,
                Text(
                  _error!,
                  style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.danger),
                ),
              ],
              Gap.hXl,
              Align(
                alignment: Alignment.centerLeft,
                child: AccentButton(
                  label: _saved ? 'Saved' : 'Save settings',
                  icon: _saved ? Icons.check : Icons.save_outlined,
                  loading: _saving,
                  onPressed: _saving ? null : () => unawaited(_save()),
                ),
              ),
            ],
          ),
        ),
        Gap.hLg,
        Glass(
          padding: const EdgeInsets.all(Gap.xl),
          sheen: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              const SectionHeading(
                title: 'This device',
                subtitle: 'Preferences that live in this browser, not on the server.',
              ),
              Gap.hLg,
              _SettingRow(
                title: 'Lite mode',
                description: 'Turns off backdrop blur, the aurora and most animation. Worth '
                    'enabling on a low-powered device — a phone, a TV stick, an old laptop — where '
                    'the glass costs more than it is worth.',
                child: _Pill(
                  label: site.lite ? 'On' : 'Off',
                  selected: site.lite,
                  icon: site.lite ? Icons.bolt : Icons.bolt_outlined,
                  onTap: () => site.setLite(!site.lite),
                ),
              ),
            ],
          ),
        ),
        Gap.hLg,
        Glass(
          padding: const EdgeInsets.all(Gap.xl),
          sheen: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              const SectionHeading(title: 'Metadata'),
              Gap.hLg,
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    margin: const EdgeInsets.only(top: 4),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: site.config.tmdbEnabled ? t.success : t.inkFaint,
                    ),
                  ),
                  Gap.wMd,
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'TMDB auto-fill is ${site.config.tmdbEnabled ? 'enabled' : 'disabled'}',
                          style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                        ),
                        Gap.hXs,
                        Text(
                          site.config.tmdbEnabled
                              ? 'Enter a TMDB id while uploading and the poster, synopsis, genres '
                                  'and cast are fetched automatically. This is read-only here: it '
                                  'depends on the server environment.'
                              : 'Set TMDB_API_KEY in your .env and restart the container to enable '
                                  'automatic metadata and cast. This is read-only here — it depends '
                                  'on the server environment, not on a database setting.',
                          style: TextStyle(
                            fontFamily: Typo.sans,
                            fontSize: 12,
                            height: 1.55,
                            color: t.inkDim,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        Gap.hLg,
        Glass(
          padding: const EdgeInsets.all(Gap.xl),
          sheen: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              const SectionHeading(title: 'Security & deployment'),
              Gap.hLg,
              Container(
                padding: const EdgeInsets.all(Gap.lg),
                decoration: BoxDecoration(
                  color: t.warn.withValues(alpha: 0.10),
                  borderRadius: Radii.cardRadius,
                  border: Border.all(color: t.warn.withValues(alpha: 0.25)),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Icon(Icons.info_outline, size: 16, color: t.warn),
                    ),
                    Gap.wMd,
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            'The admin password lives in the environment, not the database.',
                            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.warn),
                          ),
                          Gap.hSm,
                          Text(
                            'Change ADMIN_PASSWORD and SESSION_SECRET in your .env file, then '
                            'restart the container:',
                            style: TextStyle(
                              fontFamily: Typo.sans,
                              fontSize: 12,
                              height: 1.55,
                              color: t.inkDim,
                            ),
                          ),
                          Gap.hSm,
                          Text(
                            'docker compose up -d --force-recreate',
                            style: TextStyle(
                              fontFamily: Typo.mono,
                              fontSize: 11,
                              color: t.accent,
                            ),
                          ),
                          Gap.hSm,
                          Text(
                            'Public viewers never authenticate. Only this admin area is protected, '
                            'and it is reachable from the local network — do not expose it to the '
                            'internet.',
                            style: TextStyle(
                              fontFamily: Typo.sans,
                              fontSize: 12,
                              height: 1.55,
                              color: t.inkDim,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

/// One accent preset, drawn as the gradient it will apply.
class _AccentSwatch extends StatelessWidget {
  const _AccentSwatch({
    required this.name,
    required this.selected,
    required this.onTap,
  });

  final String name;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final preset = DesignTokens.preset(name);

    return Material(
      color: selected ? t.accent.withValues(alpha: 0.10) : Colors.transparent,
      borderRadius: Radii.cardRadius,
      child: InkWell(
        onTap: onTap,
        borderRadius: Radii.cardRadius,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.md),
          decoration: BoxDecoration(
            borderRadius: Radii.cardRadius,
            border: Border.all(color: selected ? t.accent.withValues(alpha: 0.6) : t.stroke),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [preset.a, preset.a2],
                  ),
                ),
              ),
              Gap.wMd,
              Text(
                // Capitalised for display only; the stored value is lowercase.
                '${name[0].toUpperCase()}${name.substring(1)}',
                style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
              ),
              if (selected) ...[
                Gap.wSm,
                Icon(Icons.check, size: 14, color: t.accent),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// The featured-film dropdown.
class _FeaturedPicker extends StatelessWidget {
  const _FeaturedPicker({
    required this.movies,
    required this.value,
    required this.enabled,
    required this.onChanged,
  });

  final List<Movie> movies;
  final int? value;
  final bool enabled;
  final ValueChanged<int?> onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Gap.lg),
      decoration: BoxDecoration(
        borderRadius: Radii.controlRadius,
        border: Border.all(color: t.stroke),
        color: t.glass,
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<int?>(
          value: value,
          isExpanded: true,
          onChanged: enabled ? onChanged : null,
          dropdownColor: t.void3,
          borderRadius: Radii.controlRadius,
          icon: Icon(Icons.expand_more, size: 18, color: t.inkDim),
          style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
          items: [
            DropdownMenuItem<int?>(
              value: null,
              child: Text(
                movies.isEmpty ? 'No films in the library yet' : 'None — no featured film',
                style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
              ),
            ),
            for (final movie in movies)
              DropdownMenuItem<int?>(
                value: movie.id,
                child: Text(
                  '${movie.title}${movie.year == null ? '' : ' (${movie.year})'}'
                  '${movie.isPublished ? '' : ' — draft'}',
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// A labelled setting with an explanatory line and a control on the right.
class _SettingRow extends StatelessWidget {
  const _SettingRow({
    required this.title,
    required this.description,
    required this.child,
  });

  final String title;
  final String description;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return LayoutBuilder(
      builder: (context, constraints) {
        final text = Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              title,
              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
            ),
            Gap.hXs,
            Text(
              description,
              style: TextStyle(
                fontFamily: Typo.sans,
                fontSize: 11,
                height: 1.5,
                color: t.inkFaint,
              ),
            ),
          ],
        );

        if (constraints.maxWidth < 620) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [text, Gap.hMd, child],
          );
        }

        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: text),
            Gap.wXl,
            child,
          ],
        );
      },
    );
  }
}

/// A selectable pill.
class _Pill extends StatelessWidget {
  const _Pill({
    required this.label,
    required this.selected,
    required this.onTap,
    this.icon,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Material(
      color: selected ? t.accent.withValues(alpha: 0.15) : t.glass,
      borderRadius: Radii.chipRadius,
      child: InkWell(
        onTap: onTap,
        borderRadius: Radii.chipRadius,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.md),
          decoration: BoxDecoration(
            borderRadius: Radii.chipRadius,
            border: Border.all(color: selected ? t.accent.withValues(alpha: 0.5) : t.stroke),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                Icon(icon, size: 14, color: selected ? t.accent : t.inkDim),
                Gap.wSm,
              ],
              Text(
                label,
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 12,
                  color: selected ? t.accent : t.inkDim,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

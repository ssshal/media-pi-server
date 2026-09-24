import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import '../../widgets/movie_grid.dart';

/// How many films a page of the grid holds.
///
/// 40 is also the server's own default, and its ceiling is 100. Kept below the
/// ceiling deliberately: on a Pi, 100 films means 100 poster requests starting at
/// once, and the grid only ever needs the next two rows.
const int _pageSize = 40;

/// How long typing pauses before the search is sent.
const Duration _searchDebounce = Duration(milliseconds: 350);

/// How far from the bottom the next page starts loading.
const double _loadMoreThreshold = 700;

/// The gutters `MovieGrid` applies to itself.
///
/// Mirrored here so the heading, the filter panel and the paging footer line up
/// with the posters between them.
double _gutterFor(double width) => width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40);

/// The sort keys the API accepts, with the labels the original used.
const List<({String key, String label})> _sorts = [
  (key: 'recent', label: 'Recently added'),
  (key: 'title', label: 'A–Z'),
  (key: 'year', label: 'Newest'),
  (key: 'rating', label: 'Top rated'),
  (key: 'popular', label: 'Most watched'),
];

/// The browse page: search, filters and the whole library.
///
/// Every filter lives in the URL rather than in local state alone. That was a
/// deliberate property of the original — a filtered view could be bookmarked,
/// shared over the LAN, or reloaded without losing the filter — and it is why
/// this screen is handed an `onQueryChanged` callback: it pushes the query back to
/// whoever owns navigation and mirrors whatever comes back in.
class BrowseScreen extends StatefulWidget {
  /// Creates the browse screen.
  const BrowseScreen({
    super.key,
    required this.onNavigate,
    this.initialQ,
    this.initialGenre,
    this.initialYear,
    this.initialSort,
    this.onQueryChanged,
  });

  /// Receives an app location, e.g. `/movie/heat`.
  final void Function(String location) onNavigate;

  /// Initial free-text query, read from the route.
  final String? initialQ;

  /// Initial genre slug, read from the route.
  final String? initialGenre;

  /// Initial release year, read from the route.
  final int? initialYear;

  /// Initial sort key, read from the route.
  final String? initialSort;

  /// Called with the rebuilt location whenever a filter changes, so the URL stays
  /// the single source of truth for what is on screen.
  final void Function(String location)? onQueryChanged;

  @override
  State<BrowseScreen> createState() => _BrowseScreenState();
}

class _BrowseScreenState extends State<BrowseScreen> {
  final TextEditingController _search = TextEditingController();
  final ScrollController _scroll = ScrollController();

  Timer? _debounce;

  String _q = '';
  String _genre = '';
  int? _year;
  String _sort = 'recent';

  List<Genre> _genres = const [];

  /// Every year present in the library, newest first.
  List<int> _years = const [];

  /// Null while the first page of a new filter set is in flight.
  List<Movie>? _movies;

  int _total = 0;
  int _page = 0;
  bool _loadingMore = false;
  bool _exhausted = false;
  String? _error;

  /// Guards against the next page being requested twice while one is in flight:
  /// the scroll listener fires on every frame near the bottom.
  bool _inFlight = false;

  @override
  void initState() {
    super.initState();

    _applyRouteParams(
      q: widget.initialQ,
      genre: widget.initialGenre,
      year: widget.initialYear,
      sort: widget.initialSort,
    );

    _scroll.addListener(_onScroll);
    _search.addListener(_onSearchChanged);

    unawaited(_loadGenres());
    unawaited(_loadYears());
    unawaited(_reload());
  }

  @override
  void didUpdateWidget(covariant BrowseScreen oldWidget) {
    super.didUpdateWidget(oldWidget);

    // The route is the source of truth: a browser back button, a hand-edited URL
    // or a link from a genre chip elsewhere all arrive here as new parameters on
    // the same widget. Anything that differs from what this screen already holds
    // wins, and the grid reloads. Equal parameters mean this screen caused the
    // change itself — `_applyRouteParams` runs before `onQueryChanged` — so
    // reloading again would fire a duplicate request on every keystroke.
    final changed = _normalise(widget.initialQ) != _q ||
        _normalise(widget.initialGenre) != _genre ||
        widget.initialYear != _year ||
        _normaliseSort(widget.initialSort) != _sort;

    if (!changed) return;

    _applyRouteParams(
      q: widget.initialQ,
      genre: widget.initialGenre,
      year: widget.initialYear,
      sort: widget.initialSort,
    );
    unawaited(_reload());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _scroll.removeListener(_onScroll);
    _search.removeListener(_onSearchChanged);
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  static String _normalise(String? value) => (value ?? '').trim();

  static String _normaliseSort(String? value) {
    if (value == null || value.isEmpty) return 'recent';
    return _sorts.any((s) => s.key == value) ? value : 'recent';
  }

  /// Copies the route's parameters into local state.
  ///
  /// The search field's text is only overwritten when it actually differs, so a
  /// rebuild caused by an unrelated navigation does not move the caret under
  /// someone who is mid-word.
  void _applyRouteParams({
    String? q,
    String? genre,
    int? year,
    String? sort,
  }) {
    final nextQ = _normalise(q);
    _q = nextQ;
    _genre = _normalise(genre);
    _year = year;
    _sort = _normaliseSort(sort);

    if (_search.text != nextQ) {
      _search.value = TextEditingValue(
        text: nextQ,
        selection: TextSelection.collapsed(offset: nextQ.length),
      );
    }
  }

  /// The location that reproduces what is on screen.
  ///
  /// Defaults are omitted rather than written out, so the common case stays
  /// `/browse` and only a genuinely filtered view carries a query string.
  String _location() {
    final params = <String, String>{
      if (_q.isNotEmpty) 'q': _q,
      if (_genre.isNotEmpty) 'genre': _genre,
      if (_year != null) 'year': '$_year',
      if (_sort != 'recent') 'sort': _sort,
    };

    return Uri(
      path: '/browse',
      queryParameters: params.isEmpty ? null : params,
    ).toString();
  }

  void _pushQuery() => widget.onQueryChanged?.call(_location());

  // --------------------------------------------------------------- loading

  Future<void> _loadGenres() async {
    try {
      final genres = await context.read<SiteProvider>().api.genres();
      if (!mounted) return;
      setState(() => _genres = genres);
    } catch (_) {
      // The chips are a convenience: with the genre list missing, search, year
      // and sort all still work, so this stays quiet rather than erroring the page.
    }
  }

  /// Collects the years actually present in the library.
  ///
  /// There is no `/years` endpoint, and offering a year that returns nothing is
  /// worse than offering fewer years — so the list is derived by walking the
  /// library in descending-year order. The walk is capped at [_yearPageCap] pages:
  /// a library larger than that simply does not offer its very oldest years as a
  /// filter, which is a strictly smaller failure than a dropdown full of empty
  /// results.
  Future<void> _loadYears() async {
    const cap = 3;
    final api = context.read<SiteProvider>().api;
    final seen = <int>{};

    try {
      for (var page = 1; page <= cap; page++) {
        final result = await api.movies(sort: 'year', limit: 100, page: page);
        for (final movie in result.movies) {
          if (movie.year != null && movie.year! > 0) seen.add(movie.year!);
        }
        if (!mounted) return;
        if (result.movies.length < 100 || page * 100 >= result.total) break;
      }

      final years = seen.toList()..sort((a, b) => b.compareTo(a));
      if (!mounted) return;
      setState(() => _years = years);
    } catch (_) {
      // Same reasoning as the genre list: a missing year filter is a smaller
      // problem than a broken page.
    }
  }

  /// Loads page one for the current filters, clearing whatever was there.
  Future<void> _reload() async {
    final api = context.read<SiteProvider>().api;

    setState(() {
      _movies = null;
      _total = 0;
      _page = 0;
      _exhausted = false;
      _error = null;
    });

    try {
      final result = await api.movies(
        q: _q,
        genre: _genre,
        year: _year,
        sort: _sort,
        limit: _pageSize,
        page: 1,
      );
      if (!mounted) return;
      setState(() {
        _movies = result.movies;
        _total = result.total;
        _page = 1;
        _exhausted = result.movies.length >= result.total;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'The library could not be loaded.');
    }
  }

  /// Appends the next page.
  Future<void> _loadMore() async {
    final movies = _movies;
    if (_inFlight || _exhausted || _error != null || movies == null) return;

    _inFlight = true;
    setState(() => _loadingMore = true);

    try {
      final result = await context.read<SiteProvider>().api.movies(
            q: _q,
            genre: _genre,
            year: _year,
            sort: _sort,
            limit: _pageSize,
            page: _page + 1,
          );

      if (!mounted) return;
      setState(() {
        // A retry can overlap a slow attempt, so pages are merged by id rather
        // than trusted to arrive exactly once.
        final seen = movies.map((m) => m.id).toSet();
        _movies = [...movies, ...result.movies.where((m) => !seen.contains(m.id))];
        _total = result.total;
        _page = _page + 1;
        _exhausted = _movies!.length >= result.total;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'The next page could not be loaded.');
    } finally {
      _inFlight = false;
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  void _onScroll() {
    if (!_scroll.hasClients) return;
    final position = _scroll.position;
    if (position.pixels >= position.maxScrollExtent - _loadMoreThreshold) {
      unawaited(_loadMore());
    }
  }

  // --------------------------------------------------------------- filters

  /// Debounced search, driven off the controller itself.
  ///
  /// Listening to the controller rather than to an `onChanged` callback keeps the
  /// debounce correct even when the field's text is set programmatically — a URL
  /// change rewrites the text, and that path has to be distinguishable from
  /// typing. `_applyRouteParams` sets `_q` before it sets the text, so the
  /// listener's own guard (`text == _q`) turns that write into a no-op.
  void _onSearchChanged() {
    _debounce?.cancel();
    _debounce = Timer(_searchDebounce, () => _submitSearch(_search.text));
  }

  /// Sends the query immediately, skipping the debounce.
  void _submitSearch(String value) {
    _debounce?.cancel();
    if (value == _q) return;
    _q = value;
    _pushQuery();
    unawaited(_reload());
  }

  void _setGenre(String slug) {
    if (_genre == slug) return;
    setState(() => _genre = slug);
    _pushQuery();
    unawaited(_reload());
  }

  void _setYear(int? year) {
    if (_year == year) return;
    setState(() => _year = year);
    _pushQuery();
    unawaited(_reload());
  }

  void _setSort(String sort) {
    if (_sort == sort) return;
    setState(() => _sort = sort);
    _pushQuery();
    unawaited(_reload());
  }

  void _clearFilters() {
    _debounce?.cancel();
    setState(() {
      _q = '';
      _genre = '';
      _year = null;
    });
    _search.clear();
    _pushQuery();
    unawaited(_reload());
  }

  void _openMovie(Movie movie) => widget.onNavigate('/movie/${movie.slug}');

  // ------------------------------------------------------------------ build

  @override
  Widget build(BuildContext context) {
    final movies = _movies;
    final filtering = _q.isNotEmpty || _genre.isNotEmpty || _year != null;

    return LayoutBuilder(
      builder: (context, constraints) {
        // `MovieGrid` insets itself by this rule, so everything around it has to
        // use the same numbers — see `_gutterFor`.
        final gutter = _gutterFor(constraints.maxWidth);
        final pad = EdgeInsets.symmetric(horizontal: gutter);

        return ListView(
          controller: _scroll,
          padding: const EdgeInsets.only(top: Gap.xl, bottom: Gap.xxxl),
          children: [
            Padding(padding: pad, child: _header()),
            Gap.hLg,
            Padding(padding: pad, child: _filterPanel()),
            Gap.hXl,

            if (_error != null && movies == null)
              Padding(
                padding: pad,
                child: ErrorState(message: _error!, onRetry: () => unawaited(_reload())),
              )
            else if (movies == null)
              MovieGrid(movies: const [], onTap: _openMovie, loading: true)
            else if (movies.isEmpty)
              Padding(
                padding: pad,
                child: EmptyState(
                  icon: Icons.search,
                  title: 'Nothing matched',
                  message: _q.isNotEmpty
                      ? 'No films found for “$_q”. Try a different title, or clear the filters.'
                      : 'No films match these filters yet.',
                  action: filtering
                      ? AccentButton(
                          label: 'Clear filters',
                          icon: Icons.filter_alt_off_outlined,
                          variant: AccentButtonVariant.ghost,
                          onPressed: _clearFilters,
                        )
                      : null,
                ),
              )
            else
              MovieGrid(movies: movies, onTap: _openMovie, total: _total),

            if (movies != null && movies.isNotEmpty) ...[
              Gap.hXl,
              Padding(padding: pad, child: _footer(movies.length)),
            ],
          ],
        );
      },
    );
  }

  Widget _header() {
    final t = context.tokens;
    final movies = _movies;

    final String heading;
    if (_q.isNotEmpty) {
      heading = 'Results for “$_q”';
    } else if (_genre.isNotEmpty) {
      final match = _genres.where((g) => g.slug == _genre);
      heading = match.isEmpty ? 'Browse' : match.first.name;
    } else {
      heading = 'The collection';
    }

    final String count;
    if (movies == null) {
      count = 'Loading…';
    } else if (_year != null) {
      count = '${movies.length} of $_total from $_year';
    } else {
      count = '$_total ${_total == 1 ? 'film' : 'films'}';
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          heading,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontFamily: Typo.display, fontSize: 30, color: t.ink),
        ),
        Gap.hXs,
        Text(count, style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint)),
      ],
    );
  }

  /// Search, genres, year and sort in one panel.
  ///
  /// The original hid all of this behind a "Filters" toggle. It is always open
  /// here because the panel is also where the search field lives, and a search
  /// field behind a disclosure triangle is a search field nobody uses.
  Widget _filterPanel() {
    final t = context.tokens;

    return Glass(
      padding: const EdgeInsets.all(Gap.lg),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          GlassTextField(
            controller: _search,
            label: 'Search',
            hint: 'Title, or a word from the synopsis',
            prefixIcon: Icons.search,
            onSubmitted: _submitSearch,
          ),
          Gap.hLg,

          // Genres as chips rather than a dropdown: they are the filter people
          // actually reach for, and the counts make a sparse genre obvious before
          // it is selected.
          Text(
            'Genre',
            style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint, letterSpacing: 1.4),
          ),
          Gap.hSm,
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              _FilterChip(
                label: 'All genres',
                selected: _genre.isEmpty,
                onTap: () => _setGenre(''),
              ),
              for (final genre in _genres)
                _FilterChip(
                  label: genre.name,
                  trailing: '${genre.count}',
                  selected: _genre == genre.slug,
                  onTap: () => _setGenre(genre.slug),
                ),
            ],
          ),
          Gap.hLg,
          Divider(color: t.stroke, height: 1),
          Gap.hLg,

          Text(
            'Year',
            style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint, letterSpacing: 1.4),
          ),
          Gap.hSm,
          _YearDropdown(
            years: _years,
            value: _year,
            loading: _years.isEmpty,
            onChanged: _setYear,
          ),
          Gap.hLg,

          Text(
            'Sort',
            style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint, letterSpacing: 1.4),
          ),
          Gap.hSm,
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              for (final sort in _sorts)
                _FilterChip(
                  label: sort.label,
                  selected: _sort == sort.key,
                  onTap: () => _setSort(sort.key),
                ),
            ],
          ),
        ],
      ),
    );
  }

  /// The bottom of the grid: progress, an explicit next-page control, or the end.
  ///
  /// The manual control is not a fallback nobody sees. Infinite scroll alone has
  /// a real failure mode — a first page that does not fill the window never fires
  /// a scroll event — and a button is also the only path to the next page that a
  /// keyboard can reach.
  Widget _footer(int loaded) {
    final t = context.tokens;
    final remaining = (_total - loaded).clamp(0, _total);

    if (_error != null) {
      return Column(
        children: [
          Text(
            _error!,
            textAlign: TextAlign.center,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.danger),
          ),
          Gap.hMd,
          AccentButton(
            label: 'Try again',
            icon: Icons.refresh,
            variant: AccentButtonVariant.ghost,
            onPressed: () => unawaited(_loadMore()),
          ),
        ],
      );
    }

    if (_loadingMore) {
      return Center(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              width: 14,
              height: 14,
              child: CircularProgressIndicator(strokeWidth: 1.8, color: t.accent),
            ),
            Gap.wSm,
            Text(
              'Loading more films…',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
            ),
          ],
        ),
      );
    }

    if (_exhausted) {
      return Center(
        child: Text(
          'That is the whole collection — $_total ${_total == 1 ? 'film' : 'films'}.',
          style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
        ),
      );
    }

    return Column(
      children: [
        Text(
          '$remaining ${remaining == 1 ? 'film' : 'films'} still to come',
          style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
        ),
        Gap.hMd,
        AccentButton(
          label: 'Load more films',
          variant: AccentButtonVariant.ghost,
          icon: Icons.expand_more,
          onPressed: () => unawaited(_loadMore()),
        ),
      ],
    );
  }
}

/// A tappable filter pill.
///
/// Not [MetaChip]: that one is a display element with no tap target, and these
/// chips exist to be pressed.
class _FilterChip extends StatelessWidget {
  const _FilterChip({
    required this.label,
    required this.selected,
    required this.onTap,
    this.trailing,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  /// A trailing count, shown dimmed inside the chip.
  final String? trailing;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final foreground = selected ? t.accent : t.inkDim;

    return Material(
      color: selected ? t.accent.withValues(alpha: 0.18) : t.glass,
      borderRadius: Radii.chipRadius,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: Gap.md, vertical: 7),
          decoration: BoxDecoration(
            borderRadius: Radii.chipRadius,
            border: Border.all(color: selected ? t.accent.withValues(alpha: 0.45) : t.stroke),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                label,
                style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: foreground),
              ),
              if (trailing != null) ...[
                Gap.wXs,
                Text(
                  trailing!,
                  style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// The year filter.
///
/// A dropdown rather than a second row of chips: years are long, there are many of
/// them, and the row of chips above already fills the panel.
class _YearDropdown extends StatelessWidget {
  const _YearDropdown({
    required this.years,
    required this.value,
    required this.loading,
    required this.onChanged,
  });

  final List<int> years;
  final int? value;
  final bool loading;
  final void Function(int? year) onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    // A year that is in the URL but not in the loaded list — an old film outside
    // the scan — is still offered, or the dropdown would silently drop a filter
    // the viewer can see in the address bar.
    final options = <int?>[null, ...years, if (value != null && !years.contains(value)) value];

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Gap.md),
      decoration: BoxDecoration(
        color: t.glass,
        borderRadius: Radii.controlRadius,
        border: Border.all(color: t.stroke),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<int?>(
          value: value,
          isExpanded: true,
          dropdownColor: t.void2,
          borderRadius: Radii.controlRadius,
          icon: Icon(Icons.expand_more, size: 18, color: t.inkDim),
          style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
          hint: Text(
            loading ? 'Loading years…' : 'Any year',
            style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
          ),
          onChanged: onChanged,
          items: [
            for (final year in options)
              DropdownMenuItem<int?>(
                value: year,
                child: Text(
                  year == null ? 'Any year' : '$year',
                  style: TextStyle(
                    fontFamily: year == null ? Typo.sans : Typo.mono,
                    fontSize: 13,
                    color: year == null ? t.inkDim : t.ink,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import 'artwork_panel.dart' show pickFileBytes;

/// Manage the pictures shown in the home page carousel.
///
/// This is the whole of that feature's controls: upload, caption, order, delete.
/// The server re-encodes every upload to a fixed 1920×1080 frame, so a photo
/// from a phone and a screenshot both end up the same shape on the home page
/// instead of the layout shifting with whatever was uploaded.
///
/// Order is persisted as a whole list rather than as a per-slide index. With a
/// handful of slides a single request is simpler and cannot leave two slides
/// claiming the same position.
class CarouselScreen extends StatefulWidget {
  const CarouselScreen({super.key, required this.onNavigate});

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<CarouselScreen> createState() => _CarouselScreenState();
}

class _CarouselScreenState extends State<CarouselScreen> {
  late final ApiClient _api = context.read<SiteProvider>().api;

  /// `null` until the first load answers.
  List<CarouselSlide>? _slides = const [];

  bool _busy = false;
  String? _progress;

  String? _note;
  bool _noteOk = true;

  /// The caption applied to the next upload.
  final TextEditingController _caption = TextEditingController();

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _caption.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final slides = await _api.adminCarousel();
      if (!mounted) return;
      setState(() => _slides = slides);
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _note = err.message;
        _noteOk = false;
        _slides = const [];
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'Could not load the carousel.';
          _noteOk = false;
          _slides = const [];
        });
      }
    }
  }

  /// Picks one image and uploads it.
  ///
  /// One at a time on purpose: each upload is decoded and re-encoded by the
  /// server, and firing six of those at a Pi at once is how the admin's own
  /// requests start timing out.
  Future<void> _upload() async {
    final picked = await pickFileBytes();
    if (picked == null || !mounted) return;

    setState(() {
      _busy = true;
      _progress = 'Uploading ${picked.name}…';
      _note = null;
    });

    try {
      final slide = await _api.adminUploadSlide(picked.bytes, caption: _caption.text.trim());
      if (!mounted) return;
      _caption.clear();
      setState(() {
        _note = 'Slide added${slide.caption.isEmpty ? '.' : ' with the caption “${slide.caption}”.'}';
        _noteOk = true;
      });
      await _load();
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _note = '${picked.name}: ${err.message}';
        _noteOk = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = '${picked.name}: the upload failed.';
          _noteOk = false;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _progress = null;
        });
      }
    }
  }

  /// Persists a new running order for the whole carousel.
  ///
  /// The list is reordered locally first — dragging has to feel immediate — and
  /// rolled back from the server if the write fails, so the admin is never left
  /// looking at an order the server does not have.
  Future<void> _reorder(int oldIndex, int newIndex) async {
    final slides = _slides;
    if (slides == null) return;

    // ReorderableListView reports the destination as an insertion point in the
    // *original* list, so a downward move is one too far.
    final target = newIndex > oldIndex ? newIndex - 1 : newIndex;
    if (target == oldIndex) return;

    final next = [...slides];
    final moved = next.removeAt(oldIndex);
    next.insert(target, moved);

    setState(() {
      _slides = next;
      _note = null;
    });

    try {
      await _api.adminReorderSlides([for (final slide in next) slide.id]);
      if (mounted) {
        setState(() {
          _note = 'Order saved.';
          _noteOk = true;
        });
      }
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() {
        _note = err.message;
        _noteOk = false;
      });
      await _load();
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'The new order was not saved.';
          _noteOk = false;
        });
      }
      await _load();
    }
  }

  /// Saves an edited caption.
  Future<void> _saveCaption(CarouselSlide slide, String caption) async {
    final trimmed = caption.trim();
    if (trimmed == slide.caption) return;

    setState(() => _note = null);

    try {
      final updated = await _api.adminUpdateSlide(slide.id, caption: trimmed);
      if (!mounted) return;
      setState(() {
        _slides = [
          for (final existing in _slides ?? const <CarouselSlide>[])
            if (existing.id == updated.id) updated else existing,
        ];
        _note = 'Caption saved.';
        _noteOk = true;
      });
    } on ApiError catch (err) {
      if (mounted) {
        setState(() {
          _note = err.message;
          _noteOk = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'Could not save that caption.';
          _noteOk = false;
        });
      }
    }
  }

  Future<void> _delete(CarouselSlide slide) async {
    final ok = await ConfirmDialog.show(
      context,
      title: 'Delete this slide?',
      message: 'The slide is removed from the home page and its image file is deleted from the '
          'server. Nothing else uses that file, but the picture cannot be recovered from here.',
      confirmLabel: 'Delete slide',
      destructive: true,
    );
    if (!ok || !mounted) return;

    setState(() {
      _busy = true;
      _note = null;
    });

    try {
      await _api.adminDeleteSlide(slide.id);
      if (!mounted) return;
      setState(() {
        _slides = [
          for (final existing in _slides ?? const <CarouselSlide>[])
            if (existing.id != slide.id) existing,
        ];
        _note = 'Slide deleted.';
        _noteOk = true;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _note = err.message;
        _noteOk = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'The slide was not deleted.';
          _noteOk = false;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final slides = _slides;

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
                title: 'Home carousel',
                subtitle: 'The first thing on the home page. Anything uploaded is cropped to a '
                    '16:9 frame at 1920×1080, so photos of any shape fit — but a wide, well-lit '
                    'image works best. With no slides at all, the home page falls back to a plain '
                    'title banner.',
              ),
              Gap.hLg,
              InkWell(
                onTap: _busy ? null : () => unawaited(_upload()),
                borderRadius: Radii.cardRadius,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: Gap.xl, vertical: Gap.xl),
                  decoration: BoxDecoration(
                    borderRadius: Radii.cardRadius,
                    border: Border.all(color: _busy ? t.accent.withValues(alpha: 0.5) : t.stroke),
                    color: _busy ? t.accent.withValues(alpha: 0.06) : null,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_busy)
                        SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(strokeWidth: 2, color: t.accent),
                        )
                      else
                        Icon(Icons.cloud_upload_outlined, size: 24, color: t.accent),
                      Gap.hMd,
                      Text(
                        _progress ?? 'Choose an image to add a slide',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                      ),
                      Gap.hXs,
                      Text(
                        'JPEG · PNG · WEBP',
                        style: TextStyle(
                          fontFamily: Typo.mono,
                          fontSize: 10,
                          letterSpacing: 1.4,
                          color: t.inkFaint,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Gap.hLg,
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: GlassTextField(
                      controller: _caption,
                      label: 'Caption for the next upload',
                      hint: 'optional',
                      enabled: !_busy,
                    ),
                  ),
                  Gap.wMd,
                  AccentButton(
                    label: 'Upload slide',
                    icon: Icons.add_photo_alternate_outlined,
                    onPressed: _busy ? null : () => unawaited(_upload()),
                  ),
                ],
              ),
              if (_note != null) ...[
                Gap.hMd,
                Text(
                  _note!,
                  style: TextStyle(
                    fontFamily: Typo.mono,
                    fontSize: 11,
                    color: _noteOk ? t.accent : t.danger,
                  ),
                ),
              ],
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
              SectionHeading(
                title: 'Slides',
                subtitle: slides == null
                    ? 'Loading…'
                    : '${slides.length} slide${slides.length == 1 ? '' : 's'}, in the order they rotate.',
              ),
              Gap.hLg,
              if (slides == null)
                const Skeleton(height: 160)
              else if (slides.isEmpty)
                const EmptyState(
                  icon: Icons.image_outlined,
                  title: 'No slides yet',
                  message: 'The home page is showing its fallback banner until you add one.',
                )
              else
                // The shell already scrolls the page, so this list must not try
                // to scroll too: shrinkWrap and no physics hands scrolling back
                // to the parent and keeps the drag reordering working inside it.
                ReorderableListView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  buildDefaultDragHandles: false,
                  itemCount: slides.length,
                  onReorder: (oldIndex, newIndex) => unawaited(_reorder(oldIndex, newIndex)),
                  itemBuilder: (context, index) {
                    final slide = slides[index];
                    return Padding(
                      key: ValueKey<int>(slide.id),
                      padding: const EdgeInsets.only(bottom: Gap.md),
                      child: _SlideRow(
                        index: index,
                        total: slides.length,
                        slide: slide,
                        disabled: _busy,
                        onSaveCaption: (caption) => unawaited(_saveCaption(slide, caption)),
                        onDelete: () => unawaited(_delete(slide)),
                      ),
                    );
                  },
                ),
              Gap.hSm,
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.rotate_right, size: 14, color: t.inkFaint),
                  Gap.wSm,
                  Expanded(
                    child: Text(
                      'Slides rotate automatically every few seconds and stop while the pointer is '
                      'over them. Deleting a slide removes its image file from the server as well '
                      'as the entry here.',
                      style: TextStyle(
                        fontFamily: Typo.sans,
                        fontSize: 11,
                        height: 1.6,
                        color: t.inkFaint,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}

/// One slide: a wide preview, its caption, a drag handle and a delete button.
class _SlideRow extends StatelessWidget {
  const _SlideRow({
    required this.index,
    required this.total,
    required this.slide,
    required this.disabled,
    required this.onSaveCaption,
    required this.onDelete,
  });

  final int index;
  final int total;
  final CarouselSlide slide;
  final bool disabled;
  final ValueChanged<String> onSaveCaption;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.md),
      decoration: BoxDecoration(
        color: t.glass,
        borderRadius: Radii.cardRadius,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final narrow = constraints.maxWidth < 620;

          final preview = ClipRRect(
            borderRadius: Radii.controlRadius,
            child: SizedBox(
              width: narrow ? double.infinity : 176,
              height: narrow ? null : 99,
              child: AspectRatio(
                aspectRatio: 16 / 9,
                child: Image.network(
                  carouselImageUrl(slide),
                  fit: BoxFit.cover,
                  errorBuilder: (context, error, stack) => Container(
                    color: t.void3,
                    child: Icon(Icons.image_not_supported_outlined, size: 18, color: t.inkFaint),
                  ),
                ),
              ),
            ),
          );

          final details = Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              _CaptionField(
                key: ValueKey<int>(slide.id),
                initial: slide.caption,
                enabled: !disabled,
                onSave: onSaveCaption,
              ),
              Gap.hSm,
              Text(
                'Slide ${index + 1} of $total · added ${slide.createdAt}',
                style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
              ),
            ],
          );

          final actions = Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              // An explicit handle rather than the default overlay: the built-in
              // one sits on the trailing edge of the row, which is exactly where
              // the delete button lives.
              ReorderableDragStartListener(
                index: index,
                enabled: !disabled,
                child: Tooltip(
                  message: 'Drag to reorder',
                  child: Padding(
                    padding: const EdgeInsets.all(Gap.sm),
                    child: Icon(Icons.drag_indicator, size: 18, color: t.inkFaint),
                  ),
                ),
              ),
              IconButton(
                onPressed: disabled ? null : onDelete,
                tooltip: 'Delete this slide',
                iconSize: 18,
                icon: Icon(Icons.delete_outline, size: 18, color: t.danger),
              ),
            ],
          );

          if (narrow) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                preview,
                Gap.hMd,
                details,
                Align(alignment: Alignment.centerRight, child: actions),
              ],
            );
          }

          return Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              preview,
              Gap.wLg,
              Expanded(child: details),
              Gap.wMd,
              actions,
            ],
          );
        },
      ),
    );
  }
}

/// A caption field that owns its controller and commits on blur or Enter.
///
/// It is keyed by slide id, so reordering the list moves the field with its
/// slide instead of leaving the text behind — the classic failure of a caption
/// form built on list indices.
class _CaptionField extends StatefulWidget {
  const _CaptionField({
    super.key,
    required this.initial,
    required this.enabled,
    required this.onSave,
  });

  final String initial;
  final bool enabled;
  final ValueChanged<String> onSave;

  @override
  State<_CaptionField> createState() => _CaptionFieldState();
}

class _CaptionFieldState extends State<_CaptionField> {
  late final TextEditingController _controller = TextEditingController(text: widget.initial);
  final FocusNode _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      if (!_focus.hasFocus) widget.onSave(_controller.text);
    });
  }

  @override
  void dispose() {
    _focus.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return GlassTextField(
      controller: _controller,
      label: 'Caption',
      hint: 'optional',
      enabled: widget.enabled,
      focusNode: _focus,
      onSubmitted: widget.onSave,
    );
  }
}

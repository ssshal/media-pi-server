#!/usr/bin/env python3
"""
Contrast audit for every theme, read from the shipped tokens in src/index.css.

This is the check that "a light theme is legible" is true of the file that ships,
rather than of the values someone intended. It parses the theme blocks, resolves
the colour tokens, and computes WCAG 2.1 contrast ratios for the pairs the app
actually renders.
"""
import io
import re
import sys

CSS = io.open("src/index.css", encoding="utf-8").read()


def hex_to_rgb(value):
    v = value.strip().lstrip("#")
    if len(v) == 3:
        v = "".join(c * 2 for c in v)
    return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))


def luminance(rgb):
    out = []
    for c in rgb:
        c = c / 255
        out.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    r, g, b = out
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def block(selector):
    """The declarations of one CSS rule."""
    i = CSS.index(selector)
    j = CSS.index("}", i)
    body = CSS[i:j]
    return dict(re.findall(r"(--[a-z0-9-]+):\s*([^;]+);", body))


# The default theme's colours live in Tailwind's @theme block (which emits :root)
# and its non-Tailwind tokens in the :root block below it; the other five themes
# are self-contained :root[data-theme="…"] rules.
default = dict(block("@theme {"))
default.update(block("\n:root {\n  --stroke:"))
themes = {"amber": default}
for key in ["midnight", "nord", "forest", "daylight", "blush"]:
    themes[key] = block(':root[data-theme="%s"]' % key)

# Anything a theme does not set is inherited from the default.
base = themes["amber"]
for key, values in themes.items():
    merged = dict(base)
    merged.update(values)
    themes[key] = merged

# Pairs the app renders, with the ratio each needs to clear.
CHECKS = [
    ("body text on the ground",        "ink",       "void", 4.5),
    ("secondary text on the ground",   "ink-dim",   "void", 3.0),
    ("mono labels on the ground",      "ink-faint", "void", 3.0),
    ("accent text on the ground",      "accent",    "void", 4.5),
    ("accent text on a raised panel",  "accent",    "void-2", 4.5),
    ("ink on the raised panel",        "ink",       "void-2", 4.5),
    ("text on an accent button",       "on-accent", "accent", 4.5),
    ("text on the accent's second stop", "on-accent", "accent-2", 4.5),
    ("text on a warn chip",            "void",      "warn", 4.5),
    ("text on a success chip",         "void",      "success", 4.5),
    ("text on a danger chip",          "void",      "danger", 4.5),
]

failures = 0
print("%-9s %-34s %-8s %s" % ("theme", "pair", "ratio", "needed"))
print("-" * 68)
for key in ["amber", "midnight", "nord", "forest", "daylight", "blush"]:
    t = themes[key]
    for label, fg, bg, need in CHECKS:
        ratio = contrast(hex_to_rgb(t["--color-" + fg]), hex_to_rgb(t["--color-" + bg]))
        ok = ratio >= need
        if not ok:
            failures += 1
        print("%-9s %-34s %-8.2f %s %s" % (key, label, ratio, need, "" if ok else "  <-- FAIL"))
    print()

# The fixed tokens must be identical in every theme, or something is themed that
# must not be: artwork scrims and the player.
FIXED = ["--color-scrim", "--color-art-ink", "--color-art-dim", "--color-art-faint"]
for name in FIXED:
    values = {k: themes[k].get(name) for k in themes}
    if len(set(values.values())) != 1:
        print("FAIL %s is themed but must be fixed: %s" % (name, values))
        failures += 1
    else:
        print("OK   %s is fixed at %s in all six themes" % (name, list(values.values())[0]))

print()
print("%d contrast failures" % failures)
sys.exit(1 if failures else 0)

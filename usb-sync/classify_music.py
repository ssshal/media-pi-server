#!/usr/bin/env python3
"""Classify USB mp3s against the Pi library.

Dedup keys, strongest first:
  1. SHA-256 content hash   -- definitive
  2. normalised title+artist -- catches a re-rip of the same song

Music filenames on the Pi are `slug-<randomUUID8>.mp3`, so the filename
carries no identity: the hash and the DB row are the only real keys.
"""
import json, os, re, sys, unicodedata

SCRATCH = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
USB = "/Volumes/NO NAME"

# ---------------------------------------------------------------- normalise
def norm(s: str) -> str:
    """Fold to a comparison key. Keeps Latin and Myanmar; drops everything else.

    Myanmar block is U+1000-U+109F. We must NOT strip it, and must not apply
    NFKD, which would decompose Myanmar vowels into marks and break matching.
    """
    s = s.strip().lower()
    out = []
    for ch in s:
        if ch.isascii() and (ch.isalnum() or ch == " "):
            out.append(ch)
        elif "\u1000" <= ch <= "\u109f":
            out.append(ch)
        else:
            out.append(" ")
    return re.sub(r"\s+", " ", "".join(out)).strip()


def parse_name(filename: str):
    """`001 Title(Artist).mp3` -> (title, artist).

    The artist is the TRAILING parenthesised group: a title may itself contain
    brackets, so we anchor to the end rather than taking the first group.
    """
    base = os.path.splitext(filename)[0]
    m = re.match(r"^(?P<num>\d{1,4})\s+(?P<rest>.+)$", base)
    num = m.group("num") if m else None
    rest = m.group("rest") if m else base

    am = re.match(r"^(?P<title>.*?)\((?P<artist>[^()]*)\)\s*$", rest)
    if am:
        return num, am.group("title").strip(), am.group("artist").strip(), True
    return num, rest.strip(), "", False


# ---------------------------------------------------------------- load
def load_hashes(path):
    d = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            h, _, name = line.partition("  ")
            d[name.strip()] = h.strip()
    return d


pi_hashes = load_hashes(f"{SCRATCH}/pi_music_hashes.txt")
usb_hashes = load_hashes(f"{SCRATCH}/usb_music_hashes.txt")
pi_tracks = json.load(open(f"{SCRATCH}/pi_tracks.json", encoding="utf-8"))["tracks"]

# file_path in the DB is "music/track-xxxx.mp3"; the hash file holds basenames
pi_by_hash = {}
for t in pi_tracks:
    base = os.path.basename(t["file_path"])
    if base in pi_hashes:
        pi_by_hash[pi_hashes[base]] = t

pi_by_key = {}
for t in pi_tracks:
    pi_by_key.setdefault((norm(t["title"]), norm(t["artist"])), []).append(t)
pi_by_title = {}
for t in pi_tracks:
    pi_by_title.setdefault(norm(t["title"]), []).append(t)

# ---------------------------------------------------------------- classify
rows, unparsed = [], []
for name in sorted(usb_hashes):
    h = usb_hashes[name]
    num, title, artist, ok = parse_name(name)
    if not ok:
        unparsed.append(name)
    key = (norm(title), norm(artist))

    if h in pi_by_hash:
        verdict, why, hit = "DUPLICATE", "identical file (sha256)", pi_by_hash[h]
    elif key in pi_by_key:
        verdict, why, hit = "DUPLICATE", "same title+artist", pi_by_key[key][0]
    elif norm(title) in pi_by_title:
        verdict, why, hit = "REVIEW", "same title, different artist", pi_by_title[norm(title)][0]
    else:
        verdict, why, hit = "NEW", "", None

    rows.append({
        "usb_file": name, "num": num, "title": title, "artist": artist,
        "sha256": h, "bytes": os.path.getsize(os.path.join(USB, name)),
        "verdict": verdict, "reason": why,
        "pi_track_id": hit["id"] if hit else None,
        "pi_title": hit["title"] if hit else None,
        "pi_artist": hit["artist"] if hit else None,
    })

# ---------------------------------------------------------------- report
counts = {}
for r in rows:
    counts[r["verdict"]] = counts.get(r["verdict"], 0) + 1

print("=" * 78)
print("MUSIC DEDUP LEDGER")
print("=" * 78)
print(f"  USB files:      {len(rows)}")
print(f"  Pi tracks:      {len(pi_tracks)}")
for k in ("DUPLICATE", "REVIEW", "NEW"):
    print(f"  {k:<12} {counts.get(k, 0)}")

print()
print("--- REVIEW (needs a human look) ---")
for r in rows:
    if r["verdict"] == "REVIEW":
        print(f"  {r['usb_file']}")
        print(f"      USB artist: {r['artist'] or '(none)'}")
        print(f"      Pi  artist: {r['pi_artist']}  (id={r['pi_track_id']})")

if unparsed:
    print()
    print(f"--- FILENAMES THAT DID NOT PARSE ({len(unparsed)}) ---")
    for n in unparsed:
        print(f"  {n}")

print()
print(f"--- NEW ({counts.get('NEW', 0)}) ---")
for r in rows:
    if r["verdict"] == "NEW":
        print(f"  {r['num'] or '??':>4}  {r['title'][:42]:<44} | {r['artist'][:26]}")

total_new = sum(r["bytes"] for r in rows if r["verdict"] == "NEW")
print()
print(f"  NEW payload: {total_new/1e6:.0f} MB")

with open(f"{SCRATCH}/music_manifest.json", "w", encoding="utf-8") as fh:
    json.dump({
        "generated_by": "classify_music.py",
        "pi_track_count": len(pi_tracks),
        "usb_file_count": len(rows),
        "counts": counts,
        "rows": rows,
    }, fh, ensure_ascii=False, indent=2)
print(f"  manifest -> {SCRATCH}/music_manifest.json")

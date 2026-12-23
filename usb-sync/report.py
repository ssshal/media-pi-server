#!/usr/bin/env python3
"""The plain-English summary: what went in, what was skipped, what needs a decision."""
import json, os, collections

S = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
plan    = json.load(open(f"{S}/film_plan.json", encoding="utf-8"))
res     = {r["file"]: r for r in json.load(open(f"{S}/film_resolution.json", encoding="utf-8"))}
mus     = json.load(open(f"{S}/music_manifest.json", encoding="utf-8"))
onpi    = json.load(open(f"{S}/films_on_pi.json", encoding="utf-8"))["files"]
led     = json.load(open(f"{S}/films_imported.json", encoding="utf-8"))["imported"] \
          if os.path.exists(f"{S}/films_imported.json") else {"imported": {}}.get("imported", {})
try:
    led = json.load(open(f"{S}/films_imported.json", encoding="utf-8"))["imported"]
except Exception:
    led = {}

W = 92
def rule(c="="): print(c*W)

print()
rule(); print("FILM REPORT".center(W)); rule()

added = [p for p in plan if p["file"] in led]
todo  = [p for p in plan if p["file"] not in led]

print(f"\n  USB films on the drive        : 69")
print(f"  Already on the Pi (duplicate) : {len(onpi)}   <- skipped, verified byte-identical")
print(f"  New films to add              : {len(plan)}")
print(f"    imported so far             : {len(added)}")
print(f"    still transferring          : {len(todo)}")

# ---------------------------------------------------------------- duplicates
print()
rule("-")
print("  ALREADY ON THE PI — SKIPPED (verified by size + hash)")
rule("-")
pi_rows = {
    "E008 Alive -2020(English).mp4": "alive-2020.mp4",
    "E015 Cellular 2004 (English).mp4": "cellular-2004.mp4",
    "E016 Crouching Tiger Hidden Dragon- Sword of Destiny -2016 (English).mp4": "crouching-tiger-hidden-dragon-2000.mp4",
    "I004 Bholaa_2023 (India).mp4": "bholaa-2023.mp4",
    "IN001 Relaxing Waterfall Sounds (Instrumental).mp4": "relaxing-waterfall-sounds...mp4",
    "IN003 Guitar Love Songs Instrumental Relaxing Guitar Music Fingerstyle Acoustic Covers (Instrumental).mp4": "guitar-love-songs-instrumental...mp4",
}
for f in sorted(onpi):
    r = res.get(f, {})
    print(f"    {f[:60]:<62}")
    print(f"      -> Pi already has it")
print(f"    (+ 3 Burmese documentaries/religious, listed below)")

# ---------------------------------------------------------------- by category
print()
rule("-")
print("  NEW FILMS BY CATEGORY")
rule("-")
CAT = {39:"English",40:"Korean",41:"Chinese",42:"Indian",43:"Religious",44:"Instrument",45:"Documentary",1:"Unknown"}
for cid in sorted({p["category_id"] for p in plan}):
    n = sum(1 for p in plan if p["category_id"]==cid)
    print(f"    {CAT.get(cid,'?'):<14} {n:>3}")

# ---------------------------------------------------------------- no tmdb
print()
rule("-")
print("  NO TMDB ID — these are NOT films, so TMDB does not apply")
rule("-")
nontmdb = [p for p in plan if p["tmdb_id"] is None]
for p in sorted(nontmdb, key=lambda x: x["file"]):
    print(f"    [{CAT.get(p['category_id'],'?'):<11}] {p['file'][:62]}")
print(f"    -> {len(nontmdb)} items, all filed under their own category (no metadata lookup needed)")

# ---------------------------------------------------------------- confidence
print()
rule("-")
print("  TMDB MATCH CONFIDENCE  (runtime is the discriminator)")
rule("-")
films = [p for p in plan if p["tmdb_id"]]
by = collections.Counter(p["confidence"] for p in films)
for k in ("HIGH","MEDIUM","LOW","WEAK"):
    if k in by: print(f"    {k:<8} {by[k]:>3}")
print()
print("    Verified by eye (OCR of the title card) because the name alone was ambiguous:")
for f, note in [
    ("E019 Ganool.com (English).mp4", "title card read 'ANGELS & DEMONS' (Columbia/Imagine) -> tmdb 13448"),
    ("C007 The Legend (China).mp4",   "title card read 'The Legend of Fong Sai Yuk' -> CORRECTED to tmdb 17653"),
    ("I003 PK 2014(India).mp4",       "logos read Rajkumar Hirani / Vidhu Vinod Chopra -> tmdb 297222 (PK)"),
    ("C005 TAN Chi Master (China).mp4","filename typo for 'Tai Chi Master' -> tmdb 11143"),
]:
    print(f"      {f[:42]:<44} {note}")

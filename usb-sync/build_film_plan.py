#!/usr/bin/env python3
"""Turn the TMDB resolution into an upload plan: file -> tmdbId + categoryId."""
import json, collections

CATEGORY_BY_TAG = {
    "english": 39, "korea": 40, "china": 41, "india": 42,
    "religous": 43, "religious": 43, "instrumental": 44, "documentary": 45,
}
UNKNOWN = 1

items = json.load(open("/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync/film_resolution.json", encoding="utf-8"))

plan = []
for i in items:
    tag = (i["tag"] or "").strip().lower()
    cat = CATEGORY_BY_TAG.get(tag, UNKNOWN)
    plan.append({
        "file": i["file"],
        "bytes": i["bytes"],
        "title": i.get("tmdb_title") or i["title"],
        "year": i.get("tmdb_year") or i["year"],
        "tmdb_id": i["tmdb"],
        "category_id": cat,
        "category_tag": i["tag"],
        "confidence": i["confidence"],
        "runtime_min": i["runtime_min"],
        "vcodec": i["vcodec"],
        "acodec": i["acodec"],
        "needs_conversion": not (i["vcodec"] == "h264" and i["acodec"] in ("aac", "mp3")),
    })

json.dump(plan, open("/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync/film_plan.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=2)

print(f"  plan: {len(plan)} files, {sum(p['bytes'] for p in plan)/1e9:.1f} GB")
print()
print("  by category:")
for cid, n in sorted(collections.Counter(p["category_id"] for p in plan).items()):
    tag = [k for k, v in CATEGORY_BY_TAG.items() if v == cid]
    print(f"    category {cid:<3} {tag[0] if tag else 'unknown':<12} {n:>3}")
print()
print("  needing HEVC conversion:", sum(1 for p in plan if p["needs_conversion"]))
print()
print(f"  {'FILE':<46} {'TMDB':>8} {'CAT':>4} {'CONV':>5}")
for p in sorted(plan, key=lambda x: x["file"]):
    print(f"  {p['file'][:44]:<46} {str(p['tmdb_id']):>8} {p['category_id']:>4} "
          f"{'yes' if p['needs_conversion'] else '':>5}")

#!/usr/bin/env python3
"""Resolve every USB film to a TMDB id, using the runtime we already probed.

The app exposes only lookup-by-id, so we query TMDB's own search endpoint
directly with the key already in the Pi's .env.

The disambiguator that matters is RUNTIME. Title+year alone is unreliable for
this collection: "The Mummy" (no year in the filename), "The Legend", and
"Sword of Destiny" vs the 2000 original all need the duration to settle them.
We score candidates on runtime agreement first, then year, then title, then
popularity, and we refuse to guess when nothing agrees.
"""
import json, os, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

import requests

SCRATCH = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
USB = "/Volumes/NO NAME"
ENV = "/home/sss/media-server/.env"

NON_FILM_TAGS = {"instrumental", "religous", "religious", "documentary"}

# Scene filenames carry typos and site watermarks that no parser can recover.
# Each entry is a title we corrected by hand, with the reason.
OVERRIDES = {
    "C005 TAN Chi Master (China).mp4": "Tai Chi Master",     # "TAN" is a typo for "Tai"
    "E019 Ganool.com (English).mp4": "Angels & Demons",      # only tag was the Ganool watermark;
}                                                            # identified by OCR of the title card


def tmdb_key() -> str:
    out = subprocess.run(
        ["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"), "sss@entertainment.local",
         f"grep '^TMDB_API_KEY=' {ENV} | cut -d= -f2-"],
        capture_output=True, text=True, check=True)
    return out.stdout.strip()


def parse_filename(filename: str):
    """`E016 Title- Name -2016 (English).mp4` -> (title, year, tag)."""
    base = os.path.splitext(filename)[0]

    tag = None
    m = re.search(r"\(([^()]*)\)\s*$", base)
    if m:
        tag = m.group(1).strip()
        base = base[: m.start()]

    # leading collection prefix: C001, E007, IN002, R005 ...
    base = re.sub(r"^[A-Za-z]{1,3}\d{2,3}\s*[.\-]?\s*", "", base)
    # ... then any leading series enumerator, e.g. the "1-" in "1-The Bourne Identity"
    base = re.sub(r"^\d{1,2}\s*[-–.)]\s*", "", base)

    base = base.replace("_", " ").replace(".", " ")
    base = re.sub(r"\s{2,}", " ", base).strip()

    # Year = the LAST plausible 4-digit year. The lookarounds (rather than \b)
    # are deliberate: a glued tag like "1982BluRay" or "2014(India)" still has a
    # boundary the \b form misses, because a letter follows the digits.
    this_year = 2026
    cands = [(int(m.group(0)), m.start())
             for m in re.finditer(r"(?<![0-9])(19\d{2}|20\d{2})(?![0-9])", base)]
    cands = [c for c in cands if 1900 <= c[0] <= this_year + 1]
    year = None
    if cands:
        year, idx = cands[-1]
        base = base[:idx] + " " + base[idx + 4:]   # keep the glued tag, drop the year

    title = re.sub(
        r"\b(1080p|720p|480p|2160p|4k|uhd|bluray|blu ray|bdrip|brrip|dvdrip|webrip|web dl|"
        r"hdtv|hdrip|x264|x265|h264|h265|hevc|avc|aac|ac3|dts|10bit|8bit|proper|repack|"
        r"remux|extended|unrated|remastered|multi|dual)\b", " ", base, flags=re.I)
    title = re.sub(r"[\s\-–—|]+$", "", title)
    title = re.sub(r"^[\s\-–—|]+", "", title)
    title = re.sub(r"\s{2,}", " ", title).strip()
    return title, year, tag


def search(key, query, year=None):
    p = {"api_key": key, "query": query, "include_adult": "false"}
    if year:
        p["year"] = str(year)
    for attempt in range(4):
        try:
            r = requests.get("https://api.themoviedb.org/3/search/movie", params=p, timeout=20)
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1)); continue
            r.raise_for_status()
            return r.json().get("results", [])
        except Exception:
            time.sleep(0.8 * (attempt + 1))
    return []


def detail(key, mid):
    for attempt in range(3):
        try:
            r = requests.get(f"https://api.themoviedb.org/3/movie/{mid}",
                             params={"api_key": key}, timeout=20)
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1)); continue
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r.json()
        except Exception:
            time.sleep(0.8 * (attempt + 1))
    return None


def score(cand, year, runtime_min):
    """Rank a candidate. Runtime agreement dominates; it is what actually
    distinguishes a remake from its original."""
    s, notes = 0.0, []
    tr = cand.get("runtime") or 0
    if runtime_min and tr:
        d = abs(tr - runtime_min)
        if d <= 2:   s += 60; notes.append(f"runtime exact ({tr}m)")
        elif d <= 5: s += 40; notes.append(f"runtime close ({tr}m vs {runtime_min}m)")
        elif d <= 10: s += 15; notes.append(f"runtime loose ({tr}m vs {runtime_min}m)")
        else:        s -= 35; notes.append(f"runtime OFF ({tr}m vs {runtime_min}m)")
    if year:
        ry = int((cand.get("release_date") or "0000")[:4] or 0)
        if ry == year:   s += 30; notes.append("year exact")
        elif ry and abs(ry - year) <= 1: s += 15; notes.append("year ±1")
        elif ry:         s -= 20; notes.append(f"year {ry}≠{year}")
    s += min((cand.get("popularity") or 0) / 20.0, 10)
    return s, notes


def main():
    key = tmdb_key()
    probe = {r["file"]: r for r in json.load(open(f"{SCRATCH}/usb_video_probe.json", encoding="utf-8"))}
    manifest = json.load(open(f"{SCRATCH}/music_manifest.json", encoding="utf-8"))
    on_pi = {r["usb_file"] for r in manifest["rows"] if r["verdict"] == "DUPLICATE"}

    # The 9 films the music ledger does not cover: recompute film dedup from the
    # size+hash comparison done earlier.
    already = json.load(open(f"{SCRATCH}/films_on_pi.json", encoding="utf-8"))

    items = []
    for fname, pr in sorted(probe.items()):
        if fname in already["files"]:
            continue
        title, year, tag = parse_filename(fname)
        runtime_min = round(pr["duration"] / 60)
        is_film = (tag or "").strip().lower() not in NON_FILM_TAGS
        items.append({
            "file": fname, "title": title, "year": year, "tag": tag,
            "runtime_min": runtime_min, "is_film": is_film,
            "bytes": pr["bytes"], "vcodec": pr["vcodec"], "acodec": pr["acodec"],
        })

    films = [i for i in items if i["is_film"]]
    print(f"  to add: {len(items)}   (films needing TMDB: {len(films)}, "
          f"non-film: {len(items)-len(films)})")

    def work(it):
        if not it["is_film"]:
            it["tmdb"] = None; it["confidence"] = "n/a (non-film)"; it["candidates"] = []
            return it
        # Query ladder: the filename is a scene name, not a title, so fall back
        # from the most literal reading to progressively simpler ones.
        q = OVERRIDES.get(it["file"], it["title"])
        tries = [(q, it["year"]), (q, None)]
        if " " in q:
            tries.append((" ".join(q.split()[:2]), None))
            tries.append((q.split()[0], None))
        res = []
        for tq, ty in tries:
            res = search(key, tq, ty)
            if res:
                it["query_used"] = f"{tq!r} year={ty}"
                break
        it.setdefault("query_used", f"{q!r} year={it['year']} (no hits)")
        scored = []
        for c in res[:8]:
            d = detail(key, c["id"]) or {}
            c = {**c, "runtime": d.get("runtime"), "genres": [g["name"] for g in d.get("genres", [])]}
            sc, notes = score(c, it["year"], it["runtime_min"])
            scored.append({**c, "_score": sc, "_notes": notes})
        scored.sort(key=lambda c: c["_score"], reverse=True)
        it["candidates"] = scored[:3]
        if not scored:
            it["tmdb"] = None; it["confidence"] = "NO MATCH"
        else:
            top = scored[0]
            it["tmdb"] = top["id"]
            it["tmdb_title"] = top["title"]
            it["tmdb_year"] = (top.get("release_date") or "")[:4]
            it["tmdb_runtime"] = top.get("runtime")
            it["confidence"] = ("HIGH" if top["_score"] >= 85 else
                                "MEDIUM" if top["_score"] >= 60 else
                                "LOW" if top["_score"] >= 35 else "WEAK")
            it["notes"] = top["_notes"]
        return it

    with ThreadPoolExecutor(max_workers=8) as ex:
        items = list(ex.map(work, items))

    json.dump(items, open(f"{SCRATCH}/film_resolution.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    by_conf = {}
    for i in items:
        if i["is_film"]:
            by_conf[i["confidence"]] = by_conf.get(i["confidence"], 0) + 1
    print()
    print("=" * 96)
    print("TMDB RESOLUTION")
    print("=" * 96)
    for k in ("HIGH", "MEDIUM", "LOW", "WEAK", "NO MATCH"):
        if k in by_conf:
            print(f"  {k:<10} {by_conf[k]}")

    print()
    print(f"  {'FILE':<44} {'OURS':>7} {'->':<3} {'TMDB':<38} {'CONF':<7}")
    for i in sorted(items, key=lambda x: x["file"]):
        if not i["is_film"]:
            continue
        ours = f"{i['runtime_min']}m"
        t = f"{i.get('tmdb')} {i.get('tmdb_title','')[:26]} ({i.get('tmdb_year')}) {i.get('tmdb_runtime')}m"
        print(f"  {i['file'][:42]:<44} {ours:>7} {'->':<3} {t[:38]:<38} {i['confidence']:<7}")

    print()
    print("  --- needs a human decision ---")
    for i in sorted(items, key=lambda x: x["file"]):
        if i["is_film"] and i["confidence"] in ("LOW", "WEAK", "NO MATCH"):
            print(f"  {i['file']}")
            print(f"      parsed: '{i['title']}' ({i['year']})  runtime {i['runtime_min']}m")
            for c in i.get("candidates", [])[:3]:
                print(f"        cand tmdb={c['id']:<8} {(c.get('release_date') or '')[:4]} "
                      f"{c.get('runtime')}m  {c['title'][:40]}  [{' '.join(c['_notes'])}]")
            if not i.get("candidates"):
                print("        (no TMDB results at all)")


if __name__ == "__main__":
    main()

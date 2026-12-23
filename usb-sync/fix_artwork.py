#!/usr/bin/env python3
"""Replace frame-grab artwork with the real TMDB poster/backdrop.

The Pi cannot reach image.tmdb.org (its WiFi/DNS resolves but the connection
never completes), so the app's own "regenerate from TMDB" endpoint always
fails with 502 and ingestion silently falls back to a frame grabbed out of the
video. Every poster on the Pi is such a frame grab.

So we fetch the image HERE, where the CDN is reachable, and POST the bytes to
    POST /api/admin/movies/:id/artwork/{poster|backdrop}
which re-encodes to the slot size and records the path.

Films are skipped, and reported, when there is no correct image to fetch:
  * no tmdb_id at all (the Burmese documentaries / instrumentals)
  * a tmdb_id that does not resolve
  * a tmdb_id that belongs to a DIFFERENT film than the file (the known-bad
    rows) — fetching would replace a wrong-but-visible frame grab with a
    confidently wrong poster, which is worse.
"""
import argparse, json, os, subprocess, time

import requests

BASE = "http://entertainment.local"
SCRATCH = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
LEDGER = f"{SCRATCH}/artwork_fixed.json"
ENV = "/home/sss/media-server/.env"
IMG = "https://image.tmdb.org/t/p"

# tmdb_id resolves, but to a different film than the file on disk.
KNOWN_WRONG = {
    15: "file is the Vietnam/HCMC documentary, row claims 'Resident Evil' (1423191)",
    20: "file is CTHD: Sword of Destiny (2016), row claims the 2000 original (146)",
}


def ssh(cmd):
    return subprocess.run(["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"),
                           "sss@entertainment.local", cmd],
                          capture_output=True, text=True).stdout.strip()


def env(name):
    return ssh(f"grep '^{name}=' {ENV} | cut -d= -f2-")


def load_ledger():
    if os.path.exists(LEDGER):
        return json.load(open(LEDGER, encoding="utf-8"))
    return {"fixed": {}}


def save(led):
    tmp = LEDGER + ".tmp"
    json.dump(led, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    os.replace(tmp, LEDGER)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    key = env("TMDB_API_KEY")
    pw = env("ADMIN_PASSWORD")

    movies = requests.get(f"{BASE}/api/movies", params={"limit": 500}, timeout=30).json()["movies"]
    led = load_ledger()

    todo, skip = [], []
    for m in movies:
        if m["id"] in KNOWN_WRONG:
            skip.append((m, KNOWN_WRONG[m["id"]])); continue
        if not m.get("tmdb_id"):
            skip.append((m, "no tmdb_id (not a film)")); continue
        todo.append(m)

    print(f"  films total      : {len(movies)}")
    print(f"  to fetch artwork : {len(todo)}")
    print(f"  skipped          : {len(skip)}")
    for m, why in skip:
        print(f"    id={m['id']:<4} {why}")

    if args.dry_run:
        return

    s = requests.Session()
    s.post(f"{BASE}/api/admin/login", json={"password": pw}, timeout=15).raise_for_status()

    ok = failed = 0
    t0 = time.time()
    for i, m in enumerate(todo, 1):
        mid, tid, slug = m["id"], m["tmdb_id"], m["slug"]
        if str(mid) in led["fixed"]:
            continue
        try:
            d = requests.get(f"https://api.themoviedb.org/3/movie/{tid}",
                             params={"api_key": key}, timeout=30).json()
            if "poster_path" not in d:
                print(f"  [{i}/{len(todo)}] id={mid} tmdb={tid} -> not found, skipped")
                skip.append((m, f"tmdb {tid} does not resolve")); continue
        except Exception as e:
            print(f"  [{i}/{len(todo)}] id={mid} tmdb lookup failed: {e}")
            failed += 1; continue

        got = []
        for kind, col in (("poster", "poster_path"), ("backdrop", "backdrop_path")):
            path = d.get(col)
            if not path:
                continue
            for attempt in range(4):
                try:
                    img = requests.get(f"{IMG}/w780{path}", timeout=60)
                    if img.status_code != 200:
                        time.sleep(2); continue
                    r = s.post(f"{BASE}/api/admin/movies/{mid}/artwork/{kind}",
                               data=img.content,
                               headers={"Content-Type": "application/octet-stream"},
                               timeout=180)
                    if r.status_code == 200:
                        got.append(kind); break
                    time.sleep(2)
                except Exception:
                    time.sleep(2)
        if got:
            led["fixed"][str(mid)] = {"slug": slug, "tmdb_id": tid, "kinds": got,
                                      "title": d.get("title")}
            save(led)
            ok += 1
            print(f"  [{i}/{len(todo)}] id={mid:<4} tmdb={tid:<8} {d.get('title','')[:34]:<36} {','.join(got)}")
        else:
            failed += 1
            print(f"  [{i}/{len(todo)}] id={mid:<4} tmdb={tid:<8} FAILED")

    print()
    print(f"  fixed {ok}, failed {failed}, in {(time.time()-t0)/60:.1f} min")


if __name__ == "__main__":
    main()

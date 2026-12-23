#!/usr/bin/env python3
"""Import the Religious and Documentary files — deliberately WITHOUT TMDB.

These are not films: dharma talks and Burmese-language documentary videos.
There is no TMDB entry to look up, so `tmdbId` is sent as null and ingestFile
skips the lookup entirely. The title comes from the filename (with the R###/IN###
prefix and the (Religous)/(Documentary) tag stripped), and the category is set
explicitly.

Artwork is still generated — the app falls back to a frame grab from the video,
which is the right cover for content that has no poster to download.
"""
import argparse, json, os, subprocess, time

import requests

BASE = "http://entertainment.local"
HERE = os.path.dirname(os.path.abspath(__file__))
PLAN = os.path.join(HERE, "religious_doc_plan.json")
LEDGER = os.path.join(HERE, "religious_doc_imported.json")
ENV = "/home/sss/media-server/.env"


def ssh(cmd):
    return subprocess.run(["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"),
                           "sss@entertainment.local", cmd],
                          capture_output=True, text=True).stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    pw = ssh(f"grep '^ADMIN_PASSWORD=' {ENV} | cut -d= -f2-")
    plan = json.load(open(PLAN, encoding="utf-8"))
    led = json.load(open(LEDGER, encoding="utf-8")) if os.path.exists(LEDGER) else {}
    present = set(ssh("ls -1 /mnt/nvme/inbox/ 2>/dev/null").splitlines())

    todo = [p for p in plan if p["file"] not in led and p["file"] in present]
    print(f"  in plan        : {len(plan)}")
    print(f"  already imported: {len(led)}")
    print(f"  arrived in inbox: {len(present & {p['file'] for p in plan})}")
    print(f"  ready to import : {len(todo)}")
    if args.dry_run:
        for p in todo:
            print(f"    [{p['category_tag']:<11}] {p['title'][:60]}")
        return

    s = requests.Session()
    s.post(f"{BASE}/api/admin/login", json={"password": pw}, timeout=15).raise_for_status()
    print("  logged in")

    ok = failed = 0
    for i, p in enumerate(todo, 1):
        tag = f"[{i}/{len(todo)}] {p['title'][:30]}"
        try:
            r = s.post(f"{BASE}/api/admin/inbox/import",
                       json={"name": p["file"], "tmdbId": "",
                             "title": p["title"], "categoryId": p["category_id"]},
                       timeout=1800)
            r.raise_for_status()
            rec = r.json()
            led[p["file"]] = {"movie_id": rec.get("id"), "slug": rec.get("slug"),
                              "title": rec.get("title"), "tmdb_id": rec.get("tmdb_id"),
                              "file_path": rec.get("file_path")}
            json.dump(led, open(LEDGER, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
            ok += 1
            print(f"  {tag:<42} -> id={rec.get('id')} tmdb={rec.get('tmdb_id')}")
        except Exception as e:
            failed += 1
            detail = r.text[:150] if "r" in dir() and hasattr(r, "text") else str(e)
            print(f"  {tag:<42} !! {type(e).__name__}: {detail}")

    print(f"\n  imported {ok}, failed {failed}")


if __name__ == "__main__":
    main()

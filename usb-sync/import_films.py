#!/usr/bin/env python3
"""Ingest the transferred films from the Pi's inbox.

    POST /api/admin/inbox/import {name, tmdbId, title, categoryId}

The server copies the inbox file to uploads, then ingestFile() runs: TMDB
enrichment by id, artwork download, ffprobe, the DB row, and the inbox file is
removed. We never write the database ourselves.

Idempotent: an import that already succeeded is recorded in the ledger, and the
inbox file no longer exists for it, so a re-run skips it naturally.
"""
import argparse, json, os, subprocess, time

import requests

BASE = "http://entertainment.local"
SCRATCH = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
LEDGER = f"{SCRATCH}/films_imported.json"
ENV = "/home/sss/media-server/.env"


def admin_password() -> str:
    out = subprocess.run(
        ["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"), "sss@entertainment.local",
         f"grep '^ADMIN_PASSWORD=' {ENV} | cut -d= -f2-"],
        capture_output=True, text=True, check=True)
    return out.stdout.strip()


def inbox_listing():
    """Which files have finished arriving in the inbox."""
    out = subprocess.run(
        ["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"), "sss@entertainment.local",
         "ls -1 /mnt/nvme/inbox/ 2>/dev/null"],
        capture_output=True, text=True)
    return {l for l in out.stdout.splitlines() if l.strip()}


def load_ledger():
    if os.path.exists(LEDGER):
        return json.load(open(LEDGER, encoding="utf-8"))
    return {"imported": {}}


def save_ledger(led):
    tmp = LEDGER + ".tmp"
    json.dump(led, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    os.replace(tmp, LEDGER)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    plan = json.load(open(f"{SCRATCH}/film_plan.json", encoding="utf-8"))
    led = load_ledger()
    present = inbox_listing()

    todo = [p for p in plan
            if p["file"] not in led["imported"] and p["file"] in present]
    if args.limit:
        todo = todo[: args.limit]

    print(f"  in plan        : {len(plan)}")
    print(f"  already imported: {len(led['imported'])}")
    print(f"  arrived in inbox: {len(present)}")
    print(f"  ready to import : {len(todo)}")
    if args.dry_run:
        for p in todo:
            print(f"    {p['file'][:50]:<52} tmdb={p['tmdb_id']} cat={p['category_id']}")
        return

    s = requests.Session()
    r = s.post(f"{BASE}/api/admin/login", json={"password": admin_password()}, timeout=15)
    r.raise_for_status()
    print(f"  logged in: {r.json()}")

    ok = failed = 0
    t0 = time.time()
    for i, p in enumerate(todo, 1):
        tag = f"[{i}/{len(todo)}] {p['file'][:34]}"
        try:
            r = s.post(f"{BASE}/api/admin/inbox/import",
                       json={"name": p["file"], "tmdbId": p["tmdb_id"],
                             "title": p["title"], "categoryId": p["category_id"]},
                       timeout=1800)
            r.raise_for_status()
            rec = r.json()
            led["imported"][p["file"]] = {
                "movie_id": rec.get("id"), "slug": rec.get("slug"),
                "title": rec.get("title"), "tmdb_id": rec.get("tmdb_id"),
                "file_path": rec.get("file_path"),
                "needs_conversion": rec.get("needs_conversion"),
            }
            save_ledger(led)
            ok += 1
            print(f"  {tag:<48} -> id={rec.get('id')} {rec.get('slug')}")
        except Exception as e:
            failed += 1
            detail = ""
            if isinstance(e, requests.HTTPError) and e.response is not None:
                detail = e.response.text[:200]
            print(f"  {tag:<48} !! {type(e).__name__}: {detail or e}")

    print()
    print(f"  imported {ok}, failed {failed}, in {(time.time()-t0)/60:.1f} min")


if __name__ == "__main__":
    main()

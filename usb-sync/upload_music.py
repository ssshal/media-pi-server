#!/usr/bin/env python3
"""Upload the NEW/REVIEW tracks to the Pi via the app's own chunked-upload API.

Three requests per track (the server's own contract):
    POST  /api/admin/uploads            {filename, size, kind:"track"}  -> {id}
    PATCH /api/admin/uploads/<id>       x-upload-offset: 0, octet-stream
    POST  /api/admin/uploads/<id>/complete  {title, artist}

Idempotent: every completed track is written to the ledger, and a re-run skips
anything already recorded. The server is the only writer of the DB, so the
ffprobe, the storage naming and the row insert all stay the app's business.
"""
import argparse, json, os, sys, time
from urllib.parse import urlparse

import requests

BASE = "http://entertainment.local"
USB = "/Volumes/NO NAME"
SCRATCH = "/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync"
LEDGER = f"{SCRATCH}/music_uploaded.json"
ENV = "/home/sss/media-server/.env"


def admin_password() -> str:
    """Read ADMIN_PASSWORD off the Pi rather than keeping a copy in this repo."""
    import subprocess
    out = subprocess.run(
        ["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"), "sss@entertainment.local",
         f"grep '^ADMIN_PASSWORD=' {ENV} | cut -d= -f2-"],
        capture_output=True, text=True, check=True,
    )
    return out.stdout.strip()


def load_ledger():
    if os.path.exists(LEDGER):
        return json.load(open(LEDGER, encoding="utf-8"))
    return {"uploaded": {}}


def save_ledger(led):
    tmp = LEDGER + ".tmp"
    json.dump(led, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    os.replace(tmp, LEDGER)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    manifest = json.load(open(f"{SCRATCH}/music_manifest.json", encoding="utf-8"))
    todo = [r for r in manifest["rows"] if r["verdict"] in ("NEW", "REVIEW")]
    todo.sort(key=lambda r: int(r["num"]) if r["num"] and r["num"].isdigit() else 9999)

    led = load_ledger()
    pending = [r for r in todo if r["usb_file"] not in led["uploaded"]]
    if args.limit:
        pending = pending[: args.limit]

    total_bytes = sum(r["bytes"] for r in pending)
    print(f"  to upload : {len(pending)} of {len(todo)}  ({total_bytes/1e6:.0f} MB)")
    print(f"  already in ledger: {len(led['uploaded'])}")
    if args.dry_run:
        for r in pending:
            print(f"    {r['num']:>4}  {r['title'][:40]:<42} | {r['artist'][:24]}")
        return

    s = requests.Session()
    r = s.post(f"{BASE}/api/admin/login", json={"password": admin_password()}, timeout=15)
    r.raise_for_status()
    print(f"  logged in: {r.json()}")

    ok = failed = 0
    t0 = time.time()
    for i, row in enumerate(pending, 1):
        name = row["usb_file"]
        path = os.path.join(USB, name)
        size = os.path.getsize(path)
        tag = f"[{i}/{len(pending)}] {row['title'][:34]}"
        try:
            # 1. open a session
            r = s.post(f"{BASE}/api/admin/uploads",
                       json={"filename": name, "size": size, "kind": "track"}, timeout=20)
            r.raise_for_status()
            up = r.json()
            uid = up["id"]

            # 2. push the bytes as one chunk
            with open(path, "rb") as fh:
                body = fh.read()
            r = s.patch(f"{BASE}/api/admin/uploads/{uid}", data=body,
                        headers={"Content-Type": "application/octet-stream",
                                 "x-upload-offset": "0"}, timeout=180)
            r.raise_for_status()

            # 3. complete -> server probes, stores, and inserts the row
            r = s.post(f"{BASE}/api/admin/uploads/{uid}/complete",
                       json={"title": row["title"], "artist": row["artist"]}, timeout=180)
            r.raise_for_status()
            rec = r.json()

            led["uploaded"][name] = {
                "track_id": rec.get("id"), "title": rec.get("title"),
                "artist": rec.get("artist"), "file_path": rec.get("file_path"),
                "duration_sec": rec.get("duration_sec"), "sha256": row["sha256"],
            }
            save_ledger(led)
            ok += 1
            print(f"  {tag:<46} -> id={rec.get('id')} {rec.get('duration_sec')}s")
        except Exception as e:
            failed += 1
            detail = ""
            if isinstance(e, requests.HTTPError) and e.response is not None:
                detail = e.response.text[:160]
            print(f"  {tag:<46} !! {type(e).__name__}: {detail or e}")

    dt = time.time() - t0
    print()
    print(f"  uploaded {ok}, failed {failed}, {total_bytes/1e6:.0f} MB in {dt:.0f}s "
          f"({total_bytes/1e6/max(dt,1):.1f} MB/s)")


if __name__ == "__main__":
    main()

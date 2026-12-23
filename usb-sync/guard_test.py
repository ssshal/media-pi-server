#!/usr/bin/env python3
"""End-to-end test of the container guard in server/lib/mp4.ts.

Takes a fragmented MP4 — the kind that made Chrome thrash for ten seconds before
it would play — and pushes it through the real inbox import endpoint, then checks
that what landed in the library is a plain progressive MP4.

The source is one of the originals kept at /mnt/nvme/.library-originals-fragmented/
when the nine fragmented films were repaired, so this exercises exactly the
container that caused the bug.

The test cleans up after itself: the imported film is deleted from the catalogue
and from the library, and the staged inbox copy is removed.

Run:  python3 guard_test.py
"""
import json
import os
import subprocess
import sys
import time

import requests

BASE = "http://entertainment.local"
ENV = "/home/sss/media-server/.env"
SSH_KEY = os.path.expanduser("~/.ssh/pi_ed25519")

SOURCE = "the-chant-of-metta-parli-myanmar-lyrics.mp4"   # 15 MB, so the test is quick
BACKUP_DIR = "/mnt/nvme/.library-originals-fragmented"
INBOX = "/mnt/nvme/inbox"
TEST_NAME = "zz-guard-test-fragmented.mp4"
TEST_TITLE = "ZZ Guard Test (fragmented MP4)"


def ssh(cmd):
    return subprocess.run(
        ["ssh", "-i", SSH_KEY, "sss@entertainment.local", cmd],
        capture_output=True, text=True,
    ).stdout.strip()


def layout(remote_path):
    """Container layout of a file on the Pi, via the helper staged alongside."""
    out = ssh(f"python3 /tmp/guard_layout.py {remote_path}")
    try:
        return json.loads(out)
    except Exception:
        return {"raw": out[:200]}


def main():
    pw = ssh(f"grep '^ADMIN_PASSWORD=' {ENV} | cut -d= -f2-")
    if not pw:
        print("could not read ADMIN_PASSWORD from the Pi")
        return 1

    src = f"{BACKUP_DIR}/{SOURCE}"
    if ssh(f"test -f {src} && echo yes") != "yes":
        print(f"missing test source: {src}")
        return 1

    print("== 1. the source, before import ==")
    before = layout(src)
    print("   ", json.dumps(before))
    if not before.get("fragmented"):
        print("    source is not fragmented — the test would prove nothing")
        return 1

    print("== 2. stage it in the inbox ==")
    ssh(f"cp -f {src} {INBOX}/{TEST_NAME} && ls -la {INBOX}/{TEST_NAME}")

    s = requests.Session()
    s.post(f"{BASE}/api/admin/login", json={"password": pw}, timeout=15).raise_for_status()

    print("== 3. import it through the real endpoint ==")
    t0 = time.time()
    r = s.post(f"{BASE}/api/admin/inbox/import",
               json={"name": TEST_NAME, "tmdbId": "", "title": TEST_TITLE},
               timeout=600)
    print(f"    HTTP {r.status_code} in {time.time() - t0:.1f}s")
    if r.status_code >= 400:
        print("    body:", r.text[:600])
        return 1

    rec = r.json()
    print("    ->", json.dumps({k: rec.get(k) for k in
                                ("id", "slug", "title", "file_path", "file_bytes",
                                 "browser_safe", "needs_conversion")}))

    print("== 4. what landed in the library ==")
    after = layout(f"/mnt/nvme/library/{rec['file_path']}")
    print("   ", json.dumps(after))

    ok = bool(after.get("isIsoBmff") and after.get("hasMoov")
              and not after.get("fragmented") and after.get("durationSec"))
    print()
    print("RESULT:", "PASS — the guard rewrote the container on the way in"
          if ok else "FAIL — the fragmented container reached the library")

    print("== 5. cleanup ==")
    cleanup = f'''
const db=new (require("better-sqlite3"))("/data/db/media.db");
const id={rec["id"]};
const row=db.prepare("SELECT file_path,slug FROM movies WHERE id=?").get(id);
if(row){{
  db.prepare("DELETE FROM movies WHERE id=?").run(id);
  db.prepare("DELETE FROM movie_genres WHERE movie_id=?").run(id);
  try{{ db.prepare("DELETE FROM movie_credits WHERE movie_id=?").run(id); }}catch(e){{}}
  console.log("removed movie row "+id+" ("+row.file_path+")");
}}
'''
    ssh(f"cat > /tmp/cleanup.js <<'JS'\n{cleanup}\nJS\ndocker cp /tmp/cleanup.js amber-cinema:/app/cleanup.js >/dev/null && docker exec -w /app amber-cinema node /app/cleanup.js; docker exec amber-cinema rm -f /app/cleanup.js")
    ssh(f"rm -f '/mnt/nvme/library/{rec['file_path']}' {INBOX}/{TEST_NAME} '/mnt/nvme/cache/posters/{rec['slug']}.jpg' '/mnt/nvme/cache/backdrops/{rec['slug']}.jpg'")
    print("    test film and staged file removed")

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

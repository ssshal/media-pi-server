#!/usr/bin/env python3
"""Run the HEVC conversions ONE AT A TIME.

The app's POST /movies/:id/convert is fire-and-forget per request: it inserts a
job row and immediately starts its own async transcode. The comment in the
handler says "Deliberately one job at a time", but nothing enforces that — the
only guard stops the SAME film being queued twice. Queueing 12 films therefore
starts 12 concurrent ffmpeg processes.

On this Pi 5 (4 cores) that drove load average to 70 and had kswapd swapping,
so every encode ran slower than one would alone.

This wrapper keeps exactly one job in flight: it queues the next film only once
the previous job leaves 'running'.
"""
import json, os, subprocess, sys, time

import requests

BASE = "http://entertainment.local"
HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER = os.path.join(HERE, "convert_serial.json")
ENV = "/home/sss/media-server/.env"


def ssh(cmd):
    return subprocess.run(["ssh", "-i", os.path.expanduser("~/.ssh/pi_ed25519"),
                           "sss@entertainment.local", cmd],
                          capture_output=True, text=True).stdout.strip()


def env(name):
    return ssh(f"grep '^{name}=' {ENV} | cut -d= -f2-")


def job_states():
    """{movie_id: [status, progress, job_id]} for the newest job of each film.

    The query runs INSIDE the container, so the script has to be written on the
    Pi, not on this machine — `docker cp` resolves its path on the Pi.
    """
    remote = ssh(
        "cat > /tmp/js.js <<'JS'\n"
        "const db=new (require('better-sqlite3'))('/data/db/media.db',{readonly:true});\n"
        "const rows=db.prepare('SELECT movie_id,status,progress,id FROM conversion_jobs ORDER BY id').all();\n"
        "const out={};\n"
        "for(const r of rows) out[r.movie_id]=[r.status,r.progress||0,r.id];\n"
        "console.log(JSON.stringify(out));\n"
        "JS\n"
        "docker cp /tmp/js.js amber-cinema:/app/js.js >/dev/null 2>&1 && "
        "docker exec -w /app amber-cinema node /app/js.js; "
        "docker exec amber-cinema rm -f /app/js.js"
    )
    try:
        return {int(k): v for k, v in json.loads(remote).items()}
    except Exception:
        return {}


def main():
    ids = json.load(open(os.path.join(HERE, "convert_queue.json")))
    pw = env("ADMIN_PASSWORD")
    s = requests.Session()
    s.post(f"{BASE}/api/admin/login", json={"password": pw}, timeout=15).raise_for_status()

    done = {}
    if os.path.exists(LEDGER):
        done = json.load(open(LEDGER))

    print(f"  serial conversion of {len(ids)} films")
    remaining = [i for i in ids if str(i) not in done]
    print(f"  already recorded: {len(done)}   remaining: {len(remaining)}")

    idle_rounds = 0
    while True:
        st = job_states()
        running = [m for m, v in st.items() if v[0] == "running"]

        # record anything that has finished
        for m in list(remaining):
            v = st.get(m)
            if not v:
                continue
            status, prog, jid = v
            if status == "done":
                done[str(m)] = "done"
                json.dump(done, open(LEDGER, "w"), indent=2)
                remaining.remove(m)
                print(f"  movie {m:<4} DONE")
            elif status == "failed" and m not in running:
                # a failure we did not cause is worth retrying once
                done.pop(str(m), None)

        if not remaining:
            print("  all films converted")
            break

        if running:
            m = running[0]
            prog = st[m][1]
            print(f"  running: movie {m}  {prog}%   ({len(remaining)} left)", flush=True)
            time.sleep(120)
            idle_rounds = 0
            continue

        # nothing running -> queue the next one
        m = remaining[0]
        try:
            r = s.post(f"{BASE}/api/admin/movies/{m}/convert", timeout=60)
            if r.status_code in (200, 201, 202):
                print(f"  queued movie {m}  ({len(remaining)} left)")
            else:
                print(f"  movie {m}: HTTP {r.status_code} {r.text[:80]}")
        except Exception as e:
            print(f"  movie {m}: {type(e).__name__}")
        time.sleep(20)

        # guard against a job that never leaves 'queued'
        idle_rounds += 1
        if idle_rounds > 30:
            print("  no progress for 30 rounds — stopping")
            break


if __name__ == "__main__":
    main()

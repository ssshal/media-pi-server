#!/usr/bin/env python3
"""Convert the not-yet-browser-safe films, ONE AT A TIME, on the Pi itself.

Why this exists
---------------
`POST /api/admin/movies/:id/convert` is fire-and-forget: it inserts a job row and
starts its own async ffmpeg. Its comment says "deliberately one job at a time",
but nothing enforces that — the only guard stops the *same* film being queued
twice. Queueing 12 films therefore starts 12 concurrent ffmpeg processes.

That is exactly what happened on 2026-10-30: twelve jobs started within five
seconds, drove the Pi into swap, and were all SIGTERM'd two minutes later. Eleven
recorded a failure; one (The Bourne Identity) never got the chance and sat at
"running" for seven weeks, leaving a 1.24 GB half-written MP4 behind.

This wrapper keeps exactly one job in flight: it queues the next film only once
the previous job has left 'queued'/'running'.

The transcode is a ONE-TIME, offline job. It writes `<slug>-web.mp4` next to the
original, repoints the catalogue at it, and deletes the source. Playback then
serves that finished file with a plain read — see routes/stream.ts, which has no
ffmpeg in it at all. Nothing is transcoded while a viewer watches.

Runs on the Pi so it outlives the shell that started it:

    nohup python3 /home/sss/convert_serial.py > /home/sss/convert-serial.log 2>&1 &
"""
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1"
ENV = "/home/sss/media-server/.env"
QUEUE = [36, 37, 38, 39, 40, 41, 53, 54, 55, 56, 65, 68]

POLL_SECONDS = 60
# A single 170-minute film at the measured 0.08-0.21x realtime is up to ~17
# hours. Give each job a generous ceiling before declaring it wedged.
JOB_TIMEOUT_HOURS = 24


def log(msg):
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


def admin_password():
    with open(ENV) as fh:
        for line in fh:
            if line.startswith("ADMIN_PASSWORD="):
                return line.split("=", 1)[1].strip()
    raise SystemExit("ADMIN_PASSWORD not found in " + ENV)


class Api:
    def __init__(self, password):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar)
        )
        self._post("/api/admin/login", {"password": password})

    def _post(self, path, payload):
        req = urllib.request.Request(
            BASE + path,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with self.opener.open(req, timeout=120) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")
            try:
                return e.code, json.loads(body)
            except Exception:
                return e.code, {"raw": body}

    def _get(self, path):
        try:
            with self.opener.open(BASE + path, timeout=60) as r:
                return r.status, json.loads(r.read() or b"[]")
        except urllib.error.HTTPError as e:
            return e.code, {"raw": e.read().decode(errors="replace")}

    def convert(self, movie_id):
        return self._post(f"/api/admin/movies/{movie_id}/convert", {})

    def jobs(self):
        return self._get("/api/admin/jobs")

    def titles(self):
        """id -> title. There is no GET /movies/:id, so read the list once."""
        _, rows = self._get("/api/admin/movies?limit=500")
        if isinstance(rows, dict):
            rows = rows.get("movies") or rows.get("items") or []
        return {m["id"]: m.get("title") or m.get("slug") for m in rows}


def newest_job_for(jobs, movie_id):
    """Jobs come back newest first."""
    for j in jobs:
        if j.get("movie_id") == movie_id:
            return j
    return None


def main():
    api = Api(admin_password())
    log(f"serial conversion: {len(QUEUE)} films queued")

    try:
        titles = api.titles()
    except Exception as e:
        log(f"could not read titles ({e}); continuing with ids only")
        titles = {}

    done, failed = [], []

    for n, movie_id in enumerate(QUEUE, 1):
        title = titles.get(movie_id, f"movie {movie_id}")
        log(f"[{n}/{len(QUEUE)}] queuing {movie_id} — {title}")

        code, res = api.convert(movie_id)
        if code == 409:
            log("    already queued/running — waiting on it instead")
        elif code not in (200, 201, 202):
            log(f"    !! HTTP {code}: {str(res)[:200]}")
            failed.append(movie_id)
            continue

        # Wait for THIS film's job to finish before touching the next one.
        deadline = time.time() + JOB_TIMEOUT_HOURS * 3600
        last_line = ""
        while True:
            time.sleep(POLL_SECONDS)
            _, jobs = api.jobs()
            job = newest_job_for(jobs, movie_id)

            if job is None:
                log("    no job row yet — still waiting")
            else:
                st = job.get("status")
                pct = job.get("progress") or 0
                line = f"    {st} {pct:.0f}%"
                if line != last_line:
                    log(line)
                    last_line = line

                if st == "done":
                    log("    DONE")
                    done.append(movie_id)
                    break
                if st == "failed":
                    log(f"    FAILED: {str(job.get('message'))[:300]}")
                    failed.append(movie_id)
                    break

            if time.time() > deadline:
                log(f"    !! no progress for {JOB_TIMEOUT_HOURS}h — moving on")
                failed.append(movie_id)
                break

    log("")
    log(f"finished: {len(done)} converted, {len(failed)} failed")
    if failed:
        log(f"failed ids: {failed}")
    log("all films processed")


if __name__ == "__main__":
    sys.exit(main())

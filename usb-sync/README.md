# usb-sync — copying the USB library onto the Pi

Scratch work for the 2026-10-30 transfer of the 70 GB USB drive
(`/Volumes/NO NAME`) onto `entertainment.local`.

**This directory is not committed.** Add `usb-sync/` to the root `.gitignore`
if you want that enforced rather than assumed.

## Why it is not just `cp`

The app does not refuse duplicates:

- **Films** — `ingestFile` names files `slugify(title-year).mp4` and silently
  appends `-2` on a collision, so a re-upload produces `bholaa-2023-2.mp4`.
- **Music** — filenames are `slug-<crypto.randomUUID8>.mp3`, so the filename
  carries **no identity at all**. Hash or DB metadata are the only real keys.

So dedup happens *here*, before anything is uploaded.

## The pipeline

| Step | Script | What it does |
|---|---|---|
| 1 | `classify_music.py` | SHA-256 both libraries, classify each mp3 new / duplicate / review |
| 2 | `upload_music.py` | Chunked-upload API (`kind=track`) → `/api/admin/uploads` + `/complete` |
| 3 | `resolve_films.py` | Parse filenames → TMDB `search/movie`, disambiguate on **runtime** |
| 4 | `build_film_plan.py` | Resolution → upload plan with `tmdbId` + `categoryId` per file |
| 5 | rsync | Films → `/mnt/nvme/inbox` (resumable) |
| 6 | `import_films.py` | `POST /api/admin/inbox/import` per film — server does TMDB + artwork + ffprobe |
| 7 | `watch_and_import.sh` | Polls the inbox and runs step 6 as files arrive |
| 8 | `report.py` | Plain-English summary of what went in and what was skipped |

`ocr.swift` is a macOS Vision OCR helper. It exists because three files could
not be identified by name: a scene release whose only metadata was a pirate
watermark, a film whose filename named the *wrong* film, and one whose runtime
disagreed with TMDB. Extracting a frame and reading the title card settled all
three — see `report.py` output.

## Key files

- **`film_files_left.txt`** — the 32 films not yet transferred. Feed to rsync
  with `--files-from` to resume.
- `film_plan.json` — the authoritative plan: file → tmdbId, categoryId, title.
- `films_imported.json` — ledger of completed imports; makes re-runs idempotent.
- `music_uploaded.json` — same for the 40 uploaded tracks.
- `films_on_pi.json` — the 9 films already present (verified by size + hash).
- `film_resolution.json` — every TMDB candidate considered, with its score.

## Resuming after an interruption

```sh
rsync -a --partial --files-from=usb-sync/film_files_left.txt \
  -e "ssh -i ~/.ssh/pi_ed25519 -c aes128-gcm@openssh.com" \
  "/Volumes/NO NAME/" sss@entertainment.local:/mnt/nvme/inbox/
```

Then re-run `python3 usb-sync/import_films.py` (or `watch_and_import.sh`).
Both skip anything already in the ledger, so they are safe to re-run.

## Gotchas found the hard way

- **macOS rsync is `openrsync`** (2.6.9-compatible). No `--append-verify`, no
  `--info=progress2`. Only `-a --partial --files-from` are safe.
- **The Pi is on WiFi** (`eth0` down), so ~13 MB/s and ~86 min for 70 GB.
  Parallel streams are *slower* (9.8 MB/s) — do not bother.
- **The container's DNS is flaky** (`ENOTFOUND` from Docker's 127.0.0.11),
  which makes `image.tmdb.org` artwork downloads fail intermittently. The
  import still succeeds; artwork is best-effort. Re-fetch per film with
  `POST /api/admin/movies/:id/artwork/:kind/tmdb`.
- **`PATCH /api/admin/movies/:id` cannot change `slug`** — it is not in the
  endpoint's editable list, so a wrong slug (and its artwork filename) is
  permanent without a delete-and-re-import.

# 01 — Deployment Target & Hardware Sizing

> **Correction:** an earlier revision of this document described the Raspberry Pi
> that runs a seat-control system. That was a **different project**. This media
> server gets its **own dedicated Pi, a fresh SD card and a fresh Raspberry Pi OS
> install**. The two projects are independent: they do not communicate, share
> storage, or share a network service.

---

## Target hardware

| | Recommended |
|---|---|
| Board | **Raspberry Pi 5, 4 GB** (8 GB is comfortable if buying new) |
| OS | **Raspberry Pi OS 64-bit (Bookworm or newer)** — a clean install |
| Storage | **SD card for the OS** + **USB 3.0 SSD for the library** |
| Network | **Wired Ethernet** if at all possible |

The software runs fine on a 4 GB Pi 5. The 8 GB recommendation is only about
comfort during background conversions.

## Why the storage split matters

A 64 GB SD card holds roughly **8–15 films at 1080p**. More importantly, SD cards
have limited write endurance, and writing multi-gigabyte film files to one
repeatedly will wear it out.

**Recommended layout on the Pi:**

    /                        SD card   — OS, Docker, the container
    /mnt/media/library       SSD       — the films
    /mnt/media/inbox         SSD       — the watch folder for bulk imports
    /mnt/media/cache         SSD       — posters, backdrops, cast photos
    /mnt/media/db            SSD       — SQLite database

Every large or frequently-written file lands on the SSD; only the OS and the
Docker image live on the SD card, and those are written rarely.

## The hardware constraint that shapes the design

The Pi 5 has **no hardware H.264 encoder**. It can *decode* video, but it cannot
*encode* it in real time. On four CPU cores, live transcoding is not viable.

This is why the architecture is built around **direct play**: films are stored in
a browser-friendly format and the server's only job is to hand bytes to the viewer
over HTTP Range requests. That costs roughly 1% of one core per stream, which is
what allows several people to watch at once.

Files that are *not* browser-friendly (MKV, HEVC, AC3 audio) get a **one-off
background conversion** with ffmpeg at low priority — never a live one.

## Sizing guide

| Typical file | Size | On a 64 GB SD | On a 1 TB SSD |
|---|---|---|---|
| 1080p H.264 (~5 Mbps) | 4 GB / 2 h | ~14 films | ~240 films |
| 1080p H.264 (high bitrate) | 8 GB / 2 h | ~7 films | ~120 films |
| 4K H.265 (~20 Mbps) | 20 GB / 2 h | ~3 films | ~48 films |

## Network and concurrency

A 1080p stream costs roughly **4–8 Mbps per viewer**.

| Connection | Comfortable simultaneous 1080p viewers |
|---|---|
| Pi 5 Wi-Fi (802.11ac) | ~4–8 |
| Pi 5 Gigabit Ethernet | ~30+ (far more than the CPU needs) |

The Pi 5 has gigabit Ethernet built in. **Wired is the single best upgrade** for
multi-viewer reliability, and it is free.

## Limitations to keep in mind

- **No real-time transcoding.** By design, see above.
- **Conversion is slow but rare.** A 2-hour 1080p film takes roughly 1.5–3 hours
  to convert on a Pi 5. It happens once, in the background, at low priority.
- **4K**: the server stores and serves it, but direct-playing 4K over Wi-Fi will
  stutter and browser codec support varies. 1080p masters are recommended.
- **SD card wear**: keep the database and media on the SSD, as above.
- **Address stability**: the Pi's IP can change on DHCP. Give it a static lease in
  your router, or reach it at `raspberrypi.local`. Port **8080** is the default.

## Installing on the Pi

    # On the Pi (Docker is not installed on a fresh Raspberry Pi OS image):
    curl -fsSL https://get.docker.com | sh
    sudo usermod -aG docker $USER     # then log out and back in

    # Prepare the SSD layout
    sudo mkdir -p /mnt/media/{library,inbox,cache,db}
    sudo chown -R 1000:1000 /mnt/media

    # Deploy (builds natively for arm64, no emulation)
    ./scripts/deploy-pi.sh

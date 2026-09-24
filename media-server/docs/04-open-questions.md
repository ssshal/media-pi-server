# 04 — Open Questions & Decisions Needed

Answering these sharpens the plan. **None of them block Phase 1** — I have marked
a recommended default for each, so "go with your recommendations" is a valid reply.

---

## A. Hardware & deployment

**A1. Is there a USB SSD we can attach?** *(Recommended: yes if at all possible)*
A 500 GB–1 TB USB 3.0 SSD gives room for a real library and protects the SD card
from multi-GB write wear. Without it we are capped at roughly 8–15 films on 51 GB.
→ *Default if no SSD: proceed on SD with a 5 GB free-space reserve and loud warnings.*

**A2. Can the Pi use Ethernet instead of Wi-Fi?** *(Recommended: yes)*
The Pi 5 has gigabit Ethernet but is currently on Wi-Fi with `eth0` down. Wired
roughly quadruples how many people can watch at once and removes stutter.
→ *Default if Wi-Fi only: build an optional pre-generated 720p quality tier.*

**A3. Should the media server live on this Pi at all?**
**Resolved:** this project runs on its own dedicated Pi with a fresh SD card and
a clean OS install, fully independent of any other system.

**A4. Static IP / DHCP reservation?** The Pi's address moved from 10.0.80.3 to
10.0.80.38. I will use `raspberrypi.local` everywhere, but a reservation in your
router would make links stable. *(Recommended: yes.)*

## B. Library content

**B1. How many films, and typical file size?** Roughly how many to start, and
what resolution — 1080p, 4K, or a mix? *(This drives the storage and Wi-Fi sizing.)*

**B2. What formats are your files?** MP4, MKV, AVI, HEVC/H.265? MKV and HEVC both
need one-off background conversion before browsers can play them. *(Recommended:
MP4/H.264 is ideal; anything else is handled but costs conversion time.)*

**B3. Do you want 4K support?** Direct-play only. It will work on a wired network
and a strong client; over Wi-Fi it will likely stutter. *(Recommended: 1080p
masters; mark 4K files as "high bandwidth" in the UI.)*

**B4. Subtitles?** Do you want .srt/.vtt support — single language, or switcher for
multiple? *(Recommended: yes, with multi-language switcher; srt auto-converts to vtt.)*

**C. Metadata**

**C1. Do you want TMDB auto-fill?** Paste a free TMDB API key and typing a title
auto-retrieves poster, backdrop, synopsis, year, runtime, genres, **and the full
cast list with photos** — which directly satisfies your "actors, actress" need with
almost no typing. *(Recommended: yes — it is the biggest time-saver in the product.)*
→ *Default if no: fully manual entry with your own poster uploads.*

**C2. Manual overrides?** TMDB data is occasionally wrong. I will always let the
admin edit any auto-filled field. *(Recommended: yes, always.)*

## D. Access & security

**D1. Admin password — one shared password?** *(Recommended: yes, one password in
a deploy env var, changeable in Settings.)*
→ *Alternative: a "trusted network mode" toggle with no password at all. I will
not make that the default.*

**D2. LAN-only, or reachable from the internet later?** *(Recommended: LAN-only
now; add a Cloudflare Tunnel or WireGuard later if you want remote viewing — never
by opening a router port.)*

**D3. Should the admin URL be hidden?** e.g. served on `/admin-x7k2` instead of
`/admin` to reduce casual discovery. *(Recommended: optional, low value, but easy.)*

## E. Product behaviour

**E1. Continue watching — is per-device acceptable?** No login means history
belongs to a browser, not a person.

**E2. Do you want the optional sync code?** A short code like `BLUE-7K4Q` that
carries your watch history to another device, with no account.
*(Recommended: build it, ship it off by default, let you enable it in Settings.)*

**E3. Multiple viewers at once — what is realistic?** A rough number (2, 5, 10?)
lets me size the network and quality tiers properly.

**E4. Should viewers be able to download the original file?** Off by default —
it is a streaming site. *(Recommended: off.)*

**E5. Should the admin be able to see who is watching?** The plan includes a live
viewer count and activity stream, anonymised to device keys. *(Recommended: yes,
count and film titles only — no personal data exists to show.)*

## F. Design

**F1. Is the "Obsidian Cinema" direction right?** See
[03-design-system.md §8](03-design-system.md) for the written hero description.
React to that paragraph — it is the cheapest possible place to change the design.

**F2. Accent colour.** Default is electric violet (`#7c5cff`) with a cyan
partner. Alternatives worth offering as presets: **amber/gold** (warmer, more
classic), **cyan/teal** (cooler, more sci-fi), **crimson** (bolder, more dramatic).
The admin gets a live preview picker either way. *(Recommended: violet default,
all four as switchable presets.)*

**F3. Site name and branding?** Anything you want displayed, plus a logo?

**F4. How much 3D and motion?** I have proposed "well-lit and expensive, never
distracting". If you want it **more** intense — heavier particles, constant
ambient motion, more dramatic transitions — say so and I will dial it up.

**F5. Light mode?** The plan is dark-only, which suits a cinema product.
*(Recommended: dark-only, with Lite mode as the accessibility escape hatch.)*

## G. Scope & process

**G1. Anything missing from your requirements list?** Things people usually want
later, worth deciding now: TV series/episodes, music, photo galleries, playlists,
"recommended for you", in-browser transcoding-free downloads, mobile app, casting
to a TV, and scheduled library scans.

**G2. Build order preferences?** I proposed foundations → ingest → public site →
player → admin → polish. If you would rather see the *visual design* first to
validate the look, I can reorder to prove the UI early against sample data.

**G3. How do you want to review progress?** Screenshots, a live URL on the Pi at
each checkpoint, or both. *(Recommended: live URL plus screenshots.)*

---

## Fastest path forward

If you would rather not answer everything now, reply with just these, and I can
start on Phase 1:

1. **A1** — USB SSD: yes or no?
2. **A3** — reuse this Pi, or a separate one?
3. **C1** — TMDB auto-fill: yes or no?
4. **F1/F2** — is the design direction right, and which accent colour?
5. **B1/B2** — roughly how many films, and what format are they?

Everything else I can default sensibly and revise as we go.

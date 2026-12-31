# YTM Smart Shuffle

[English](./README.md) | [简体中文](./README.zh-CN.md)

**Spotify-style True Smart Shuffle for YouTube Music** — genuine full-playlist random playback with personalized song recommendations woven into your queue, without modifying your original playlists or likes.

> **Current Release:** `v0.3.0` — Spotify-grade True Smart Shuffle (full-playlist >25-track deck sampling, artist anti-clustering, cross-session start-track rotation, atomic queue replacement, and smooth audio transition fading).

## What It Does

When you play or shuffle a playlist on YouTube Music with Smart Shuffle active, YTM Smart Shuffle performs a **true client-side shuffle across your entire playlist** (including songs beyond YouTube Music's initial 25-track DOM window), starts on a genuinely random opening song every time, spaces apart consecutive songs by the same artist, and weaves personalized YouTube Music recommendations into your temporary playback queue at a configurable interval (default: `3:1`).

```text
True-shuffled playlist queue:  M → C → K → B → H → E
Smart Shuffle queue:           M → C → K → R1 → B → H → E → R2
                                           ^^                ^^
                                           Recommended tracks
```

- **True Spotify-style randomness:** Uses Web Crypto (`crypto.getRandomValues`) Fisher-Yates shuffling, full-playlist `/browse` deck sampling without replacement (`#1..#1,200+`), artist anti-clustering, and persisted cross-session start-track memory so clicking Play/Shuffle never starts on Track #1 and Track #2 repeatedly.
- **Non-destructive:** Only modifies the temporary playback queue. Never edits your playlists, library, or likes.
- **Native YouTube Music recommendations:** Reuses YouTube Music's own Playlist Radio (`RDAMPL`) with automatic fallback to Seed-Track Radio (`RDAMVM`) — no external servers or custom ML backend.
- **Privacy-first:** Scoped strictly to `https://music.youtube.com/*` and `chrome.storage.local`. Zero credential extraction, zero telemetry, zero external uploads.
- **Lightweight & Open Source:** Pure TypeScript Chrome Manifest V3 extension, MIT licensed.

## Features (`v0.3.0`)

| Feature | Status |
| --- | --- |
| 3-state native Shuffle button takeover (Sequential → Shuffle → Smart Shuffle) | Implemented & Verified |
| Spotify-grade True Shuffle (Web Crypto + artist anti-clustering + full >25-track deck) | Implemented & Verified |
| Verified random starter song across all playlist Play / Shuffle buttons & menus | Implemented & Verified |
| Configurable recommendation interval (1–10, default `3:1`) + one-click Reshuffle Now | Implemented & Verified |
| Distinct visual badge (`✦ Smart` / `✦ 推荐`) for recommended tracks | Implemented & Verified |
| Optional smooth track transition audio fade (1–8s) | Implemented & Verified |
| Recommendation deduplication, full-playlist filtering & 7-day history | Implemented & Verified |
| Clean restore when disabling Smart Shuffle (unplayed recs only) | Implemented & Verified |
| English & Simplified Chinese UI + Dark/Light theme | Implemented & Verified |

## Installation (Chrome Developer Mode)

### Prerequisites
- Node.js 18+ and npm
- Google Chrome (or Chromium-based browser)

### Build from Source
```bash
git clone https://github.com/smallwatermelonx/ytm-smart-shuffle.git
cd ytm-smart-shuffle
npm install
npm run build
```

This generates the ready-to-load unpacked extension in `dist/`.

### Load into Chrome
1. Open `chrome://extensions/` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/` directory (or click the **Reload** icon on the extension card after `git pull && npm run build`).
4. Open [https://music.youtube.com](https://music.youtube.com) and start playing any playlist.

## Verification & Testing

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Unit tests + synthetic scenario tests
npm run build       # Production MV3 bundle -> dist/
```

See [docs/M0_REPORT.md](./docs/M0_REPORT.md) and [docs/ACCEPTANCE_REPORT.md](./docs/ACCEPTANCE_REPORT.md) for real-browser verification notes.

## Known Limitations & Distribution Policy Notice

- **Local / Developer-Mode Personal Utility (`v0.x`):** Interacts with YouTube Music Web client internals (`ytmusic-app.queue.store`) and same-origin undocumented Innertube endpoints (`/youtubei/v1/next`, `/youtubei/v1/music/get_queue`, `/youtubei/v1/browse`). Intended strictly for local Chrome Developer Mode personal use — not yet cleared for Chrome Web Store public distribution.
- If YouTube Music changes internal structures, the extension degrades gracefully to native playback.
- For Liked Songs (`LM`) or private playlists where Playlist Radio (`RDAMPL`) is unavailable, recommendations automatically fall back to Seed-Track Radio (`RDAMVM`).

## Documentation

- [M0 Feasibility Verification Report](./docs/M0_REPORT.md)
- [Architecture Design](./docs/ARCHITECTURE.md)
- [Development Roadmap](./docs/ROADMAP.md)
- [M3 Acceptance Report](./docs/ACCEPTANCE_REPORT.md)
- [Agent & Contributor Guidelines](./AGENTS.md)

## License

[MIT](./LICENSE)

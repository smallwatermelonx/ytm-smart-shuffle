# YTM Smart Shuffle

[English](./README.md) | [简体中文](./README.zh-CN.md)

**Spotify-style Smart Shuffle for YouTube Music** — discover new songs while shuffling your playlists, without modifying your original playlists or likes.

> **Project Status:** Phase 1 (`v0.1.0`) implemented and verified via unit tests, synthetic scenario tests, and real-browser acceptance on `https://music.youtube.com`. Ready for owner review before any Chrome Web Store release.

## What It Does

When you shuffle a playlist on YouTube Music, YTM Smart Shuffle weaves personalized YouTube Music recommendations into your temporary playback queue at a configurable interval (default: 1 recommended track for every 3 playlist tracks).

```text
Original shuffled queue:  A → D → B → F → C → E
Smart Shuffle queue:      A → D → B → R1 → F → C → E → R2
                                      ^^                ^^
                                      Recommended tracks
```

- **Non-destructive:** Only modifies the temporary playback queue. Never edits your playlists, library, or likes.
- **Native YouTube Music recommendations:** Reuses YouTube Music's own Playlist Radio (`RDAMPL`) with automatic fallback to Seed-Track Radio (`RDAMVM`) — no external servers or custom ML backend.
- **Privacy-first:** Scoped strictly to `https://music.youtube.com/*` and `chrome.storage.local`. Zero credential extraction, zero telemetry, zero external uploads.
- **Lightweight & Open Source:** Pure TypeScript Chrome Manifest V3 extension (~45 KB built bundle), MIT licensed.

## Phase 1 Features

| Feature | Status |
| --- | --- |
| Native sequential playback | Implemented |
| Native shuffle playback | Implemented |
| Smart Shuffle mode | Implemented & Verified |
| Configurable recommendation interval (1–10, default `3:1`) | Implemented & Verified |
| Distinct visual badge (`✦ Smart` / `✦ 推荐`) for recommended tracks | Implemented & Verified |
| Recommendation deduplication, playlist filtering & 7-day history | Implemented & Verified |
| Clean restore when disabling Smart Shuffle (unplayed recs only) | Implemented & Verified |
| Local settings persistence (`chrome.storage.local`) | Implemented & Verified |
| English & Simplified Chinese UI + Dark/Light theme | Implemented & Verified |

## Installation (Chrome Developer Mode)

### Prerequisites
- Node.js 20+ and npm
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
3. Click **Load unpacked** and select the `dist/` directory.
4. Open [https://music.youtube.com](https://music.youtube.com) and start playing any playlist.

## Usage

- **In-Player Toggle:** Click the Smart Shuffle icon (shuffle arrows with a sparkle) next to the native Shuffle button in the YouTube Music player bar to turn Smart Shuffle on or off.
- **Recommended Track Identification:** Extension-inserted tracks in the *Up Next* queue are highlighted with a subtle accent border and a `✦ Smart` / `✦ 推荐` pill badge.
- **Settings Popup:** Click the YTM Smart Shuffle toolbar icon to adjust recommendation frequency (`1:1` to `10:1`, default `3:1`), switch language (`Auto` / `English` / `简体中文`), inspect live session status, or clear local recommendation history.

## Verification & Testing

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Unit tests (19) + synthetic scenario tests (4)
npm run build       # Production MV3 bundle -> dist/
```

See [docs/M0_REPORT.md](./docs/M0_REPORT.md) and [docs/ACCEPTANCE_REPORT.md](./docs/ACCEPTANCE_REPORT.md) for real-browser verification evidence and known compatibility notes.

## Known Limitations & Distribution Policy Notice

- **Local / Developer-Mode Personal Utility (v0.1.x):** The current implementation interacts with YouTube Music Web client internals (`ytmusic-app.queue.store`) and same-origin undocumented Innertube endpoints (`/youtubei/v1/next`, `/youtubei/v1/music/get_queue`, `/youtubei/v1/browse`). Because YouTube's Developer Policies restrict unauthorized reliance on undocumented APIs, **v0.1.x is intended strictly for local Chrome Developer Mode testing and personal use** — not yet cleared for Chrome Web Store public distribution.
- If YouTube Music changes internal structures, the extension degrades gracefully to native playback.
- Supports both `ytmusic-player-bar` and `ytmusic-miniplayer` layouts; future A/B UI experiments may require selector updates.
- For Liked Songs (`LM`) or private playlists where Playlist Radio (`RDAMPL`) is unavailable, recommendations automatically fall back to Seed-Track Radio (`RDAMVM`).

## Out of Scope for Phase 1

- Custom ML recommendation models or AI music analysis
- Cloud sync or external user accounts
- Standalone music player or playlist migration tools
- Ad blocking or membership bypass
- Mobile clients or automated Chrome Web Store publishing

## Documentation

- [M0 Feasibility Verification Report](./docs/M0_REPORT.md)
- [Architecture Design](./docs/ARCHITECTURE.md)
- [Development Roadmap](./docs/ROADMAP.md)
- [M3 Acceptance Report](./docs/ACCEPTANCE_REPORT.md)
- [Agent & Contributor Guidelines](./AGENTS.md)

## License

[MIT](./LICENSE)

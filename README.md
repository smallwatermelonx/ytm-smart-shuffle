# YTM Smart Shuffle

[English](./README.md) | [简体中文](./README.zh-CN.md)

**Spotify-style Smart Shuffle for YouTube Music** — discover new songs while shuffling your playlists, without modifying your original playlists or likes.

> **Project Status:** Active Phase 1 development. Features marked as *Planned* below are not yet available until their corresponding milestone is completed and verified.

## What It Does

When you shuffle a playlist on YouTube Music, YTM Smart Shuffle weaves personalized YouTube Music recommendations into your temporary playback queue at a configurable interval (default: 1 recommended track for every 3 playlist tracks).

```text
Original shuffled queue:  A → D → B → F → C → E
Smart Shuffle queue:      A → D → B → R1 → F → C → E → R2
                                      ^^                ^^
                                      Recommended tracks
```

- **Non-destructive:** Only modifies the temporary playback queue. Never edits your playlists, library, or likes.
- **Privacy-first:** No backend servers, no account credential extraction, no telemetry. All settings and recent recommendation history stay in local Chrome storage.
- **Lightweight & Open Source:** Built from scratch in TypeScript as a Chrome Manifest V3 extension under the MIT License.

## Phase 1 Features

| Feature | Status |
| --- | --- |
| Native sequential playback | Planned (M2) |
| Native shuffle playback | Planned (M2) |
| Smart Shuffle mode | Planned (M1–M2) |
| Configurable recommendation interval (default: 3:1) | Planned (M1–M2) |
| Distinct visual badge for recommended tracks | Planned (M2) |
| Recommendation deduplication & playlist filtering | Planned (M1) |
| Clean restore when disabling Smart Shuffle | Planned (M1–M2) |
| Local settings persistence (`chrome.storage.local`) | Planned (M1) |
| English & Simplified Chinese UI | Planned (M2) |

## Out of Scope for Phase 1

- Custom ML recommendation models or AI music analysis
- Cloud sync or external user accounts
- Standalone music player or playlist migration tools
- Ad blocking or membership bypass
- Mobile clients or automated Chrome Web Store publishing

## Documentation

- [Architecture Design](./docs/ARCHITECTURE.md)
- [Development Roadmap](./docs/ROADMAP.md)
- [Agent & Contributor Guidelines](./AGENTS.md)

## Development & Installation

Build and Chrome Developer Mode installation instructions will be added once the M2 extension build is ready.

## License

[MIT](./LICENSE)

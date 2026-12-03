# Phase 1 Acceptance & Verification Report (M3)

**Date:** 2026-12-03  
**Version:** `0.1.0`  
**Extension Target:** Chrome Manifest V3 (`dist/`), scoped to `https://music.youtube.com/*`

Verification is strictly separated into three tiers in accordance with `AGENTS.md`.

---

## Tier 1: Unit Tests (`tests/unit/`)

Command: `npm test` (`vitest run`) — **19 / 19 passed**

| Test Suite | Coverage | Result |
| --- | --- | --- |
| `tests/unit/smart-shuffle-engine.test.ts` | Exact `3:1` scheduling (`A→D→B→R1→F→C→E→R2`), interval `1`, small-batch lookahead cap on 120-track playlist, anti-double-insertion, lookback cadence preservation on skip, `isGenerating`/empty queue guard, batch dedup, descending unplayed-only removal | **8 / 8 PASS** |
| `tests/unit/recommendation-provider.test.ts` | Native ranking preservation, filtering of playlist/queue/recent/session IDs, continuation token pagination on `RDAMPL`, fallback to `RDAMVM` seed-track radio on error or Liked Songs (`LM`), graceful degradation when all sources fail | **4 / 4 PASS** |
| `tests/unit/playlist-adapter.test.ts` | Unwrapping `playlistPanelVideoRenderer` & `playlistPanelVideoWrapperRenderer`, original queue signature stability vs native shuffle detection, representative seed selection | **3 / 3 PASS** |
| `tests/unit/storage.test.ts` | Interval clamping (`1–10`), invalid input normalization, 7-day TTL & 200-entry cap on recent history, `SettingsStore` CRUD, EN / zh-CN / auto i18n resolution | **4 / 4 PASS** |

---

## Tier 2: Synthetic / Integration Tests (`tests/synthetic/scenarios.test.ts`)

Command: `npm test` (`vitest run`) — **4 / 4 passed**

| Scenario | Verified Behavior | Result |
| --- | --- | --- |
| Small (5-track) & Large (300-track) playlists | Small playlist inserts 1 track at index 3; 300-track playlist caps initial insertion to `lookaheadSlots = 2` (dynamic small-batch insertion) | **PASS** |
| Continuous playback, rapid skips & repeated enable/disable | Disabling while playing a recommended track keeps the active track playing, removes only unplayed extension-inserted tracks, and re-enabling inserts fresh non-duplicate tracks | **PASS** |
| Manual user queue edits | Respects user manual removal/reordering without overwriting user choices or duplicating removed recommendations | **PASS** |
| Liked Songs (`LM`) & network failure fallback | `LM` automatically uses seed-track radio (`RDAMVM`); offline / 503 errors degrade silently to normal playback with zero exceptions | **PASS** |

---

## Tier 3: Real-Browser Acceptance (Unpacked `dist/` Extension on Live `https://music.youtube.com`)

**Environment:** Chromium-based browser loading the real built `dist/` unpacked extension via `--load-extension`, navigating live `https://music.youtube.com` with audio muted and zero page/console errors (`console_errors: []`).

| Acceptance Criterion | Live Observed Result | Verdict |
| --- | --- | --- |
| Trusted Types CSP compatibility | Zero `innerHTML` usage (`createElementNS` SVG & badge DOM construction); extension loaded cleanly with `console_errors: []` | **PASS** |
| UI button injection & idempotency | Exactly `1` Smart Shuffle toggle button injected adjacent to native Shuffle; remained `1` after full page reload and playlist switch | **PASS** |
| Enable Smart Shuffle (`3:1` ratio & style match) | On *1980s Western Classics* (104 tracks), queue updated `25 → 27` with style-matched tracks inserted at exact indices `3` (*Sirius* — The Alan Parsons Project) and `7` (*Smalltown Boy* — Bronski Beat), both visibly badged with `✦ 推荐` and mint-emerald accent border | **PASS** |
| Disable Smart Shuffle (clean restore & non-interruption) | Queue restored `27 → 25`, `remainingUnplayedInserted: 0`, `badgeCount: 0`, playback progressed uninterrupted (`4.22s → 7.21s`, `uninterrupted_on_disable: true`) | **PASS** |
| Switch to different-genre playlist | Switching to a modern pop hits playlist reset candidate context and inserted genre-matched recommendations at `idx 3` (*As It Was*) and `idx 7` (*Let Alone The One You Love*) with `badgeCount: 2` | **PASS** |
| Original playlist integrity | Only client-side Redux queue (`ADD_ITEMS` / `REMOVE_ITEM`) and read-only `/next` + `/music/get_queue` calls executed; zero playlist mutation APIs called | **PASS** |
| Privacy & permissions | Manifest requests only `storage` + `https://music.youtube.com/*`; zero credential extraction, zero external servers | **PASS** |

---

## Known Limitations & Compatibility Notes

1. **YouTube Music Web Client Internals:** Queue reading/mutation relies on YouTube Music's client-side Redux store (`ytmusic-app.queue.store`) and same-origin `/youtubei/v1/next` + `/youtubei/v1/music/get_queue`. If Google changes internal Redux action payloads or DOM structure in a future web release, the extension is designed to fail safely and leave native playback unaffected until updated.
2. **Dual Player Bar Layouts (A/B Experiment):** YouTube Music actively serves both `ytmusic-player-bar` and `ytmusic-miniplayer`. Both selectors are supported; however, future layout experiments may require updating the anchor selector in `src/page/ui-injector.ts`.
3. **Signed-Out / Private / Liked Songs (`LM`) Playlists:** Playlist Radio (`RDAMPL`) works best on public/standard playlists. For Liked Songs (`LM`) or private playlists where `RDAMPL` returns empty or errors, the provider automatically falls back to Seed-Track Radio (`RDAMVM`) using representative tracks from the active queue.
4. **Native Shuffle Re-Click:** Clicking YouTube Music's native Shuffle button regenerates the entire playback queue server-side. When Smart Shuffle is enabled, the controller detects the queue regeneration and re-inserts fresh upcoming recommendations automatically.
5. **Signed-In Personal Playlists:** Automated real-browser tests in this report were executed against public playlists without storing or touching any personal Google account credentials; project owner final acceptance should also spot-check personal private playlists and Liked Songs in an authenticated Chrome profile.

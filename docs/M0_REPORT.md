# M0 Feasibility Verification Report

**Date:** 2026-12-03  
**Target:** Live YouTube Music Web Client (`https://music.youtube.com`)  
**Environment:** Real Google Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) + Antigravity Built-in Browser (public playlist `RDCLAK5uy_lMzHW51iFg1Kx0d_2EHpzbOgCrwtu8cgI`, 104 tracks; signed-out session, zero credentials extracted or stored).

---

## Executive Summary — The 5 M0 Exit Questions

| # | Question | Verdict | Evidence Summary |
| --- | --- | --- | --- |
| 1 | **Can we read the current playlist & playback state?** | **YES** | `document.querySelector('ytmusic-app').queue.store.getState().queue` exposes `items`, `selectedItemIndex`, `shuffleEnabled`, `repeatMode`, `isGenerating`, `nextQueueItemId`, and per-item `videoId`, `title`, `selected`, and `navigationEndpoint.watchEndpoint.playlistId`. |
| 2 | **Can we obtain native YouTube Music recommendations?** | **YES** | Same-origin `POST /youtubei/v1/next` using the page's own `ytcfg.get('INNERTUBE_CONTEXT')` and `credentials: 'same-origin'` returns **49 tracks** for Playlist Radio (`RDAMPL<playlistId>`) and **50 tracks** for Seed-Track Radio (`RDAMVM<videoId>`), both with `hasContinuations: true` and zero playback interruption (`video.currentTime` advanced continuously). |
| 3 | **Can we dynamically insert & remove tracks in the live queue?** | **YES** | Fetching a clean queue item via `POST /youtubei/v1/music/get_queue` (`{ videoIds: [id] }`) and dispatching `store.dispatch({ type: 'ADD_ITEMS', payload: { nextQueueItemId, index, items, shuffleEnabled: false, shouldAssignIds: true } })` inserts the track at the exact target index (`currentIndex + 3`), updates both Redux state and `ytmusic-player-queue-item` DOM immediately, plays cleanly on Next, and `REMOVE_ITEM` removes it cleanly without interrupting playback. |
| 4 | **Can we avoid modifying the user's original playlist?** | **YES** | All operations touch only the ephemeral client-side Redux playback queue (`ADD_ITEMS` / `REMOVE_ITEM`) and read-only recommendation endpoints (`/next`, `/music/get_queue`). No playlist edit, like, or library mutation APIs are ever called. |
| 5 | **Is this approach maintainable and suitable for public MIT release?** | **YES** | Uses standard Chrome MV3 (`MAIN` world page bridge + `ISOLATED` world content script), zero credential extraction, zero external servers, dual support for both `ytmusic-player-bar` and `ytmusic-miniplayer` A/B layouts, and graceful degradation to native playback if any YTM internal shape changes. |

---

## Detailed Findings

### M0-01: Existing Playback & Queue Mechanism

- **Dual Player Bar Layouts (A/B Experiment Observed):**
  - Across two live browser sessions on `music.youtube.com`, YouTube Music served both the classic `ytmusic-player-bar` and the newer `ytmusic-miniplayer` (`isMiniplayerEnabled`).
  - **Design implication:** UI injection must detect and adapt to both `ytmusic-player-bar` and `ytmusic-miniplayer`.
- **Queue Store & Controller (`ytmusic-app.queue`):**
  - `document.querySelector('ytmusic-app').queue` (also mirrored on `ytmusic-player-queue.queue` and `ytmusic-player-bar.queue`) exposes:
    - `.store`: Redux store with `getState()`, `dispatch()`, and `subscribe()`.
    - Helper methods: `getItems()`, `getCurrentItemIndex()`, `removeItem()`, `shuffle()`, `isGenerating()`, `isEmpty()`.
  - `store.getState().queue` contains: `items`, `automixItems`, `selectedItemIndex`, `shuffleEnabled`, `repeatMode`, `isGenerating`, `isInfinite`, `nextQueueItemId`, `header`, `watchNextType`.
  - Each item in `queue.items` wraps a renderer under either `playlistPanelVideoRenderer` or `playlistPanelVideoWrapperRenderer.primaryRenderer.playlistPanelVideoRenderer`.
  - Each `<ytmusic-player-queue-item>` DOM node exposes `.data` containing `videoId`, `title`, `selected`, `playlistSetVideoId`, enabling reliable badge matching even when album art URLs are served from `yt3.googleusercontent.com` instead of `i.ytimg.com/vi/<videoId>/`.
- **Native Shuffle Behavior:**
  - Triggering native Shuffle (`qObj.shuffle()` or clicking the Shuffle button) sends `POST /youtubei/v1/next`, sets `shuffleEnabled: true`, and **replaces the entire `queue.items` array** (verified: `beforeShuffleIds` completely replaced by new `afterShuffleIds`).
  - **Design implication:** `SmartShuffleEngine` must subscribe to Redux store updates, detect queue regeneration or playlist switches, and re-schedule recommendations cleanly.

### M0-02: Native Recommendation Sources

Tested three candidate sources without interrupting playback (`video.currentTime`: `5.50s → 7.92s`, `uninterrupted: true`):

1. **Playlist Radio (`RDAMPL<playlistId>`) via `/youtubei/v1/next`:**
   - Returned **49 tracks** with `hasContinuations: true`.
   - Style relevance for *1980s Western Classics*: *Imagine*, *Have You Ever Seen The Rain*, *Streets of Philadelphia*, *Sultans Of Swing*, *Thunderstruck*, *Sirius*.
   - **Selected as Primary Source** because it reflects the overall playlist vibe rather than a single track.
2. **Seed-Track Radio (`RDAMVM<videoId>`) via `/youtubei/v1/next`:**
   - Returned **50 tracks** with `hasContinuations: true`.
   - Style relevance for *Billie Jean*: *Beat It*, *Uptown Funk*, *Gimme! Gimme! Gimme!*, *Don't Stop 'Til You Get Enough*.
   - **Selected as Secondary / Fallback Source** when a playlist Radio returns few or no new candidates (e.g., private/custom playlists, Liked Songs `LM`, or exhausted playlist radio), seeding from representative tracks in the current playlist.
3. **Related Tab (`/youtubei/v1/browse`):**
   - Returned 20 tracks under "You might also like" without interrupting playback, but requires tab navigation or browseId resolution; kept as an optional future fallback.

**Privacy & Policy Compliance:**
- Requests run same-origin inside `https://music.youtube.com` with `credentials: 'same-origin'` and runtime `ytcfg.get('INNERTUBE_CONTEXT')`.
- No cookies, tokens, SAPISID, or account data are ever read, stored, or transmitted externally.

### M0-03: Real-Time Queue Control Prototype

Verified on live playback of `"Billie Jean"` (`Zi_XLOBDo_Y`) at index `0`:

1. **Exact-Position Insertion (`index = currentIndex + 3`):**
   - Fetched clean `playlistPanelVideoRenderer` for `"Uptown Funk"` (`OPf0YbXqDm0`) via `POST /youtubei/v1/music/get_queue`.
   - Dispatched `ADD_ITEMS` at `index: 3`.
   - **Result:** Queue length `25 → 26`; `"Uptown Funk"` appeared at **index `3`** in both Redux `queue.items` and visible `ytmusic-player-queue-item .song-title` DOM.
   - **Playback:** `"Billie Jean"` continued playing uninterrupted at index `0`.
2. **Playback of Inserted Track:**
   - Inserted `"Uptown Funk"` at `curIdx + 1` and clicked native Next.
   - **Result:** `playedInsertedTrack: true` (`afterPlayIdx: 1`, `afterPlayVideoId: "OPf0YbXqDm0"`).
3. **Clean Removal of Unplayed Extension-Inserted Track:**
   - Dispatched `REMOVE_ITEM` with payload `insertedIdx` (`3`).
   - **Result:** Queue length `26 → 25`; exact original order restored in both Redux and DOM; `"Billie Jean"` continued uninterrupted.

---

## Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| YouTube Music A/B tests `ytmusic-player-bar` vs `ytmusic-miniplayer` | UI injector supports both selectors and falls back gracefully. |
| `queue.items` regeneration on native Shuffle or playlist switch | Store subscriber detects queue signature changes and re-schedules only upcoming slots. |
| Extension-inserted item identification after user manual reordering | Tag inserted item metadata (custom non-colliding marker + tracked `videoId` set) so disabling Smart Shuffle removes **only** extension-inserted unplayed tracks. |
| Private / Liked Songs (`LM`) playlists where `RDAMPL` may fail | Automatic fallback to Seed-Track Radio (`RDAMVM<videoId>`) using representative tracks from the active queue. |
| Network failure or empty recommendations | Engine gracefully degrades to standard native shuffle without interrupting playback. |

**Conclusion:** M0 Exit Gate **PASSED**. Proceeding directly to M1.

# Architecture Design

> Updated with M0 real-browser verification findings ([M0 Report](./M0_REPORT.md)).

## System Overview

YTM Smart Shuffle runs as a Chrome Manifest V3 extension scoped strictly to `https://music.youtube.com/*`.

Because YouTube Music's Polymer/Redux queue store (`ytmusic-app.queue.store`) and `window.ytcfg` live in the page's JavaScript world, the extension uses a minimal, strongly-typed two-world architecture:

```text
+-----------------------------------------------------------------------+
|  Popup UI (chrome.storage.local + chrome.tabs messaging, EN / zh-CN)  |
|  - Smart Shuffle toggle                                               |
|  - Interval selector (1 rec per N playlist tracks, default 3)         |
|  - Language selector & live session status                            |
+-----------------------------------+-----------------------------------+
                                    | chrome.storage.local / messages
+-----------------------------------v-----------------------------------+
|  Content Script (ISOLATED world: src/content/bridge.ts)               |
|  - Persists settings & recent recommendation history via Storage      |
|  - Syncs settings & status between Popup and Page Controller          |
|  - Communicates with MAIN world via namespaced window.postMessage     |
+-----------------------------------+-----------------------------------+
                                    | window.postMessage (typed)
+-----------------------------------v-----------------------------------+
|  Page Controller (MAIN world: src/page/index.ts)                      |
|                                                                       |
|  +-----------------+   +------------------------+                     |
|  | PlaylistAdapter |   | RecommendationProvider |                     |
|  | (Redux queue +  |   | (RDAMPL playlist radio |                     |
|  |  SPA lifecycle) |   |  + RDAMVM seed radio)  |                     |
|  +--------+--------+   +-----------+------------+                     |
|           |                        |                                  |
|           +------------+-----------+                                  |
|                        v                                              |
|           +------------------------+                                  |
|           |   SmartShuffleEngine   |  (Pure TypeScript, 100% unit-    |
|           |   - Interval pacing    |   testable without DOM)          |
|           |   - Dedup & filtering  |                                  |
|           |   - Small-batch insert |                                  |
|           |   - Fallback & recover |                                  |
|           +-----------+------------+                                  |
|                       |                                               |
|                       v                                               |
|           +------------------------+                                  |
|           |      QueueAdapter      |                                  |
|           |  - ADD_ITEMS / REMOVE  |                                  |
|           |  - music/get_queue     |                                  |
|           |  - Inserted-item track |                                  |
|           +-----------+------------+                                  |
|                       |                                               |
|                       v                                               |
|           +------------------------+                                  |
|           |   Player UI Injector   |                                  |
|           |  - Supports BOTH       |                                  |
|           |    ytmusic-player-bar  |                                  |
|           |    & ytmusic-miniplayer|                                  |
|           |  - Up Next rec badges  |                                  |
|           +------------------------+                                  |
+-----------------------------------------------------------------------+
```

## Module Responsibilities

### 1. Playlist Adapter (`src/core/playlist-adapter.ts` & `src/page/ytm-adapter.ts`)
- Reads the active queue context from `ytmusic-app.queue.store.getState().queue`:
  - `playlistId`, `selectedItemIndex`, `shuffleEnabled`, `isGenerating`, and normalized `QueueTrack[]`.
- Unwraps both `playlistPanelVideoRenderer` and `playlistPanelVideoWrapperRenderer.primaryRenderer.playlistPanelVideoRenderer`.
- Tracks original playlist track IDs so recommended tracks never duplicate songs already in the playlist.
- Handles SPA navigation and queue regeneration cleanly.

### 2. Recommendation Provider (`src/core/recommendation-provider.ts`)
- Maintains an ordered candidate pool preserving YouTube Music's native recommendation ranking.
- **Primary source:** Playlist Radio (`RDAMPL<playlistId>`) via same-origin `POST /youtubei/v1/next` (`credentials: 'same-origin'`, `ytcfg.get('INNERTUBE_CONTEXT')`).
- **Fallback / Refresh source:** Seed-Track Radio (`RDAMVM<videoId>`) seeded from representative tracks in the active playlist (handles Liked Songs `LM`, private playlists, or exhausted playlist radios).
- Supports continuation tokens to fetch additional candidates without interrupting playback.
- Zero credential extraction or external network requests.

### 3. Smart Shuffle Engine (`src/core/smart-shuffle-engine.ts`)
- Pure TypeScript scheduling engine decoupled from browser APIs for comprehensive unit testing.
- **Mode model:**
  - `sequential`: Native sequential playback
  - `shuffle`: Native shuffle playback
  - `smart-shuffle`: Shuffled playlist playback with interleaved recommendations
- **Scheduling algorithm:**
  - Maintains a rolling lookahead window (small-batch insertions, e.g. up to 2–3 upcoming recommendation slots ahead of `currentIndex`, never flooding the entire queue).
  - Enforces the configured interval `N` (default `3` playlist tracks per `1` recommended track).
  - Filters out:
    1. Tracks currently in the queue or known to belong to the active playlist
    2. Duplicate `videoId`s already inserted in this session
    3. Tracks present in bounded recent recommendation history
  - **Graceful degradation:** If recommendations fail or are exhausted, leaves native playback untouched.
  - **User priority:** If the user manually reorders, skips, or edits the queue, respects the live queue state and only schedules future slots.
  - **Clean disable:** Computes the exact indices of unplayed, extension-inserted items to remove (descending index order so indices stay valid).

### 4. Queue Adapter (`src/page/queue-adapter.ts`)
- Wraps `ytmusic-app.queue.store` mutations:
  - Fetches clean `playlistPanelVideoRenderer` payloads via `POST /youtubei/v1/music/get_queue` (`{ videoIds }`).
  - Tags inserted renderers with a non-intrusive internal marker (`__ytmSmartShuffleInserted: true`) and tracks their `videoId`s.
  - Inserts at exact target indices via `store.dispatch({ type: 'ADD_ITEMS', ... })`.
  - Removes unplayed extension-inserted items cleanly via `store.dispatch({ type: 'REMOVE_ITEM', payload: index })`.
  - Triggers native shuffle via `ytmusic-app.queue.shuffle()` when transitioning from sequential to shuffle/smart-shuffle.

### 5. Storage (`src/core/storage.ts`)
- Persists settings in `chrome.storage.local`:
  - `enabled`: boolean (default `false`)
  - `mode`: `'sequential' | 'shuffle' | 'smart-shuffle'`
  - `interval`: number (`1`–`10`, default `3`)
  - `language`: `'auto' | 'en' | 'zh-CN'` (default `'auto'`)
  - `recentRecommendations`: bounded ring buffer (`{ videoId, recommendedAt }[]`, max 200 entries, 7-day TTL)

### 6. Player UI Injector (`src/page/ui-injector.ts`)
- Idempotently injects a compact Smart Shuffle toggle button next to the native Shuffle button in **both** `ytmusic-player-bar` and `ytmusic-miniplayer`.
- Adds a distinct sparkle badge to recommended tracks inside `ytmusic-player-queue-item` rows (matched via `el.data?.videoId` + extension-inserted tracking set).
- Supports dark and light themes via CSS variables / prefers-color-scheme and YouTube Music's dark theme attributes.
- Cleanly survives SPA route transitions and DOM re-renders without duplicate injection.

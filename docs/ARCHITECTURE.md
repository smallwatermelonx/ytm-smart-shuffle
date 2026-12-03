# Architecture Design

> **Note:** This document outlines the initial Phase 1 architecture. Specific YouTube Music integration details in `PlaylistAdapter`, `RecommendationProvider`, and `QueueAdapter` will be finalized based on M0 real-browser verification findings.

## System Overview

YTM Smart Shuffle runs as a Chrome Manifest V3 extension scoped to `https://music.youtube.com/*`.

```text
+-------------------------------------------------------------------+
|  Popup / Options UI (EN / zh-CN)                                  |
|  - Enable/disable Smart Shuffle                                   |
|  - Configure interval (default: 1 rec per 3 playlist tracks)      |
|  - Language & status display                                      |
+------------------------------+------------------------------------+
                               | chrome.storage.local / messaging
+------------------------------v------------------------------------+
|  Content Script (Isolated World) + Page Bridge (if required by M0)|
|                                                                   |
|  +-----------------+   +----------------------+                   |
|  | PlaylistAdapter |   | RecommendationProvider|                  |
|  +--------+--------+   +----------+-----------+                   |
|           |                       |                               |
|           +-----------+-----------+                               |
|                       v                                           |
|           +-----------------------+                               |
|           |  SmartShuffleEngine   | <----> Storage                |
|           +-----------+-----------+                               |
|                       |                                           |
|                       v                                           |
|           +-----------------------+                               |
|           |     QueueAdapter      |                               |
|           +-----------+-----------+                               |
|                       |                                           |
|                       v                                           |
|           +-----------------------+                               |
|           |   Player UI Injector  |                               |
|           +-----------------------+                               |
+-------------------------------------------------------------------+
```

## Module Responsibilities

### 1. Playlist Adapter
- Detects active playlist context (playlist ID, title, track list, current track ID, playback state).
- Handles YouTube Music SPA navigation and player lifecycle re-initialization.
- Never modifies the underlying playlist.

### 2. Recommendation Provider
- Fetches and refreshes candidate tracks using YouTube Music's own recommendation mechanisms (evaluated in M0: playlist Radio, seed-track Radio, or personalized recommendations).
- Preserves native recommendation ordering rather than blindly randomizing all candidates.
- Operates without interrupting active playback.

### 3. Smart Shuffle Engine
- Schedules recommended tracks into the shuffled playback flow at the configured interval (default `3:1`).
- Filters out:
  - Duplicate track IDs
  - Tracks already present in the active playlist
  - Recently recommended tracks (rolling local history)
- Uses small, incremental insertions rather than flooding the queue up front.
- Gracefully degrades to standard shuffle when recommendations are unavailable or exhausted.
- Recovers scheduling state after native queue regeneration or playback state changes.

### 4. Queue Adapter
- Reads the live playback queue order and current index.
- Inserts recommended tracks at target positions without interrupting the active track.
- Tracks extension-inserted queue items reliably so they can be badged in the UI and cleanly removed when Smart Shuffle is turned off.
- Respects manual user queue edits instead of forcefully overwriting them.

### 5. Storage
- Persists settings in `chrome.storage.local`:
  - `enabled` (boolean)
  - `interval` (number, default `3`)
  - `recentRecommendations` (bounded track ID history with timestamps)
  - `language` (`'auto' | 'en' | 'zh-CN'`)
  - Minimal local runtime state
- Zero external network uploads.

## Resilience & Degradation

- If YouTube Music DOM structures or internal queue mechanisms change, failures are isolated inside the adapters and degrade safely to native YouTube Music playback.
- UI injection is idempotent across SPA route changes and page reloads (guarded by DOM markers and `MutationObserver` cleanup).

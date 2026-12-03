# Development Roadmap

## Phase 1 Milestones

### M0 — Core Technical Feasibility Verification (Highest Priority)
- **M0-01:** Study YouTube Music Web client playback, playlist identification, native shuffle, queue pagination, and SPA lifecycle.
- **M0-02:** Evaluate native recommendation sources (playlist Radio, seed-track Radio, home recommendations) without interrupting playback or harvesting credentials.
- **M0-03:** Build a minimal prototype verifying live queue insertion, position control, non-interruption, and clean removal of extension-inserted items.
- **Exit Gate:** Real-browser evidence answering the 5 feasibility questions in `docs/M0_REPORT.md`.

### M1 — Smart Shuffle Core Engine
- Implement `PlaylistAdapter`, `RecommendationProvider`, `SmartShuffleEngine`, `QueueAdapter`, and `Storage`.
- Support configurable insertion interval, deduplication, playlist filtering, recent-history filtering, graceful fallback, and recovery after queue regeneration.
- Full unit test coverage for engine scheduling and edge cases.

### M2 — Chrome MV3 Extension & UI Integration
- Build lightweight TypeScript + Chrome Manifest V3 bundle scoped to `music.youtube.com`.
- Integrate native-feeling Smart Shuffle toggle into the YouTube Music player bar.
- Display a distinct badge/icon for recommended tracks in the Up Next queue.
- Support dark & light themes, EN / zh-CN localization, and a minimal popup settings panel.
- Ensure idempotent injection across SPA navigation and page reloads.

### M3 — Testing & Real-Browser Acceptance
- Unit tests + synthetic edge-case tests + real-browser acceptance across small/large playlists, different genres, liked songs, rapid skipping, mode toggling, manual queue edits, and network failure fallback.
- Document installation steps, acceptance evidence, and known limitations.

## Out of Scope for Phase 1
- Custom ML/AI recommendation algorithms
- Cloud accounts / cross-device sync
- Standalone music player / playlist migration
- Ad blocking / membership bypass
- Mobile clients / automated Chrome Web Store publishing

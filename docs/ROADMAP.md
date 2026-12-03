# Development Roadmap

## Phase 1 Milestones

### M0 — Core Technical Feasibility Verification ✅ Completed
- **M0-01:** Verified `ytmusic-app.queue.store` Redux state, queue item unwrapping, native shuffle regeneration, and dual `ytmusic-player-bar` / `ytmusic-miniplayer` layouts.
- **M0-02:** Verified non-interrupting same-origin Playlist Radio (`RDAMPL`) and Seed-Track Radio (`RDAMVM`) retrieval with continuation support and zero credential extraction.
- **M0-03:** Verified exact-index live insertion (`ADD_ITEMS`), playback of inserted track, and clean removal (`REMOVE_ITEM`) without interrupting active playback.
- **Deliverable:** [M0 Feasibility Report](./M0_REPORT.md) (PR #5, closes #1).

### M1 — Smart Shuffle Core Engine ✅ Completed
- Implemented `PlaylistAdapter`, `RecommendationProvider`, `SmartShuffleEngine`, `SettingsStore`, and bilingual `i18n`.
- Verified with 19 unit tests + strict TypeScript type-checking.
- **Deliverable:** PR #6, closes #2.

### M2 — Chrome MV3 Extension & UI Integration ✅ Completed
- Built Chrome Manifest V3 extension (`ISOLATED` content bridge + `MAIN` page controller) scoped to `https://music.youtube.com/*`.
- Implemented Trusted-Types-safe (`createElementNS`) player toggle button and Up Next recommendation badges, dark/light theme support, EN/zh-CN popup UI, and `esbuild` pipeline outputting `dist/`.
- **Deliverable:** PR #7, closes #3.

### M3 — Testing & Real-Browser Acceptance ✅ Completed
- Added synthetic multi-scenario integration tests (`tests/synthetic/scenarios.test.ts`).
- Executed real-browser acceptance loading unpacked `dist/` on live `https://music.youtube.com` across multiple genres, enable/disable cycles, page reloads, and visual inspection.
- **Deliverable:** [M3 Acceptance Report](./ACCEPTANCE_REPORT.md) & updated bilingual READMEs (closes #4).

## Out of Scope for Phase 1
- Custom ML/AI recommendation algorithms
- Cloud accounts / cross-device sync
- Standalone music player / playlist migration
- Ad blocking / membership bypass
- Mobile clients / automated Chrome Web Store publishing

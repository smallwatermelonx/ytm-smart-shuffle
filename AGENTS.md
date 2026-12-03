# AGENTS.md — Development Guidelines

## Core Principles

1. **Original MIT Implementation:** All code in this repository is written independently under the MIT License. Never fork, copy, or port code from GPL or incompatible-license repositories.
2. **Evidence-First Verification (M0 Gate):** Validate YouTube Music Web client behavior in a real browser before building downstream UI or speculative adapters. Never fabricate mock behavior to claim real integration works.
3. **Privacy & Policy Compliance:**
   - Operate strictly within `https://music.youtube.com/*` and Chrome extension local storage.
   - Never extract, persist, or transmit authentication tokens, cookies, session data, or user listening history to external servers.
   - Never mutate the user's actual playlists, library, or likes — only operate on the temporary playback queue.
   - Never implement ad blocking or subscription/membership bypasses.
4. **Simple, Maintainable Architecture:** Keep modules small and decoupled (`PlaylistAdapter`, `RecommendationProvider`, `SmartShuffleEngine`, `QueueAdapter`, `Storage`). Avoid unnecessary frameworks, backends, or over-abstraction.

## Git & Workflow Rules

- **Default branch:** `main`.
- **Issue & Branch discipline:** Track M0–M3 work packages in GitHub Issues. Use short-lived feature/fix branches (`feat/*`, `fix/*`, `docs/*`) and merge via Pull Requests after local verification.
- **No GitHub Actions CI dependency:** Do NOT add, expand, or rely on GitHub Actions workflows. All verification is performed locally via TypeScript type-checking, unit tests, production builds, and real-browser acceptance checks.
- **No secrets in git:** Never commit `.env`, cookies, HAR captures, personal listening logs, or credentials.

## Verification Standards

Always distinguish three testing tiers:

1. **Unit Tests:** Pure logic tests for scheduling, deduplication, interval pacing, fallback degradation, and storage serialization.
2. **Synthetic / Integration Tests:** DOM or queue-adapter simulations verifying edge cases (empty recommendations, network errors, SPA route changes, queue regeneration).
3. **Real Browser Acceptance:** Live testing on `https://music.youtube.com` with actual playback, verifying non-interruption, queue accuracy, UI cleanliness, and clean disable/restore.

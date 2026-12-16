import { describe, expect, it, vi } from 'vitest';
import {
  INSERTED_MARKER_KEY,
  parseQueueSnapshot,
  type RawYtmQueueState,
} from '../../src/core/playlist-adapter';
import { RecommendationProvider } from '../../src/core/recommendation-provider';
import { computeRemovableInsertedIndices } from '../../src/core/smart-shuffle-engine';
import {
  LEGACY_STORAGE_KEY,
  SettingsStore,
  type StorageBackend,
} from '../../src/core/storage';
import { extractBrowsePlaylistPage } from '../../src/page/innertube';
import type { RecommendationCandidate } from '../../src/core/types';

function cand(
  videoId: string,
  source: 'playlist-radio' | 'seed-radio' = 'playlist-radio'
): RecommendationCandidate {
  return { videoId, title: `Song ${videoId}`, artist: 'Artist', source };
}

describe('v0.1.1 Reliability Regression Suite', () => {
  it('P0: never misidentifies or deletes a manually added song that shares a videoId with an extension recommendation', () => {
    const raw: RawYtmQueueState = {
      playlistId: 'PL_1',
      selectedItemIndex: 0,
      items: [
        { playlistPanelVideoRenderer: { videoId: 'A', selected: true } },
        {
          // Extension-inserted instance (marked)
          playlistPanelVideoRenderer: {
            videoId: 'SHARED_SONG',
            [INSERTED_MARKER_KEY]: true,
          },
        },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
        {
          // User manually added the exact same videoId later (unmarked!)
          playlistPanelVideoRenderer: {
            videoId: 'SHARED_SONG',
          },
        },
      ],
    };

    const snap = parseQueueSnapshot(raw);
    expect(snap.items[1]?.isExtensionInserted).toBe(true);
    expect(snap.items[3]?.isExtensionInserted).toBe(false);

    // Disabling Smart Shuffle removes ONLY index 1, leaving user's copy at index 3 intact!
    expect(computeRemovableInsertedIndices(snap)).toEqual([1]);
  });

  it('P1: extracts all playlist videoIds and continuation token from /browse response for full-playlist dedup', () => {
    const browseMock = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          secondaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  musicPlaylistShelfRenderer: {
                    contents: [
                      {
                        musicResponsiveListItemRenderer: {
                          playlistItemData: { videoId: 'TRACK_01' },
                        },
                      },
                      {
                        musicResponsiveListItemRenderer: {
                          playlistItemData: { videoId: 'TRACK_50' },
                        },
                      },
                      {
                        musicResponsiveListItemRenderer: {
                          overlay: {
                            musicItemThumbnailOverlayRenderer: {
                              content: {
                                musicPlayButtonRenderer: {
                                  playNavigationEndpoint: {
                                    watchEndpoint: { videoId: 'TRACK_104' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                    continuations: [
                      { nextContinuationData: { continuation: 'BROWSE_CONT_2' } },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };

    const parsed = extractBrowsePlaylistPage(browseMock);
    expect(parsed.videoIds).toEqual(
      expect.arrayContaining(['TRACK_01', 'TRACK_50', 'TRACK_104'])
    );
    expect(parsed.continuationToken).toBe('BROWSE_CONT_2');
  });

  it('P1: recovers from transient network errors after cooldown instead of permanently exhausting recommendation sources', async () => {
    let fakeNow = 100_000;
    const fetchPlaylistRadio = vi
      .fn()
      .mockRejectedValueOnce(new Error('Transient 503'))
      .mockResolvedValueOnce({
        candidates: [cand('RECOVERED_1'), cand('RECOVERED_2')],
        continuationToken: null,
      });

    const fetchSeedRadio = vi
      .fn()
      .mockRejectedValueOnce(new Error('Transient seed blip'))
      .mockResolvedValueOnce({
        candidates: [cand('SEED_RECOVERED', 'seed-radio')],
        continuationToken: null,
      });

    const provider = new RecommendationProvider(
      { fetchPlaylistRadio, fetchSeedRadio },
      { now: () => fakeNow, maxTransientRetries: 3, baseCooldownMs: 10_000 }
    );

    const emptyFilter = {
      playlistVideoIds: new Set<string>(),
      queueVideoIds: new Set<string>(),
      recentHistoryIds: new Set<string>(),
      sessionInsertedIds: new Set<string>(),
    };

    // First call hits transient failures on both playlist and seed radio
    const first = await provider.takeCandidates(
      2,
      'PL_FLAKY',
      ['SEED_1'],
      emptyFilter
    );
    expect(first).toEqual([]);
    expect(fetchPlaylistRadio).toHaveBeenCalledTimes(1);

    // Advance clock past cooldown -> Playlist Radio retries and recovers!
    fakeNow += 15_000;
    const second = await provider.takeCandidates(
      2,
      'PL_FLAKY',
      ['SEED_1'],
      emptyFilter
    );
    expect(second.map((c) => c.videoId).sort()).toEqual([
      'RECOVERED_1',
      'RECOVERED_2',
    ]);
    expect(fetchPlaylistRadio).toHaveBeenCalledTimes(2);

    // Next call after playlist radio finishes -> Seed Radio retries the previously failed seed and recovers!
    const third = await provider.takeCandidates(
      1,
      'PL_FLAKY',
      ['SEED_1'],
      emptyFilter
    );
    expect(third.map((c) => c.videoId)).toEqual(['SEED_RECOVERED']);
    expect(fetchSeedRadio).toHaveBeenCalledTimes(2);
  });

  it('P1: serializes concurrent preference and history writes across split keys without clobbering, and migrates v0.1.0 legacy key', async () => {
    const map = new Map<string, unknown>();
    // Simulate async storage latency to expose race conditions if unserialized
    const slowBackend: StorageBackend = {
      async get(key) {
        await new Promise((r) => setTimeout(r, 5));
        return map.get(key);
      },
      async set(key, value) {
        await new Promise((r) => setTimeout(r, 5));
        map.set(key, value);
      },
    };

    // Seed legacy v0.1.0 single-key record
    const now = 5_000_000;
    map.set(LEGACY_STORAGE_KEY, {
      enabled: false,
      interval: 4,
      language: 'zh-CN',
      recentRecommendations: [{ videoId: 'LEGACY_1', recommendedAt: now - 100 }],
    });

    const store = new SettingsStore(slowBackend);

    // Fire concurrent mutations simultaneously
    await Promise.all([
      store.patch({ enabled: true }, now),
      store.recordRecommendations(['NEW_1'], now + 10),
      store.patch({ interval: 2 }, now + 20),
      store.recordRecommendations(['NEW_2'], now + 30),
    ]);

    const final = await store.load(now + 40);
    expect(final.enabled).toBe(true);
    expect(final.interval).toBe(2);
    expect(final.language).toBe('zh-CN');
    expect(final.recentRecommendations.map((r) => r.videoId)).toEqual(
      expect.arrayContaining(['NEW_2', 'NEW_1', 'LEGACY_1'])
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  INSERTED_MARKER_KEY,
  SHUFFLED_MARKER_KEY,
  type RawQueueItem,
  type RawYtmQueueState,
} from '../../src/core/playlist-adapter';
import { fisherYatesShuffle } from '../../src/core/random';
import { RecommendationProvider } from '../../src/core/recommendation-provider';
import type { RecommendationCandidate } from '../../src/core/types';
import {
  hasUnshuffledUpcomingInQueue,
  shuffleStoreUpcomingTracks,
  type YtmReduxStore,
} from '../../src/page/queue-adapter';

function makeCandidates(count: number): RecommendationCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    videoId: `REC_${i + 1}`,
    title: `Track ${i + 1}`,
    artist: 'Artist',
    source: 'playlist-radio',
  }));
}

describe('True Randomization (v0.1.3)', () => {
  it('fisherYatesShuffle returns an exact permutation without mutating input and varies across runs', () => {
    const input = Array.from({ length: 20 }, (_, i) => `T${i + 1}`);
    const snapshot = input.slice();
    const outcomes = new Set<string>();

    for (let run = 0; run < 10; run++) {
      const shuffled = fisherYatesShuffle(input);
      expect(input).toEqual(snapshot);
      expect(shuffled).toHaveLength(input.length);
      expect([...shuffled].sort()).toEqual([...input].sort());
      outcomes.add(shuffled.join(','));
    }

    // Probability of 10 runs of 20 items all producing identical order is ~0
    expect(outcomes.size).toBeGreaterThan(1);
  });

  it('RecommendationProvider shuffles candidate batches across sessions instead of always picking top tracks', async () => {
    const candidates = makeCandidates(30);
    const firstPicks = new Set<string>();

    for (let session = 0; session < 12; session++) {
      const provider = new RecommendationProvider({
        fetchPlaylistRadio: vi.fn().mockResolvedValue({
          candidates,
          continuationToken: null,
        }),
        fetchSeedRadio: vi.fn().mockResolvedValue({
          candidates: [],
          continuationToken: null,
        }),
      });

      const picked = await provider.takeCandidates(3, 'PL_SAME', [], {
        playlistVideoIds: new Set(),
        queueVideoIds: new Set(),
        recentHistoryIds: new Set(),
        sessionInsertedIds: new Set(),
      });

      expect(picked).toHaveLength(3);
      firstPicks.add(picked.map((p) => p.videoId).join(','));
    }

    expect(firstPicks.size).toBeGreaterThan(1);
  });

  it('shuffleStoreUpcomingTracks shuffles upcoming originals without touching currentIndex and strips stale queueItemId', () => {
    const queueState: RawYtmQueueState = {
      playlistId: 'PL_TEST',
      selectedItemIndex: 0,
      nextQueueItemId: 100,
      items: ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'].map((id, idx) => ({
        playlistPanelVideoRenderer: {
          videoId: id,
          selected: idx === 0,
          ...({ queueItemId: idx + 1 } as Record<string, unknown>),
        },
      })),
    };

    const store: YtmReduxStore = {
      getState: () => ({ queue: queueState }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          queueState.items!.splice(action.payload as number, 1);
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          queueState.items!.splice(p.index, 0, ...p.items);
          queueState.nextQueueItemId =
            (queueState.nextQueueItemId ?? 0) + p.items.length;
        }
      },
    };

    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(true);
    const ok = shuffleStoreUpcomingTracks(store);
    expect(ok).toBe(true);
    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(false);

    const ids = queueState.items!.map(
      (it) => it.playlistPanelVideoRenderer?.videoId
    );
    expect(ids[0]).toBe('T0');
    expect(ids.slice(1).sort()).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect(ids.slice(1)).not.toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    // Stale queueItemId stripped and SHUFFLED_MARKER_KEY stamped on cloned items
    for (let i = 1; i < queueState.items!.length; i++) {
      const r = queueState.items![i]!.playlistPanelVideoRenderer as Record<
        string,
        unknown
      >;
      expect(r['queueItemId']).toBeUndefined();
      expect(r['selected']).toBe(false);
      expect(r[SHUFFLED_MARKER_KEY]).toBe(true);
    }

    // If YTM asynchronously replaces queue.items with fresh unshuffled items,
    // hasUnshuffledUpcomingInQueue immediately detects it!
    queueState.items = ['T0', 'T1', 'T2', 'T3'].map((id, idx) => ({
      playlistPanelVideoRenderer: { videoId: id, selected: idx === 0 },
    }));
    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(true);
  });

  it('shuffleStoreUpcomingTracks falls back to single-item ADD_ITEMS if multi-item batch is rejected', () => {
    const queueState: RawYtmQueueState = {
      playlistId: 'PL_SINGLE',
      selectedItemIndex: 0,
      nextQueueItemId: 10,
      items: [
        { playlistPanelVideoRenderer: { videoId: 'CUR', selected: true } },
        { playlistPanelVideoRenderer: { videoId: 'A' } },
        {
          playlistPanelVideoRenderer: {
            videoId: 'OLD_REC',
            [INSERTED_MARKER_KEY]: true,
          },
        },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
        { playlistPanelVideoRenderer: { videoId: 'C' } },
      ],
    };

    const store: YtmReduxStore = {
      getState: () => ({ queue: queueState }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          queueState.items!.splice(action.payload as number, 1);
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          // Simulate reducer that ignores multi-item batches
          if (p.items.length !== 1) return;
          queueState.items!.splice(p.index, 0, p.items[0]!);
        }
      },
    };

    const ok = shuffleStoreUpcomingTracks(store);
    expect(ok).toBe(true);

    const ids = queueState.items!.map(
      (it) => it.playlistPanelVideoRenderer?.videoId
    );
    expect(ids[0]).toBe('CUR');
    expect(ids.slice(1).sort()).toEqual(['A', 'B', 'C']);
    expect(ids).not.toContain('OLD_REC');
  });

  it('shuffleStoreUpcomingTracks avoids recently used start tracks at index 1', () => {
    const queueState: RawYtmQueueState = {
      playlistId: 'PL_AVOID',
      selectedItemIndex: 0,
      nextQueueItemId: 10,
      items: ['T0', 'T1', 'T2', 'T3', 'T4'].map((id, idx) => ({
        playlistPanelVideoRenderer: { videoId: id, selected: idx === 0 },
      })),
    };

    const store: YtmReduxStore = {
      getState: () => ({ queue: queueState }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          queueState.items!.splice(action.payload as number, 1);
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          queueState.items!.splice(p.index, 0, ...p.items);
        }
      },
    };

    // Avoid T1, T2, T3 -> index 1 MUST be T4!
    const ok = shuffleStoreUpcomingTracks(
      store,
      undefined,
      new Set(['T1', 'T2', 'T3'])
    );
    expect(ok).toBe(true);
    expect(queueState.items![1]?.playlistPanelVideoRenderer?.videoId).toBe('T4');
  });
});

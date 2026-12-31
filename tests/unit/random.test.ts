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
  cloneQueueItemForReinsert,
  hasUnshuffledUpcomingInQueue,
  relocateStoreTrackToRandomUpcomingSlot,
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

describe('True Randomization & Atomic Queue Replacement (v0.3.0)', () => {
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

  it('shuffleStoreUpcomingTracks uses Add-First then Trim-Tail-Second so queue length never drops to 1', () => {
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

    let minLengthDuringMutations = queueState.items!.length;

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
        minLengthDuringMutations = Math.min(
          minLengthDuringMutations,
          queueState.items!.length
        );
      },
    };

    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(true);
    const ok = shuffleStoreUpcomingTracks(store);
    expect(ok).toBe(true);
    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(false);
    // Crucial invariant: queue never shrank to 1 (which would disable .next-button & trigger YTM continuation)
    expect(minLengthDuringMutations).toBeGreaterThanOrEqual(6);

    const ids = queueState.items!.map(
      (it) => it.playlistPanelVideoRenderer?.videoId
    );
    expect(ids[0]).toBe('T0');
    expect(ids.slice(1).sort()).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect(ids.slice(1)).not.toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);

    for (let i = 1; i < queueState.items!.length; i++) {
      const r = queueState.items![i]!.playlistPanelVideoRenderer as Record<
        string,
        unknown
      >;
      expect(r['queueItemId']).toBeUndefined();
      expect(r['selected']).toBe(false);
      expect(r[SHUFFLED_MARKER_KEY]).toBe(true);
    }

    // Delayed /next overwrite with fresh unshuffled items is caught immediately
    queueState.items = ['T0', 'T1', 'T2', 'T3'].map((id, idx) => ({
      playlistPanelVideoRenderer: { videoId: id, selected: idx === 0 },
    }));
    expect(hasUnshuffledUpcomingInQueue(queueState)).toBe(true);
  });

  it('cloneQueueItemForReinsert deeply cleans playlistPanelVideoWrapperRenderer and counterpart renderers', () => {
    const wrappedItem: RawQueueItem = {
      queueItemId: '99',
      playlistPanelVideoWrapperRenderer: {
        queueItemId: '99',
        primaryRenderer: {
          playlistPanelVideoRenderer: {
            videoId: 'AUDIO_VER',
            selected: true,
            queueItemId: '99',
          },
        },
        counterpart: [
          {
            counterpartRenderer: {
              playlistPanelVideoRenderer: {
                videoId: 'MV_VER',
                selected: true,
                queueItemId: '100',
              },
            },
          },
        ],
      },
    };

    const cleaned = cloneQueueItemForReinsert(wrappedItem);
    expect(cleaned.queueItemId).toBeUndefined();
    expect(
      cleaned.playlistPanelVideoWrapperRenderer?.queueItemId
    ).toBeUndefined();

    const primary =
      cleaned.playlistPanelVideoWrapperRenderer?.primaryRenderer
        ?.playlistPanelVideoRenderer;
    const counterpart =
      cleaned.playlistPanelVideoWrapperRenderer?.counterpart?.[0]
        ?.counterpartRenderer?.playlistPanelVideoRenderer;

    expect(primary?.selected).toBe(false);
    expect(primary?.queueItemId).toBeUndefined();
    expect(primary?.[SHUFFLED_MARKER_KEY]).toBe(true);

    expect(counterpart?.selected).toBe(false);
    expect(counterpart?.queueItemId).toBeUndefined();
    expect(counterpart?.[SHUFFLED_MARKER_KEY]).toBe(true);
  });

  it('shuffleStoreUpcomingTracks blends extraRemoteItems (#26..#N) and falls back cleanly on single-item reducers', () => {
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
      ],
    };

    const remoteItems: RawQueueItem[] = [
      { playlistPanelVideoRenderer: { videoId: 'REMOTE_48' } },
      { playlistPanelVideoRenderer: { videoId: 'REMOTE_92' } },
      { playlistPanelVideoRenderer: { videoId: 'A' } }, // duplicate of loaded track ignored
    ];

    const store: YtmReduxStore = {
      getState: () => ({ queue: queueState }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          queueState.items!.splice(action.payload as number, 1);
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          if (p.items.length !== 1) return;
          queueState.items!.splice(p.index, 0, p.items[0]!);
        }
      },
    };

    const ok = shuffleStoreUpcomingTracks(
      store,
      undefined,
      undefined,
      remoteItems
    );
    expect(ok).toBe(true);

    const ids = queueState.items!.map(
      (it) => it.playlistPanelVideoRenderer?.videoId
    );
    expect(ids[0]).toBe('CUR');
    expect(ids.slice(1).sort()).toEqual(['A', 'B', 'REMOTE_48', 'REMOTE_92']);
    expect(ids).not.toContain('OLD_REC');
  });

  it('shuffleStoreUpcomingTracks avoids recently used start tracks at index 1 even when only one un-avoided track remains', () => {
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

    for (let run = 0; run < 15; run++) {
      const ok = shuffleStoreUpcomingTracks(
        store,
        undefined,
        new Set(['T1', 'T2', 'T3'])
      );
      expect(ok).toBe(true);
      expect(queueState.items![1]?.playlistPanelVideoRenderer?.videoId).toBe(
        'T4'
      );
    }
  });

  it('relocateStoreTrackToRandomUpcomingSlot moves skipped Track #0 behind active starter so starter sits at Row #0', () => {
    const queueState: RawYtmQueueState = {
      playlistId: 'PL_HOP',
      selectedItemIndex: 1,
      nextQueueItemId: 20,
      items: [
        { playlistPanelVideoRenderer: { videoId: 'TRACK_0', selected: false } },
        {
          playlistPanelVideoRenderer: {
            videoId: 'CHOSEN_START',
            selected: true,
          },
        },
        { playlistPanelVideoRenderer: { videoId: 'NEXT_2', selected: false } },
        { playlistPanelVideoRenderer: { videoId: 'NEXT_3', selected: false } },
        { playlistPanelVideoRenderer: { videoId: 'NEXT_4', selected: false } },
      ],
    };

    const store: YtmReduxStore = {
      getState: () => ({ queue: queueState }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          const rmIdx = action.payload as number;
          queueState.items!.splice(rmIdx, 1);
          if (
            typeof queueState.selectedItemIndex === 'number' &&
            rmIdx < queueState.selectedItemIndex
          ) {
            queueState.selectedItemIndex--;
          }
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          queueState.items!.splice(p.index, 0, ...p.items);
        }
      },
    };

    const relocated = relocateStoreTrackToRandomUpcomingSlot(store, 0, () => 0.5);
    expect(relocated).toBe(true);
    const ids = queueState.items!.map(
      (it) => it.playlistPanelVideoRenderer?.videoId
    );
    expect(ids[0]).toBe('CHOSEN_START');
    expect(ids[1]).toBe('NEXT_2');
    expect(ids.slice(2)).toContain('TRACK_0');
    expect(ids).toHaveLength(5);
  });
});

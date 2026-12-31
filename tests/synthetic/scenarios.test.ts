import { describe, expect, it, vi } from 'vitest';
import { SmartShuffleController } from '../../src/page/controller';
import {
  INSERTED_MARKER_KEY,
  computeLiveQueueFingerprint,
  extractOriginalVideoIds,
  parseQueueSnapshot,
  selectRepresentativeSeeds,
  type RawQueueItem,
  type RawYtmQueueState,
} from '../../src/core/playlist-adapter';
import { RecommendationProvider } from '../../src/core/recommendation-provider';
import {
  bindCandidatesToSlots,
  computeRemovableInsertedIndices,
  computeUpcomingInsertionSlots,
} from '../../src/core/smart-shuffle-engine';
import type {
  RecommendationCandidate,
  RecommendationTransport,
} from '../../src/core/types';
import {
  hasUnshuffledUpcomingInQueue,
  shuffleStoreUpcomingTracks,
  type YtmReduxStore,
} from '../../src/page/queue-adapter';

function makeRawItem(
  videoId: string,
  playlistId: string,
  opts: { selected?: boolean; inserted?: boolean } = {}
): RawQueueItem {
  return {
    playlistPanelVideoRenderer: {
      videoId,
      title: { runs: [{ text: `Track ${videoId}` }] },
      shortBylineText: { runs: [{ text: 'Artist' }] },
      selected: Boolean(opts.selected),
      navigationEndpoint: { watchEndpoint: { playlistId, videoId } },
      ...(opts.inserted ? { [INSERTED_MARKER_KEY]: true } : {}),
    },
  };
}

function makeCandidates(
  prefix: string,
  count: number,
  source: 'playlist-radio' | 'seed-radio' = 'playlist-radio'
): RecommendationCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    videoId: `${prefix}_${i + 1}`,
    title: `${prefix} Song ${i + 1}`,
    artist: 'Rec Artist',
    source,
  }));
}

class SyntheticQueueHarness {
  state: RawYtmQueueState;
  sessionInserted = new Set<string>();
  knownPlaylistIds = new Set<string>();

  constructor(playlistId: string, trackIds: string[]) {
    this.state = {
      playlistId,
      selectedItemIndex: 0,
      shuffleEnabled: true,
      isGenerating: false,
      items: trackIds.map((id, i) =>
        makeRawItem(id, playlistId, { selected: i === 0 })
      ),
    };
    trackIds.forEach((id) => this.knownPlaylistIds.add(id));
  }

  asStore(): YtmReduxStore {
    const state = this.state;
    return {
      getState: () => ({ queue: state }),
      subscribe: () => () => {},
      dispatch(action) {
        if (action.type === 'REMOVE_ITEM') {
          state.items!.splice(action.payload as number, 1);
        } else if (action.type === 'ADD_ITEMS') {
          const p = action.payload as { index: number; items: RawQueueItem[] };
          state.items!.splice(p.index, 0, ...p.items);
        }
      },
    };
  }

  snapshot() {
    return parseQueueSnapshot(this.state);
  }

  async reconcile(
    provider: RecommendationProvider,
    interval: number,
    recentHistory: ReadonlySet<string> = new Set(),
    lookaheadSlots = 2
  ): Promise<string[]> {
    const snap = this.snapshot();
    for (const id of extractOriginalVideoIds(snap)) {
      this.knownPlaylistIds.add(id);
    }
    const slots = computeUpcomingInsertionSlots({
      snapshot: snap,
      interval,
      lookaheadSlots,
    });
    if (slots.length === 0) return [];

    const cands = await provider.takeCandidates(
      slots.length,
      snap.playlistId,
      selectRepresentativeSeeds(snap, 3),
      {
        playlistVideoIds: this.knownPlaylistIds,
        queueVideoIds: new Set(snap.items.map((t) => t.videoId)),
        recentHistoryIds: recentHistory,
        sessionInsertedIds: this.sessionInserted,
      }
    );
    const plan = bindCandidatesToSlots(slots, cands);
    const inserted: string[] = [];
    for (const step of plan) {
      this.state.items!.splice(
        step.insertAtIndex,
        0,
        makeRawItem(step.candidate.videoId, snap.playlistId ?? '', {
          inserted: true,
        })
      );
      this.sessionInserted.add(step.candidate.videoId);
      inserted.push(step.candidate.videoId);
    }
    return inserted;
  }

  advanceTo(index: number) {
    this.state.selectedItemIndex = index;
    this.state.items?.forEach((it, i) => {
      if (it.playlistPanelVideoRenderer) {
        it.playlistPanelVideoRenderer.selected = i === index;
      }
    });
  }

  disable(): number {
    const removable = computeRemovableInsertedIndices(this.snapshot());
    for (const idx of removable) {
      this.state.items!.splice(idx, 1);
    }
    return removable.length;
  }
}

describe('Synthetic End-to-End Scenarios (M3 Tier 2)', () => {
  it('handles small playlist (5 tracks) and large playlist (300 tracks) with small-batch insertion', async () => {
    const transport: RecommendationTransport = {
      fetchPlaylistRadio: vi.fn().mockResolvedValue({
        candidates: makeCandidates('REC', 25),
        continuationToken: null,
      }),
      fetchSeedRadio: vi.fn().mockResolvedValue({
        candidates: [],
        continuationToken: null,
      }),
    };
    const provider = new RecommendationProvider(transport);

    const small = new SyntheticQueueHarness('PL_SMALL', [
      'A',
      'B',
      'C',
      'D',
      'E',
    ]);
    const smallInserted = await small.reconcile(provider, 3);
    expect(smallInserted).toHaveLength(1);
    expect(smallInserted[0]).toMatch(/^REC_\d+$/);
    expect(small.snapshot().items.map((t) => t.videoId)).toEqual([
      'A',
      'B',
      'C',
      smallInserted[0],
      'D',
      'E',
    ]);

    const largeIds = Array.from({ length: 300 }, (_, i) => `L${i + 1}`);
    const large = new SyntheticQueueHarness('PL_LARGE', largeIds);
    const largeInserted = await large.reconcile(provider, 3, new Set(), 2);
    expect(largeInserted).toHaveLength(2);
    expect(large.snapshot().items.length).toBe(302);
  });

  it('maintains cadence across continuous playback, rapid skips, and repeated toggle on/off', async () => {
    const transport: RecommendationTransport = {
      fetchPlaylistRadio: vi.fn().mockResolvedValue({
        candidates: makeCandidates('R', 15),
        continuationToken: null,
      }),
      fetchSeedRadio: vi.fn().mockResolvedValue({
        candidates: [],
        continuationToken: null,
      }),
    };
    const provider = new RecommendationProvider(transport);
    const harness = new SyntheticQueueHarness(
      'PL_SKIP',
      Array.from({ length: 15 }, (_, i) => `S${i + 1}`)
    );

    const initialInserted = await harness.reconcile(provider, 3);
    expect(initialInserted).toHaveLength(2);
    const firstRec = initialInserted[0]!;
    const secondRec = initialInserted[1]!;
    expect(harness.snapshot().items[3]?.videoId).toBe(firstRec);
    expect(harness.snapshot().items[7]?.videoId).toBe(secondRec);

    harness.advanceTo(3);

    const removedCount = harness.disable();
    expect(removedCount).toBe(1);
    expect(harness.snapshot().items[3]?.videoId).toBe(firstRec);
    expect(
      harness.snapshot().items.some((t) => t.videoId === secondRec)
    ).toBe(false);

    const reInserted = await harness.reconcile(provider, 3);
    expect(reInserted.every((id) => id !== firstRec && id !== secondRec)).toBe(
      true
    );
  });

  it('respects manual user queue edits and does not overwrite user moves', async () => {
    const transport: RecommendationTransport = {
      fetchPlaylistRadio: vi.fn().mockResolvedValue({
        candidates: makeCandidates('M', 10),
        continuationToken: null,
      }),
      fetchSeedRadio: vi.fn().mockResolvedValue({
        candidates: [],
        continuationToken: null,
      }),
    };
    const provider = new RecommendationProvider(transport);
    const harness = new SyntheticQueueHarness('PL_MANUAL', [
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
    ]);

    const initial = await harness.reconcile(provider, 3);
    const removedId = initial[0]!;
    harness.state.items!.splice(3, 1);

    const afterEdit = await harness.reconcile(provider, 3);
    expect(afterEdit).toHaveLength(1);
    expect(afterEdit[0]).not.toBe(removedId);
  });

  it('handles Liked Songs (LM) via seed-track radio and degrades gracefully on network error', async () => {
    const fetchPlaylistRadio = vi
      .fn()
      .mockRejectedValue(new Error('503 Service Unavailable'));
    const fetchSeedRadio = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: makeCandidates('LMREC', 5, 'seed-radio'),
        continuationToken: null,
      })
      .mockRejectedValueOnce(new Error('Offline'));

    const provider = new RecommendationProvider({
      fetchPlaylistRadio,
      fetchSeedRadio,
    });

    const lmHarness = new SyntheticQueueHarness('LM', [
      'L1',
      'L2',
      'L3',
      'L4',
      'L5',
    ]);
    const lmInserted = await lmHarness.reconcile(provider, 3);
    expect(fetchPlaylistRadio).not.toHaveBeenCalled();
    expect(lmInserted).toHaveLength(1);
    expect(lmInserted[0]).toMatch(/^LMREC_\d+$/);

    const offlineHarness = new SyntheticQueueHarness('PL_OFFLINE', [
      'X1',
      'X2',
      'X3',
      'X4',
    ]);
    const offlineInserted = await offlineHarness.reconcile(provider, 3);
    expect(offlineInserted).toEqual([]);
    expect(offlineHarness.snapshot().items.map((t) => t.videoId)).toEqual([
      'X1',
      'X2',
      'X3',
      'X4',
    ]);
  });

  it('sends one next command even when the player takes 500ms to acknowledge it', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout, location: { origin: 'https://music.youtube.com' }, postMessage: vi.fn() });
    try {
      const controller = new SmartShuffleController();
      const queue = controller['queueAdapter'];
      const harness = new SyntheticQueueHarness('PL_START', ['a', 'b', 'c']);
      controller['settings'].enabled = true;
      vi.spyOn(queue, 'beginTransitionMute').mockImplementation(() => {});
      vi.spyOn(queue, 'getRawItemsRef').mockReturnValue(null);
      vi.spyOn(queue, 'getSnapshot').mockImplementation(() => harness.snapshot());
      vi.spyOn(queue, 'hasUnshuffledUpcomingTracks').mockReturnValue(false);
      const next = vi.spyOn(queue, 'advanceToNextTrack').mockReturnValue(true);
      const relocate = vi.spyOn(queue, 'relocateSkippedFirstTrack').mockReturnValue(true);
      vi.spyOn(queue, 'releaseTransitionMute').mockImplementation(() => {});
      vi.spyOn(controller['audioFader'], 'notifyTransitionUnmute').mockImplementation(() => {});
      vi.spyOn(controller as any, 'scheduleReconcile').mockImplementation(() => {});
      expect(controller['shouldRandomizeFirstTrack']()).toBe(false);
      controller['beginPlaylistLaunchSession']();
      controller['startVerifiedFirstTrackJump']('PL_START', 0, 'a', 'b', 'c');
      vi.advanceTimersByTime(500);
      harness.state.items = [
        makeRawItem('a', 'PL_START'),
        makeRawItem('b', 'PL_START', { selected: true }),
        makeRawItem('c', 'PL_START'),
      ];
      vi.advanceTimersByTime(100);
      expect(relocate).toHaveBeenCalledTimes(1);
      // YTM restores the original pair after our first relocation.
      vi.advanceTimersByTime(700);
      expect(relocate).toHaveBeenCalledTimes(2);
      harness.state.items[0] = makeRawItem('other', 'PL_START');
      vi.advanceTimersByTime(1800);
      expect(relocate).toHaveBeenCalledTimes(2);
      expect(next).toHaveBeenCalledTimes(1);
      expect(controller['shouldRandomizeFirstTrack']()).toBe(false);
      controller['beginPlaylistLaunchSession']();
      expect(controller['shouldRandomizeFirstTrack']()).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('retains every original beyond the first 45 when blending a remote batch', () => {
    const ids = Array.from({length: 70}, (_, i) => 'T' + i);
    const harness = new SyntheticQueueHarness('PL_LONG', ids);
    shuffleStoreUpcomingTracks(harness.asStore(), undefined, undefined, [makeRawItem('remote', 'PL_LONG')]);
    expect(extractOriginalVideoIds(harness.snapshot())).toEqual(new Set([...ids, 'remote']));
    expect(harness.snapshot().items[0]?.videoId).toBe('T0');
  });

  it('prevents sequential 1, 2, 3, [Rec], 4 bug when delayed YTM /next overwrites store mid-recommendation-fetch (Issue #19)', async () => {
    const sequentialIds = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
    const harness = new SyntheticQueueHarness('PL_RACE', sequentialIds);
    const store = harness.asStore();

    // 1. Initial client-side shuffle stamps upcoming tracks and randomizes order
    expect(shuffleStoreUpcomingTracks(store)).toBe(true);
    expect(hasUnshuffledUpcomingInQueue(harness.state)).toBe(false);
    const preFetchFingerprint = computeLiveQueueFingerprint(harness.snapshot());

    // 2. While awaiting recommendation network call, YTM's delayed /next arrives and resets queue to T1..T8!
    const provider = new RecommendationProvider({
      fetchPlaylistRadio: vi.fn().mockImplementation(async () => {
        harness.state.items = sequentialIds.map((id, i) =>
          makeRawItem(id, 'PL_RACE', { selected: i === 0 })
        );
        return {
          candidates: makeCandidates('RACE_REC', 6),
          continuationToken: null,
        };
      }),
      fetchSeedRadio: vi.fn(),
    });

    await provider.takeCandidates(2, 'PL_RACE', ['T1'], {
      playlistVideoIds: harness.knownPlaylistIds,
      queueVideoIds: new Set(sequentialIds),
      recentHistoryIds: new Set(),
      sessionInsertedIds: harness.sessionInserted,
    });

    // 3. Both isStale() guards trip immediately: unshuffled overwrite detected AND live fingerprint changed!
    const liveSnap = harness.snapshot();
    const isStale =
      hasUnshuffledUpcomingInQueue(harness.state) ||
      computeLiveQueueFingerprint(liveSnap) !== preFetchFingerprint;
    expect(isStale).toBe(true);

    // 4. Subsequent reconcile re-shuffles the overwritten queue FIRST, then weaves recommendations into shuffled order!
    expect(shuffleStoreUpcomingTracks(store)).toBe(true);
    const inserted = await harness.reconcile(provider, 3);
    expect(inserted).toHaveLength(2);

    const finalOriginals = harness
      .snapshot()
      .items.filter((t) => !t.isExtensionInserted)
      .map((t) => t.videoId);
    expect(finalOriginals.slice(1)).not.toEqual(sequentialIds.slice(1));
  });
});

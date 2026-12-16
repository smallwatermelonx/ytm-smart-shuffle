import { describe, expect, it, vi } from 'vitest';
import {
  INSERTED_MARKER_KEY,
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

    // Small 5-track playlist at interval 3 -> inserts 1 track at index 3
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

    // Large 300-track playlist -> caps initial insertion to 2 lookahead slots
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

    // Initial reconcile inserts two recommended tracks at index 3 and index 7
    const initialInserted = await harness.reconcile(provider, 3);
    expect(initialInserted).toHaveLength(2);
    const firstRec = initialInserted[0]!;
    const secondRec = initialInserted[1]!;
    expect(harness.snapshot().items[3]?.videoId).toBe(firstRec);
    expect(harness.snapshot().items[7]?.videoId).toBe(secondRec);

    // Rapidly advance to firstRec (index 3) — currently playing a recommended track
    harness.advanceTo(3);

    // Disabling Smart Shuffle removes secondRec (unplayed) but keeps firstRec (currently playing!)
    const removedCount = harness.disable();
    expect(removedCount).toBe(1);
    expect(harness.snapshot().items[3]?.videoId).toBe(firstRec);
    expect(
      harness.snapshot().items.some((t) => t.videoId === secondRec)
    ).toBe(false);

    // Re-enabling inserts fresh unique candidates (no duplicate firstRec or secondRec)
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
    // User manually removes the first recommended track from index 3
    harness.state.items!.splice(3, 1);

    // Next reconcile sees the 2nd rec is still queued (1 upcoming rec) and fills only 1 new slot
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

    // Network failure on another playlist -> zero throws, queue remains intact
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
});

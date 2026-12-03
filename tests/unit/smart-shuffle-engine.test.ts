import { describe, expect, it } from 'vitest';
import {
  bindCandidatesToSlots,
  computeRemovableInsertedIndices,
  computeUpcomingInsertionSlots,
} from '../../src/core/smart-shuffle-engine';
import type {
  QueueSnapshot,
  QueueTrack,
  RecommendationCandidate,
} from '../../src/core/types';

function makeTrack(
  index: number,
  videoId: string,
  opts: { selected?: boolean; isExtensionInserted?: boolean } = {}
): QueueTrack {
  return {
    index,
    videoId,
    title: `Track ${videoId}`,
    artist: 'Artist',
    selected: Boolean(opts.selected),
    isExtensionInserted: Boolean(opts.isExtensionInserted),
  };
}

function makeCandidate(videoId: string): RecommendationCandidate {
  return {
    videoId,
    title: `Rec ${videoId}`,
    artist: 'Rec Artist',
    source: 'playlist-radio',
  };
}

function applyPlan(
  items: QueueTrack[],
  plan: ReturnType<typeof bindCandidatesToSlots>
): string[] {
  const result = items.map((t) => t.videoId);
  for (const step of plan) {
    result.splice(step.insertAtIndex, 0, step.candidate.videoId);
  }
  return result;
}

describe('SmartShuffleEngine scheduling', () => {
  it('matches spec example: A→D→B→F→C→E becomes A→D→B→R1→F→C→E→R2 at interval 3', () => {
    const items = ['A', 'D', 'B', 'F', 'C', 'E'].map((id, i) =>
      makeTrack(i, id, { selected: i === 0 })
    );
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_TEST',
      currentIndex: 0,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    const slots = computeUpcomingInsertionSlots({
      snapshot,
      interval: 3,
      lookaheadSlots: 2,
    });
    expect(slots).toEqual([{ insertAtIndex: 3 }, { insertAtIndex: 7 }]);

    const plan = bindCandidatesToSlots(slots, [
      makeCandidate('R1'),
      makeCandidate('R2'),
    ]);
    expect(applyPlan(items, plan)).toEqual([
      'A',
      'D',
      'B',
      'R1',
      'F',
      'C',
      'E',
      'R2',
    ]);
  });

  it('respects small-batch lookaheadSlots cap on large playlists', () => {
    const items = Array.from({ length: 120 }, (_, i) =>
      makeTrack(i, `T${i}`, { selected: i === 0 })
    );
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_LARGE',
      currentIndex: 0,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    const slots = computeUpcomingInsertionSlots({
      snapshot,
      interval: 3,
      lookaheadSlots: 2,
    });
    expect(slots).toHaveLength(2);
    expect(slots).toEqual([{ insertAtIndex: 3 }, { insertAtIndex: 7 }]);
  });

  it('does not double-insert when recommendations are already queued ahead', () => {
    const items = [
      makeTrack(0, 'A', { selected: true }),
      makeTrack(1, 'D'),
      makeTrack(2, 'B'),
      makeTrack(3, 'R1', { isExtensionInserted: true }),
      makeTrack(4, 'F'),
      makeTrack(5, 'C'),
      makeTrack(6, 'E'),
      makeTrack(7, 'R2', { isExtensionInserted: true }),
      makeTrack(8, 'G'),
    ];
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_TEST',
      currentIndex: 0,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    const slots = computeUpcomingInsertionSlots({
      snapshot,
      interval: 3,
      lookaheadSlots: 2,
    });
    expect(slots).toEqual([]);
  });

  it('supports interval = 1 (alternating original and recommended tracks)', () => {
    const items = ['A', 'B', 'C', 'D'].map((id, i) =>
      makeTrack(i, id, { selected: i === 0 })
    );
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_TEST',
      currentIndex: 0,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    const slots = computeUpcomingInsertionSlots({
      snapshot,
      interval: 1,
      lookaheadSlots: 2,
    });
    const plan = bindCandidatesToSlots(slots, [
      makeCandidate('R1'),
      makeCandidate('R2'),
    ]);
    expect(applyPlan(items, plan)).toEqual(['A', 'R1', 'B', 'R2', 'C', 'D']);
  });

  it('preserves cadence via lookback when playback advances past an original track', () => {
    const items = [
      makeTrack(0, 'A'),
      makeTrack(1, 'D', { selected: true }),
      makeTrack(2, 'B'),
      makeTrack(3, 'F'),
      makeTrack(4, 'C'),
    ];
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_TEST',
      currentIndex: 1,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    // A (idx 0) + D (idx 1) + B (idx 2) = 3 originals -> insert at index 3
    const slots = computeUpcomingInsertionSlots({
      snapshot,
      interval: 3,
      lookaheadSlots: 1,
    });
    expect(slots).toEqual([{ insertAtIndex: 3 }]);
  });

  it('returns empty plan while queue is generating or empty', () => {
    expect(
      computeUpcomingInsertionSlots({
        snapshot: {
          playlistId: 'PL_TEST',
          currentIndex: 0,
          shuffleEnabled: true,
          isGenerating: true,
          items: [makeTrack(0, 'A', { selected: true })],
        },
        interval: 3,
      })
    ).toEqual([]);

    expect(
      computeUpcomingInsertionSlots({
        snapshot: {
          playlistId: null,
          currentIndex: -1,
          shuffleEnabled: false,
          isGenerating: false,
          items: [],
        },
        interval: 3,
      })
    ).toEqual([]);
  });

  it('deduplicates candidates when binding to slots', () => {
    const slots = [{ insertAtIndex: 3 }, { insertAtIndex: 7 }];
    const plan = bindCandidatesToSlots(slots, [
      makeCandidate('R1'),
      makeCandidate('R1'),
      makeCandidate('R2'),
    ]);
    expect(plan.map((p) => p.candidate.videoId)).toEqual(['R1', 'R2']);
  });

  it('computes removable unplayed inserted indices in descending order without touching playing or original tracks', () => {
    const items = [
      makeTrack(0, 'R0', { isExtensionInserted: true }), // already played
      makeTrack(1, 'R1', { selected: true, isExtensionInserted: true }), // currently playing!
      makeTrack(2, 'A'),
      makeTrack(3, 'R2', { isExtensionInserted: true }), // unplayed rec
      makeTrack(4, 'B'),
      makeTrack(5, 'R3', { isExtensionInserted: true }), // unplayed rec
    ];
    const snapshot: QueueSnapshot = {
      playlistId: 'PL_TEST',
      currentIndex: 1,
      shuffleEnabled: true,
      isGenerating: false,
      items,
    };

    expect(computeRemovableInsertedIndices(snapshot)).toEqual([5, 3]);
  });
});

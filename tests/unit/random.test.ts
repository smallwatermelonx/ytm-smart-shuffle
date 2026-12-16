import { describe, expect, it, vi } from 'vitest';
import { fisherYatesShuffle } from '../../src/core/random';
import { RecommendationProvider } from '../../src/core/recommendation-provider';
import type { RecommendationCandidate } from '../../src/core/types';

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
});

import { describe, expect, it, vi } from 'vitest';
import {
  RecommendationProvider,
  type CandidateFilterContext,
} from '../../src/core/recommendation-provider';
import type {
  RecommendationCandidate,
  RecommendationTransport,
} from '../../src/core/types';

function cand(
  videoId: string,
  source: 'playlist-radio' | 'seed-radio' = 'playlist-radio'
): RecommendationCandidate {
  return { videoId, title: `Song ${videoId}`, artist: 'Artist', source };
}

function emptyFilter(
  overrides: Partial<CandidateFilterContext> = {}
): CandidateFilterContext {
  return {
    playlistVideoIds: new Set(),
    queueVideoIds: new Set(),
    recentHistoryIds: new Set(),
    sessionInsertedIds: new Set(),
    ...overrides,
  };
}

describe('RecommendationProvider', () => {
  it('filters playlist/queue/recent/session IDs and deduplicates candidates', async () => {
    const transport: RecommendationTransport = {
      fetchPlaylistRadio: vi.fn().mockResolvedValue({
        candidates: [
          cand('IN_PL'),
          cand('IN_QUEUE'),
          cand('IN_RECENT'),
          cand('IN_SESSION'),
          cand('REC_1'),
          cand('REC_2'),
          cand('REC_1'), // duplicate
          cand('REC_3'),
        ],
        continuationToken: null,
      }),
      fetchSeedRadio: vi.fn().mockResolvedValue({
        candidates: [],
        continuationToken: null,
      }),
    };

    const provider = new RecommendationProvider(transport);
    const result = await provider.takeCandidates(
      3,
      'PL_1',
      ['SEED_1'],
      emptyFilter({
        playlistVideoIds: new Set(['IN_PL']),
        queueVideoIds: new Set(['IN_QUEUE']),
        recentHistoryIds: new Set(['IN_RECENT']),
        sessionInsertedIds: new Set(['IN_SESSION']),
      })
    );

    expect(result.map((r) => r.videoId).sort()).toEqual([
      'REC_1',
      'REC_2',
      'REC_3',
    ]);
    expect(transport.fetchPlaylistRadio).toHaveBeenCalledTimes(1);
    expect(transport.fetchSeedRadio).not.toHaveBeenCalled();
  });

  it('paginates Playlist Radio via continuation token on subsequent requests', async () => {
    const fetchPlaylistRadio = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: [cand('R1'), cand('R2')],
        continuationToken: 'CONT_PAGE_2',
      })
      .mockResolvedValueOnce({
        candidates: [cand('R3'), cand('R4')],
        continuationToken: null,
      });

    const provider = new RecommendationProvider({
      fetchPlaylistRadio,
      fetchSeedRadio: vi.fn().mockResolvedValue({
        candidates: [],
        continuationToken: null,
      }),
    });

    const first = await provider.takeCandidates(2, 'PL_1', [], emptyFilter());
    expect(first.map((r) => r.videoId).sort()).toEqual(['R1', 'R2']);

    const second = await provider.takeCandidates(2, 'PL_1', [], emptyFilter());
    expect(second.map((r) => r.videoId).sort()).toEqual(['R3', 'R4']);
    expect(fetchPlaylistRadio).toHaveBeenNthCalledWith(2, 'PL_1', 'CONT_PAGE_2');
  });

  it('falls back to Seed-Track Radio for Liked Music (LM) or when Playlist Radio fails', async () => {
    const fetchPlaylistRadio = vi
      .fn()
      .mockRejectedValue(new Error('Network timeout'));
    const fetchSeedRadio = vi.fn().mockResolvedValue({
      candidates: [cand('S1', 'seed-radio'), cand('S2', 'seed-radio')],
      continuationToken: null,
    });

    const provider = new RecommendationProvider({
      fetchPlaylistRadio,
      fetchSeedRadio,
    });

    const fromError = await provider.takeCandidates(
      2,
      'PL_BROKEN',
      ['SEED_A'],
      emptyFilter()
    );
    expect(fromError.map((r) => r.videoId).sort()).toEqual(['S1', 'S2']);
    expect(fetchSeedRadio).toHaveBeenCalledWith('SEED_A', null);

    // Switching to Liked Music (LM) skips playlist radio and uses seed radio directly
    fetchPlaylistRadio.mockClear();
    fetchSeedRadio.mockClear();
    const fromLm = await provider.takeCandidates(
      2,
      'LM',
      ['SEED_B'],
      emptyFilter()
    );
    expect(fetchPlaylistRadio).not.toHaveBeenCalled();
    expect(fetchSeedRadio).toHaveBeenCalledWith('SEED_B', null);
    expect(fromLm.map((r) => r.videoId).sort()).toEqual(['S1', 'S2']);
  });

  it('degrades gracefully when all transports fail', async () => {
    const provider = new RecommendationProvider({
      fetchPlaylistRadio: vi.fn().mockRejectedValue(new Error('offline')),
      fetchSeedRadio: vi.fn().mockRejectedValue(new Error('offline')),
    });

    const result = await provider.takeCandidates(
      2,
      'PL_1',
      ['SEED_1'],
      emptyFilter()
    );
    expect(result).toEqual([]);
    expect(provider.getLastError()).toBe('offline');
  });
});

import { describe, expect, it } from 'vitest';
import {
  PlaylistShuffleDeck,
  normalizePrimaryArtist,
  orderSpotifyTrueShuffle,
  spreadTracksByArtist,
} from '../../src/core/true-shuffle';

interface MockTrack {
  id: string;
  artist: string;
}

describe('Spotify-style True Shuffle Engine (v0.3.0)', () => {
  it('normalizes featured, collaboration, and multi-artist credits without splitting names like Daft Punk or AC/DC', () => {
    expect(normalizePrimaryArtist('Jay Chou feat. A-MEI')).toBe('jay chou');
    expect(normalizePrimaryArtist('Taylor Swift ft. Post Malone')).toBe(
      'taylor swift'
    );
    expect(normalizePrimaryArtist('Daft Punk & Pharrell Williams')).toBe(
      'daft punk'
    );
    expect(normalizePrimaryArtist('AC/DC')).toBe('ac/dc');
    expect(normalizePrimaryArtist(' Kenshi Yonezu × King Gnu ')).toBe(
      'kenshi yonezu'
    );
    expect(normalizePrimaryArtist('YOASOBI · Ayase')).toBe('yoasobi');
  });

  it('spreadTracksByArtist breaks consecutive same-artist clumps while preserving exact tracks', () => {
    const clumped: MockTrack[] = [
      { id: '1', artist: 'Jay Chou' },
      { id: '2', artist: 'Jay Chou feat. Ashin' },
      { id: '3', artist: 'Jay Chou' },
      { id: '4', artist: 'Eason Chan' },
      { id: '5', artist: 'Daft Punk' },
      { id: '6', artist: 'Taylor Swift' },
    ];

    const spread = spreadTracksByArtist(
      clumped,
      (t) => t.artist,
      (t) => t.id
    );

    expect(spread.map((t) => t.id).sort()).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
    for (let i = 1; i < spread.length; i++) {
      const prev = normalizePrimaryArtist(spread[i - 1]!.artist);
      const cur = normalizePrimaryArtist(spread[i]!.artist);
      expect(cur).not.toBe(prev);
    }
  });

  it('orderSpotifyTrueShuffle avoids recent starter tracks in BOTH slot #1 and slot #2 across repeated launches', () => {
    const tracks: MockTrack[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `SONG_${idx + 1}`,
      artist: `Artist_${(idx % 5) + 1}`,
    }));
    const avoid = new Set([
      'SONG_1',
      'SONG_2',
      'SONG_3',
      'SONG_4',
      'SONG_5',
      'SONG_6',
    ]);

    const firstSlotDistribution = new Set<string>();
    for (let trial = 0; trial < 40; trial++) {
      const ordered = orderSpotifyTrueShuffle(tracks, {
        avoidLeadingIds: avoid,
        getId: (t) => t.id,
        getArtist: (t) => t.artist,
      });

      expect(ordered).toHaveLength(12);
      expect(avoid.has(ordered[0]!.id)).toBe(false);
      expect(avoid.has(ordered[1]!.id)).toBe(false);
      firstSlotDistribution.add(ordered[0]!.id);
    }

    expect(firstSlotDistribution.size).toBeGreaterThan(2);
  });

  it('PlaylistShuffleDeck samples across >25-track playlists without replacement and auto-refills cycle', () => {
    const deck = new PlaylistShuffleDeck();
    const fullPlaylistIds = Array.from(
      { length: 100 },
      (_, idx) => `PL_TRACK_${idx + 1}`
    );
    const liveInitial25 = new Set(fullPlaylistIds.slice(0, 25));

    deck.registerPlaylistTracks('PL_BIG', fullPlaylistIds);
    deck.markPlayedOrQueued(liveInitial25);
    expect(deck.getTotalKnownCount()).toBe(100);

    // Draw all remaining 75 remote tracks in 5 batches of 15 without any duplicate
    const drawnRemote = new Set<string>();
    for (let batch = 0; batch < 5; batch++) {
      const picked = deck.sampleUnloadedTracks('PL_BIG', 15, liveInitial25);
      expect(picked).toHaveLength(15);
      for (const id of picked) {
        expect(liveInitial25.has(id)).toBe(false);
        expect(drawnRemote.has(id)).toBe(false);
        drawnRemote.add(id);
      }
    }
    expect(drawnRemote.size).toBe(75);

    // Next draw automatically recycles the exhausted deck cycle instead of starving
    const recycledBatch = deck.sampleUnloadedTracks('PL_BIG', 14, liveInitial25);
    expect(recycledBatch).toHaveLength(14);
    for (const id of recycledBatch) {
      expect(liveInitial25.has(id)).toBe(false);
    }
  });
});

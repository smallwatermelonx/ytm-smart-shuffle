import { cryptoRandom, fisherYatesShuffle } from './random';

/**
 * Normalizes an artist string to its primary artist token so tracks by the same
 * lead artist (including "Artist feat. X" or "Artist & Y") can be spaced apart
 * like Spotify's anti-clustering shuffle, without splitting band names like
 * "Daft Punk", "Taylor Swift", or "AC/DC".
 */
export function normalizePrimaryArtist(rawArtist: string | undefined): string {
  if (!rawArtist) return '';
  const cleaned = rawArtist
    .toLowerCase()
    .split(
      /(?:\s*,\s*|\s+&\s+|\s+\b(?:feat|ft)\.?(?:\s+|$)|\s*[×·•]\s*|\s+\/\s+)/i
    )[0];
  return (cleaned ?? '').trim();
}

/**
 * Spotify-style anti-clustering post-pass over a Fisher-Yates shuffled list.
 * Spaces apart consecutive tracks by the same primary artist (or identical track ID)
 * by swapping forward with the nearest non-conflicting track whenever diversity exists.
 */
export function spreadTracksByArtist<T>(
  shuffled: readonly T[],
  getArtist: (item: T) => string,
  getId?: (item: T) => string
): T[] {
  const result = shuffled.slice();
  if (result.length < 3) return result;

  for (let i = 1; i < result.length; i++) {
    const prevArtist = normalizePrimaryArtist(getArtist(result[i - 1]!));
    const prevId = getId ? getId(result[i - 1]!) : '';
    const curArtist = normalizePrimaryArtist(getArtist(result[i]!));
    const curId = getId ? getId(result[i]!) : '';

    const artistClash = Boolean(prevArtist) && curArtist === prevArtist;
    const idClash = Boolean(prevId) && curId === prevId;
    if (!artistClash && !idClash) continue;

    const prev2Artist =
      i >= 2 ? normalizePrimaryArtist(getArtist(result[i - 2]!)) : '';

    let swapIdx = -1;
    // Prefer a candidate that differs from both i-1 and i-2
    for (let j = i + 1; j < result.length; j++) {
      const candArtist = normalizePrimaryArtist(getArtist(result[j]!));
      const candId = getId ? getId(result[j]!) : '';
      if (
        (!prevArtist || candArtist !== prevArtist) &&
        (!prev2Artist || candArtist !== prev2Artist) &&
        (!prevId || candId !== prevId)
      ) {
        swapIdx = j;
        break;
      }
    }
    // Fallback: differ from immediate predecessor i-1
    if (swapIdx === -1) {
      for (let j = i + 1; j < result.length; j++) {
        const candArtist = normalizePrimaryArtist(getArtist(result[j]!));
        const candId = getId ? getId(result[j]!) : '';
        if (
          (!prevArtist || candArtist !== prevArtist) &&
          (!prevId || candId !== prevId)
        ) {
          swapIdx = j;
          break;
        }
      }
    }

    if (swapIdx > i) {
      const tmp = result[i]!;
      result[i] = result[swapIdx]!;
      result[swapIdx] = tmp;
    }
  }

  return result;
}

export interface TrueShuffleOrderOptions<T> {
  rng?: () => number;
  /** Track IDs recently used to start/open this playlist; avoided for leading slots (#1 & #2). */
  avoidLeadingIds?: ReadonlySet<string>;
  getId: (item: T) => string;
  getArtist?: (item: T) => string;
}

/**
 * Produces a Spotify-grade true shuffle order:
 * 1. Web Crypto unbiased Fisher-Yates permutation;
 * 2. Guaranteed non-identity order for lists >= 2 tracks;
 * 3. Artist anti-clustering pass so same-artist tracks don't clump together;
 * 4. Leading-slot rotation (`#1` and `#2`) avoiding `avoidLeadingIds` so re-opening
 *    a playlist never starts with the same first/second songs.
 */
export function orderSpotifyTrueShuffle<T>(
  items: readonly T[],
  options: TrueShuffleOrderOptions<T>
): T[] {
  if (items.length <= 1) return items.slice();

  const rng = options.rng ?? cryptoRandom;
  let ordered = fisherYatesShuffle(items, rng);

  // Guarantee order actually changes relative to input so small playlists never look stuck
  const identical = ordered.every((item, idx) => item === items[idx]);
  if (identical && ordered.length >= 2) {
    const pivot = 1 + Math.floor(rng() * (ordered.length - 1));
    ordered = [...ordered.slice(pivot), ...ordered.slice(0, pivot)];
  }

  if (options.getArtist) {
    ordered = spreadTracksByArtist(ordered, options.getArtist, options.getId);
  }

  const avoid = options.avoidLeadingIds;
  if (avoid && avoid.size > 0 && ordered.length > 1) {
    const leadSlots = Math.min(2, ordered.length - 1);

    const findReplacement = (
      startIdx: number,
      endIdx: number,
      prevArtist: string
    ): number => {
      let fallbackIdx = -1;
      for (let j = startIdx; j < endIdx; j++) {
        const candId = options.getId(ordered[j]!);
        if (!candId || avoid.has(candId)) continue;
        const candArtist = options.getArtist
          ? normalizePrimaryArtist(options.getArtist(ordered[j]!))
          : '';
        if (!prevArtist || candArtist !== prevArtist) {
          return j;
        }
        if (fallbackIdx === -1) {
          fallbackIdx = j;
        }
      }
      return fallbackIdx;
    };

    for (let slot = 0; slot < leadSlots; slot++) {
      const currentId = options.getId(ordered[slot]!);
      if (!currentId || !avoid.has(currentId)) continue;

      const prevArtist =
        slot > 0 && options.getArtist
          ? normalizePrimaryArtist(options.getArtist(ordered[slot - 1]!))
          : '';

      // Prefer pulling from j >= leadSlots first so an already non-avoided item
      // in slot 1 is preserved; fall back to slot + 1..leadSlots when scarce.
      let replacementIdx = findReplacement(leadSlots, ordered.length, prevArtist);
      if (replacementIdx === -1 && slot + 1 < leadSlots) {
        replacementIdx = findReplacement(slot + 1, leadSlots, prevArtist);
      }

      if (replacementIdx > slot) {
        const tmp = ordered[slot]!;
        ordered[slot] = ordered[replacementIdx]!;
        ordered[replacementIdx] = tmp;
      }
    }
  }

  return ordered;
}

/**
 * Full-playlist bag/deck sampler (sampling without replacement across >25-track playlists).
 * Ensures tracks 26..1,500+ of large playlists are drawn with equal probability alongside
 * the initial 25-track DOM window loaded by YouTube Music, automatically starting a fresh
 * cycle once every song in the playlist has been drawn.
 */
export class PlaylistShuffleDeck {
  private readonly rng: () => number;
  private activePlaylistId: string | null = null;
  private allKnownTrackIds = new Set<string>();
  private drawnInCurrentCycle = new Set<string>();

  constructor(rng: () => number = cryptoRandom) {
    this.rng = rng;
  }

  ensurePlaylist(playlistId: string | null): void {
    if (this.activePlaylistId !== playlistId) {
      this.activePlaylistId = playlistId;
      this.allKnownTrackIds.clear();
      this.drawnInCurrentCycle.clear();
    }
  }

  registerPlaylistTracks(
    playlistId: string | null,
    trackIds: Iterable<string>
  ): void {
    this.ensurePlaylist(playlistId);
    for (const id of trackIds) {
      if (id) this.allKnownTrackIds.add(id);
    }
  }

  markPlayedOrQueued(trackIds: Iterable<string>): void {
    for (const id of trackIds) {
      if (id) this.drawnInCurrentCycle.add(id);
    }
  }

  getTotalKnownCount(): number {
    return this.allKnownTrackIds.size;
  }

  /**
   * Samples up to `maxCount` track IDs from the full playlist that are NOT currently
   * present in the live queue (`liveQueueIds`), prioritizing tracks not yet drawn in
   * this deck cycle and not in `avoidIds`. Automatically recycles the deck when exhausted.
   */
  sampleUnloadedTracks(
    playlistId: string | null,
    maxCount: number,
    liveQueueIds: ReadonlySet<string>,
    avoidIds: ReadonlySet<string> = new Set()
  ): string[] {
    this.ensurePlaylist(playlistId);
    if (maxCount <= 0 || this.allKnownTrackIds.size === 0) return [];

    const remotePool: string[] = [];
    for (const id of this.allKnownTrackIds) {
      if (!liveQueueIds.has(id)) {
        remotePool.push(id);
      }
    }
    if (remotePool.length === 0) return [];

    let freshCycleCandidates = remotePool.filter(
      (id) => !this.drawnInCurrentCycle.has(id)
    );
    if (freshCycleCandidates.length === 0) {
      // Every song in the playlist has been drawn once -> start a fresh deck cycle!
      this.drawnInCurrentCycle.clear();
      for (const liveId of liveQueueIds) {
        this.drawnInCurrentCycle.add(liveId);
      }
      freshCycleCandidates = remotePool.slice();
    }

    const preferred = fisherYatesShuffle(
      freshCycleCandidates.filter((id) => !avoidIds.has(id)),
      this.rng
    );
    const fallbackAvoided = fisherYatesShuffle(
      freshCycleCandidates.filter((id) => avoidIds.has(id)),
      this.rng
    );

    const chosen = [...preferred, ...fallbackAvoided].slice(0, maxCount);
    for (const id of chosen) {
      this.drawnInCurrentCycle.add(id);
    }
    return chosen;
  }
}

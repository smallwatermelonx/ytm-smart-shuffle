import type {
  RecommendationCandidate,
  RecommendationTransport,
} from './types';

export interface CandidateFilterContext {
  playlistVideoIds: ReadonlySet<string>;
  queueVideoIds: ReadonlySet<string>;
  recentHistoryIds: ReadonlySet<string>;
  sessionInsertedIds: ReadonlySet<string>;
}

/**
 * Maintains an ordered recommendation candidate pool for the active playlist.
 * Preserves YouTube Music's native recommendation ranking rather than randomly
 * shuffling candidates, and falls back from Playlist Radio (RDAMPL) to
 * Seed-Track Radio (RDAMVM) when needed.
 */
export class RecommendationProvider {
  private activePlaylistKey: string | null = null;
  private pool: RecommendationCandidate[] = [];
  private seenCandidateIds = new Set<string>();
  private playlistContinuation: string | null = null;
  private playlistRadioExhausted = false;
  private triedSeedIds = new Set<string>();
  private lastError: string | null = null;

  constructor(private readonly transport: RecommendationTransport) {}

  getPoolSize(): number {
    return this.pool.length;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  reset(playlistKey: string | null = null): void {
    this.activePlaylistKey = playlistKey;
    this.pool = [];
    this.seenCandidateIds.clear();
    this.playlistContinuation = null;
    this.playlistRadioExhausted = false;
    this.triedSeedIds.clear();
    this.lastError = null;
  }

  private ensureContext(playlistKey: string): void {
    if (this.activePlaylistKey !== playlistKey) {
      this.reset(playlistKey);
    }
  }

  private isEligible(
    videoId: string,
    filter: CandidateFilterContext
  ): boolean {
    if (!videoId) return false;
    if (filter.playlistVideoIds.has(videoId)) return false;
    if (filter.queueVideoIds.has(videoId)) return false;
    if (filter.recentHistoryIds.has(videoId)) return false;
    if (filter.sessionInsertedIds.has(videoId)) return false;
    return true;
  }

  private enqueueCandidates(
    candidates: RecommendationCandidate[],
    filter: CandidateFilterContext
  ): number {
    let added = 0;
    for (const c of candidates) {
      if (!c.videoId || this.seenCandidateIds.has(c.videoId)) continue;
      this.seenCandidateIds.add(c.videoId);
      if (this.isEligible(c.videoId, filter)) {
        this.pool.push(c);
        added++;
      }
    }
    return added;
  }

  /**
   * Pulls up to `count` eligible candidates in native ranking order,
   * automatically fetching from Playlist Radio and falling back to Seed-Track Radio.
   */
  async takeCandidates(
    count: number,
    playlistId: string | null,
    seedVideoIds: string[],
    filter: CandidateFilterContext
  ): Promise<RecommendationCandidate[]> {
    const contextKey = playlistId ?? `seeds:${seedVideoIds[0] ?? 'none'}`;
    this.ensureContext(contextKey);
    this.lastError = null;

    // First prune any pooled items that became ineligible (e.g. user added them)
    this.pool = this.pool.filter((c) => this.isEligible(c.videoId, filter));

    if (this.pool.length < count) {
      await this.refillPool(count, playlistId, seedVideoIds, filter);
    }

    const result: RecommendationCandidate[] = [];
    while (result.length < count && this.pool.length > 0) {
      const next = this.pool.shift()!;
      if (this.isEligible(next.videoId, filter)) {
        result.push(next);
      }
    }
    return result;
  }

  private async refillPool(
    minNeeded: number,
    playlistId: string | null,
    seedVideoIds: string[],
    filter: CandidateFilterContext
  ): Promise<void> {
    // 1. Primary: Playlist Radio (RDAMPL<playlistId>)
    const canTryPlaylistRadio =
      Boolean(playlistId) &&
      !this.playlistRadioExhausted &&
      playlistId !== 'LM'; // Liked Music typically requires seed-track radio

    if (canTryPlaylistRadio && playlistId) {
      try {
        const res = await this.transport.fetchPlaylistRadio(
          playlistId,
          this.playlistContinuation
        );
        this.enqueueCandidates(res.candidates, filter);
        this.playlistContinuation = res.continuationToken;
        if (!res.continuationToken || res.candidates.length === 0) {
          this.playlistRadioExhausted = true;
        }
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.playlistRadioExhausted = true;
      }
    }

    if (this.pool.length >= minNeeded) return;

    // 2. Fallback / Secondary: Seed-Track Radio (RDAMVM<videoId>)
    for (const seedId of seedVideoIds) {
      if (this.pool.length >= minNeeded) break;
      if (!seedId || this.triedSeedIds.has(seedId)) continue;
      this.triedSeedIds.add(seedId);

      try {
        const res = await this.transport.fetchSeedRadio(seedId, null);
        this.enqueueCandidates(res.candidates, filter);
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }
}

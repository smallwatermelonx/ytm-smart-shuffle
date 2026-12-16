import { cryptoRandom, fisherYatesShuffle } from './random';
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

export interface RecommendationProviderOptions {
  now?: () => number;
  rng?: () => number;
  maxTransientRetries?: number;
  baseCooldownMs?: number;
}

const DEFAULT_MAX_TRANSIENT_RETRIES = 3;
const DEFAULT_BASE_COOLDOWN_MS = 15_000;

/**
 * Maintains a randomized recommendation candidate pool for the active playlist.
 * - Shuffles each fetched candidate batch with Fisher-Yates so repeated
 *   sessions do not deterministically pick the same top radio tracks.
 * - Falls back from Playlist Radio (RDAMPL) to Seed-Track Radio (RDAMVM).
 * - Recovers from transient network errors via bounded retries + cooldown
 *   instead of permanently exhausting recommendation sources on a single blip.
 */
export class RecommendationProvider {
  private readonly nowFn: () => number;
  private readonly rngFn: () => number;
  private readonly maxTransientRetries: number;
  private readonly baseCooldownMs: number;

  private activePlaylistKey: string | null = null;
  private pool: RecommendationCandidate[] = [];
  private seenCandidateIds = new Set<string>();
  private playlistContinuation: string | null = null;
  private playlistRadioExhausted = false;
  private playlistRadioFailures = 0;
  private playlistRadioCooldownUntil = 0;
  private exhaustedSeedIds = new Set<string>();
  private seedFailureCounts = new Map<string, number>();
  private lastError: string | null = null;

  constructor(
    private readonly transport: RecommendationTransport,
    options: RecommendationProviderOptions = {}
  ) {
    this.nowFn = options.now ?? (() => Date.now());
    this.rngFn = options.rng ?? cryptoRandom;
    this.maxTransientRetries =
      options.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES;
    this.baseCooldownMs = options.baseCooldownMs ?? DEFAULT_BASE_COOLDOWN_MS;
  }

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
    this.playlistRadioFailures = 0;
    this.playlistRadioCooldownUntil = 0;
    this.exhaustedSeedIds.clear();
    this.seedFailureCounts.clear();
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
    const fresh: RecommendationCandidate[] = [];
    for (const c of candidates) {
      if (!c.videoId || this.seenCandidateIds.has(c.videoId)) continue;
      this.seenCandidateIds.add(c.videoId);
      if (this.isEligible(c.videoId, filter)) {
        fresh.push(c);
      }
    }
    if (fresh.length === 0) return 0;
    const shuffled = fisherYatesShuffle(fresh, this.rngFn);
    this.pool.push(...shuffled);
    return shuffled.length;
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

    // Prune any pooled items that became ineligible (e.g. hydrated playlist IDs or user additions)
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
    const now = this.nowFn();

    // 1. Primary: Playlist Radio (RDAMPL<playlistId>)
    const canTryPlaylistRadio =
      Boolean(playlistId) &&
      !this.playlistRadioExhausted &&
      playlistId !== 'LM' && // Liked Music requires seed-track radio
      now >= this.playlistRadioCooldownUntil;

    if (canTryPlaylistRadio && playlistId) {
      try {
        const res = await this.transport.fetchPlaylistRadio(
          playlistId,
          this.playlistContinuation
        );
        this.playlistRadioFailures = 0;
        this.playlistRadioCooldownUntil = 0;
        this.enqueueCandidates(res.candidates, filter);
        this.playlistContinuation = res.continuationToken;
        if (!res.continuationToken || res.candidates.length === 0) {
          this.playlistRadioExhausted = true;
        }
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.playlistRadioFailures++;
        if (this.playlistRadioFailures >= this.maxTransientRetries) {
          this.playlistRadioExhausted = true;
        } else {
          const delay =
            this.baseCooldownMs * Math.pow(2, this.playlistRadioFailures - 1);
          this.playlistRadioCooldownUntil = now + delay;
        }
      }
    }

    if (this.pool.length >= minNeeded) return;

    // 2. Fallback / Secondary: Seed-Track Radio (RDAMVM<videoId>)
    for (const seedId of seedVideoIds) {
      if (this.pool.length >= minNeeded) break;
      if (!seedId || this.exhaustedSeedIds.has(seedId)) continue;

      try {
        const res = await this.transport.fetchSeedRadio(seedId, null);
        this.exhaustedSeedIds.add(seedId);
        this.seedFailureCounts.delete(seedId);
        this.enqueueCandidates(res.candidates, filter);
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        const failures = (this.seedFailureCounts.get(seedId) ?? 0) + 1;
        this.seedFailureCounts.set(seedId, failures);
        if (failures >= this.maxTransientRetries) {
          this.exhaustedSeedIds.add(seedId);
        }
      }
    }
  }
}

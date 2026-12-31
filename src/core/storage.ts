import {
  DEFAULT_SETTINGS,
  MAX_FADE_DURATION_SEC,
  MAX_INTERVAL,
  MAX_RECENT_HISTORY,
  MAX_RECENT_STARTS_PER_PLAYLIST,
  MAX_TRACKED_PLAYLISTS,
  MIN_FADE_DURATION_SEC,
  MIN_INTERVAL,
  RECENT_HISTORY_TTL_MS,
  type LanguageSetting,
  type RecentRecommendation,
  type SmartShuffleSettings,
} from './types';

export const LEGACY_STORAGE_KEY = 'ytm_smart_shuffle_settings_v1';
export const PREFS_STORAGE_KEY = 'ytm_smart_shuffle_prefs_v1';
export const HISTORY_STORAGE_KEY = 'ytm_smart_shuffle_history_v1';
export const SHUFFLE_MEMORY_STORAGE_KEY = 'ytm_smart_shuffle_memory_v1';

export type SmartShufflePrefs = Pick<
  SmartShuffleSettings,
  'enabled' | 'interval' | 'language' | 'fadeEnabled' | 'fadeDurationSec'
>;

export function clampInterval(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SETTINGS.interval;
  return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(num)));
}

export function clampFadeDuration(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SETTINGS.fadeDurationSec;
  return Math.max(
    MIN_FADE_DURATION_SEC,
    Math.min(MAX_FADE_DURATION_SEC, Math.round(num))
  );
}

export function normalizeLanguage(value: unknown): LanguageSetting {
  if (value === 'en' || value === 'zh-CN' || value === 'auto') {
    return value;
  }
  return DEFAULT_SETTINGS.language;
}

export function normalizeRecentStartsMap(
  raw: unknown,
  maxPlaylists: number = MAX_TRACKED_PLAYLISTS,
  maxPerPlaylist: number = MAX_RECENT_STARTS_PER_PLAYLIST
): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  const normalized: Record<string, string[]> = {};
  let count = 0;

  for (const [key, list] of entries) {
    if (!key || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const item of list) {
      if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        cleaned.push(item);
        if (cleaned.length >= maxPerPlaylist) break;
      }
    }
    if (cleaned.length > 0) {
      normalized[key] = cleaned;
      count++;
      if (count >= maxPlaylists) break;
    }
  }
  return normalized;
}

export function appendPlaylistRecentStarts(
  existing: Record<string, string[]> | undefined,
  playlistKey: string,
  videoIds: string[],
  maxPlaylists: number = MAX_TRACKED_PLAYLISTS,
  maxPerPlaylist: number = MAX_RECENT_STARTS_PER_PLAYLIST
): Record<string, string[]> {
  const base = normalizeRecentStartsMap(existing, maxPlaylists, maxPerPlaylist);
  if (!playlistKey) return base;
  const freshIds = videoIds.filter(
    (id) => typeof id === 'string' && id.length > 0
  );
  if (freshIds.length === 0) return base;

  const prior = base[playlistKey] ?? [];
  const combined: string[] = [];
  const seen = new Set<string>();
  for (const id of [...freshIds, ...prior]) {
    if (!seen.has(id)) {
      seen.add(id);
      combined.push(id);
      if (combined.length >= maxPerPlaylist) break;
    }
  }

  // Re-insert touched playlistKey first so bounded pruning retains active playlists (MRU order)
  const next: Record<string, string[]> = { [playlistKey]: combined };
  let count = 1;
  for (const [k, v] of Object.entries(base)) {
    if (k === playlistKey) continue;
    if (count >= maxPlaylists) break;
    next[k] = v;
    count++;
  }
  return next;
}

export function pruneRecentHistory(
  entries: unknown,
  now: number = Date.now(),
  maxEntries: number = MAX_RECENT_HISTORY,
  ttlMs: number = RECENT_HISTORY_TTL_MS
): RecentRecommendation[] {
  if (!Array.isArray(entries)) return [];
  const cutoff = now - ttlMs;
  const dedup = new Map<string, number>();

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Partial<RecentRecommendation>;
    if (typeof raw.videoId !== 'string' || raw.videoId.length === 0) continue;
    const ts = typeof raw.recommendedAt === 'number' ? raw.recommendedAt : 0;
    if (ts < cutoff) continue;
    const prev = dedup.get(raw.videoId);
    if (prev === undefined || ts > prev) {
      dedup.set(raw.videoId, ts);
    }
  }

  return Array.from(dedup.entries())
    .map(([videoId, recommendedAt]) => ({ videoId, recommendedAt }))
    .sort((a, b) => b.recommendedAt - a.recommendedAt)
    .slice(0, maxEntries);
}

export function normalizePrefs(raw: unknown): SmartShufflePrefs {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: DEFAULT_SETTINGS.enabled,
      interval: DEFAULT_SETTINGS.interval,
      language: DEFAULT_SETTINGS.language,
      fadeEnabled: DEFAULT_SETTINGS.fadeEnabled,
      fadeDurationSec: DEFAULT_SETTINGS.fadeDurationSec,
    };
  }
  const obj = raw as Partial<SmartShufflePrefs>;
  return {
    enabled: Boolean(obj.enabled),
    interval: clampInterval(obj.interval),
    language: normalizeLanguage(obj.language),
    fadeEnabled:
      typeof obj.fadeEnabled === 'boolean'
        ? obj.fadeEnabled
        : DEFAULT_SETTINGS.fadeEnabled,
    fadeDurationSec: clampFadeDuration(obj.fadeDurationSec),
  };
}

export function normalizeSettings(
  raw: unknown,
  now: number = Date.now()
): SmartShuffleSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_SETTINGS,
      recentRecommendations: [],
      recentStartsByPlaylist: {},
    };
  }
  const obj = raw as Partial<SmartShuffleSettings>;
  return {
    ...normalizePrefs(obj),
    recentRecommendations: pruneRecentHistory(obj.recentRecommendations, now),
    recentStartsByPlaylist: normalizeRecentStartsMap(
      obj.recentStartsByPlaylist
    ),
  };
}

export function appendRecentHistory(
  existing: RecentRecommendation[],
  videoIds: string[],
  now: number = Date.now()
): RecentRecommendation[] {
  const additions: RecentRecommendation[] = videoIds
    .filter((id) => typeof id === 'string' && id.length > 0)
    .map((videoId) => ({ videoId, recommendedAt: now }));
  return pruneRecentHistory([...additions, ...existing], now);
}

export interface StorageBackend {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export function createChromeStorageBackend(): StorageBackend {
  return {
    async get(key: string): Promise<unknown> {
      const result = await chrome.storage.local.get(key);
      return result[key];
    },
    async set(key: string, value: unknown): Promise<void> {
      await chrome.storage.local.set({ [key]: value });
    },
  };
}

/**
 * Persists user preferences, recommendation history, and per-playlist start-track
 * memory under separate keys with an in-process write queue so concurrent updates
 * never clobber each other.
 */
export class SettingsStore {
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly backend: StorageBackend) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  private async loadRaw(now: number): Promise<SmartShuffleSettings> {
    const [rawPrefs, rawHistory, rawMemory] = await Promise.all([
      this.backend.get(PREFS_STORAGE_KEY),
      this.backend.get(HISTORY_STORAGE_KEY),
      this.backend.get(SHUFFLE_MEMORY_STORAGE_KEY),
    ]);

    // Backward-compatible fallback to v0.1.0 single-key storage for whichever key is not yet migrated
    let legacyObj: Partial<SmartShuffleSettings> | null = null;
    if (rawPrefs === undefined || rawHistory === undefined) {
      const legacy = await this.backend.get(LEGACY_STORAGE_KEY);
      if (legacy && typeof legacy === 'object') {
        legacyObj = legacy as Partial<SmartShuffleSettings>;
      }
    }

    return {
      ...normalizePrefs(rawPrefs !== undefined ? rawPrefs : legacyObj),
      recentRecommendations: pruneRecentHistory(
        rawHistory !== undefined ? rawHistory : legacyObj?.recentRecommendations,
        now
      ),
      recentStartsByPlaylist: normalizeRecentStartsMap(rawMemory),
    };
  }

  async load(now: number = Date.now()): Promise<SmartShuffleSettings> {
    return this.enqueue(() => this.loadRaw(now));
  }

  async save(
    settings: SmartShuffleSettings,
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const normalized = normalizeSettings(settings, now);
      const prefs: SmartShufflePrefs = {
        enabled: normalized.enabled,
        interval: normalized.interval,
        language: normalized.language,
        fadeEnabled: normalized.fadeEnabled,
        fadeDurationSec: normalized.fadeDurationSec,
      };
      await Promise.all([
        this.backend.set(PREFS_STORAGE_KEY, prefs),
        this.backend.set(HISTORY_STORAGE_KEY, normalized.recentRecommendations),
        this.backend.set(
          SHUFFLE_MEMORY_STORAGE_KEY,
          normalized.recentStartsByPlaylist ?? {}
        ),
      ]);
      return normalized;
    });
  }

  async patch(
    partial: Partial<SmartShufflePrefs>,
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const current = await this.loadRaw(now);
      const nextPrefs = normalizePrefs({
        enabled: partial.enabled ?? current.enabled,
        interval: partial.interval ?? current.interval,
        language: partial.language ?? current.language,
        fadeEnabled: partial.fadeEnabled ?? current.fadeEnabled,
        fadeDurationSec: partial.fadeDurationSec ?? current.fadeDurationSec,
      });
      await this.backend.set(PREFS_STORAGE_KEY, nextPrefs);
      return {
        ...nextPrefs,
        recentRecommendations: current.recentRecommendations,
        recentStartsByPlaylist: current.recentStartsByPlaylist,
      };
    });
  }

  async recordRecommendations(
    videoIds: string[],
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const current = await this.loadRaw(now);
      const recentRecommendations = appendRecentHistory(
        current.recentRecommendations,
        videoIds,
        now
      );
      await this.backend.set(HISTORY_STORAGE_KEY, recentRecommendations);
      return {
        ...current,
        recentRecommendations,
      };
    });
  }

  async recordPlaylistStarts(
    playlistKey: string,
    videoIds: string[],
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const current = await this.loadRaw(now);
      const recentStartsByPlaylist = appendPlaylistRecentStarts(
        current.recentStartsByPlaylist,
        playlistKey,
        videoIds
      );
      await this.backend.set(
        SHUFFLE_MEMORY_STORAGE_KEY,
        recentStartsByPlaylist
      );
      return {
        ...current,
        recentStartsByPlaylist,
      };
    });
  }

  async clearHistory(now: number = Date.now()): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const current = await this.loadRaw(now);
      await Promise.all([
        this.backend.set(HISTORY_STORAGE_KEY, []),
        this.backend.set(SHUFFLE_MEMORY_STORAGE_KEY, {}),
      ]);
      return {
        ...current,
        recentRecommendations: [],
        recentStartsByPlaylist: {},
      };
    });
  }
}

import {
  DEFAULT_SETTINGS,
  MAX_FADE_DURATION_SEC,
  MAX_INTERVAL,
  MAX_RECENT_HISTORY,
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
    return { ...DEFAULT_SETTINGS, recentRecommendations: [] };
  }
  const obj = raw as Partial<SmartShuffleSettings>;
  return {
    ...normalizePrefs(obj),
    recentRecommendations: pruneRecentHistory(obj.recentRecommendations, now),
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
 * Persists user preferences and recommendation history under separate keys
 * with an in-process write queue so concurrent updates never clobber each other.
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
    const [rawPrefs, rawHistory] = await Promise.all([
      this.backend.get(PREFS_STORAGE_KEY),
      this.backend.get(HISTORY_STORAGE_KEY),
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
        enabled: current.enabled,
        interval: current.interval,
        language: current.language,
        fadeEnabled: current.fadeEnabled,
        fadeDurationSec: current.fadeDurationSec,
        recentRecommendations,
      };
    });
  }

  async clearHistory(now: number = Date.now()): Promise<SmartShuffleSettings> {
    return this.enqueue(async () => {
      const current = await this.loadRaw(now);
      await this.backend.set(HISTORY_STORAGE_KEY, []);
      return {
        enabled: current.enabled,
        interval: current.interval,
        language: current.language,
        fadeEnabled: current.fadeEnabled,
        fadeDurationSec: current.fadeDurationSec,
        recentRecommendations: [],
      };
    });
  }
}

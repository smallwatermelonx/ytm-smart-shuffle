import {
  DEFAULT_SETTINGS,
  MAX_INTERVAL,
  MAX_RECENT_HISTORY,
  MIN_INTERVAL,
  RECENT_HISTORY_TTL_MS,
  type LanguageSetting,
  type RecentRecommendation,
  type SmartShuffleSettings,
} from './types';

export const STORAGE_KEY = 'ytm_smart_shuffle_settings_v1';

export function clampInterval(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SETTINGS.interval;
  return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(num)));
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

export function normalizeSettings(
  raw: unknown,
  now: number = Date.now()
): SmartShuffleSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS, recentRecommendations: [] };
  }
  const obj = raw as Partial<SmartShuffleSettings>;
  return {
    enabled: Boolean(obj.enabled),
    interval: clampInterval(obj.interval),
    language: normalizeLanguage(obj.language),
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

export class SettingsStore {
  constructor(private readonly backend: StorageBackend) {}

  async load(now: number = Date.now()): Promise<SmartShuffleSettings> {
    const raw = await this.backend.get(STORAGE_KEY);
    return normalizeSettings(raw, now);
  }

  async save(settings: SmartShuffleSettings, now: number = Date.now()): Promise<SmartShuffleSettings> {
    const normalized = normalizeSettings(settings, now);
    await this.backend.set(STORAGE_KEY, normalized);
    return normalized;
  }

  async patch(
    partial: Partial<SmartShuffleSettings>,
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    const current = await this.load(now);
    const merged: SmartShuffleSettings = {
      ...current,
      ...partial,
    };
    return this.save(merged, now);
  }

  async recordRecommendations(
    videoIds: string[],
    now: number = Date.now()
  ): Promise<SmartShuffleSettings> {
    const current = await this.load(now);
    const recentRecommendations = appendRecentHistory(
      current.recentRecommendations,
      videoIds,
      now
    );
    return this.save({ ...current, recentRecommendations }, now);
  }

  async clearHistory(now: number = Date.now()): Promise<SmartShuffleSettings> {
    const current = await this.load(now);
    return this.save({ ...current, recentRecommendations: [] }, now);
  }
}

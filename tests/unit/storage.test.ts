import { describe, expect, it } from 'vitest';
import { getMessages, resolveLanguage } from '../../src/core/i18n';
import {
  SettingsStore,
  clampInterval,
  normalizeSettings,
  pruneRecentHistory,
  type StorageBackend,
} from '../../src/core/storage';
import { RECENT_HISTORY_TTL_MS } from '../../src/core/types';

function createMemoryBackend(): StorageBackend {
  const map = new Map<string, unknown>();
  return {
    async get(key) {
      return map.get(key);
    },
    async set(key, value) {
      map.set(key, value);
    },
  };
}

describe('Storage & i18n', () => {
  it('clamps interval values and normalizes invalid settings safely', () => {
    expect(clampInterval(0)).toBe(1);
    expect(clampInterval(99)).toBe(10);
    expect(clampInterval('4')).toBe(4);
    expect(clampInterval(NaN)).toBe(3);

    const normalized = normalizeSettings({
      enabled: 1,
      interval: -5,
      language: 'fr',
      recentRecommendations: 'bad',
    });
    expect(normalized).toEqual({
      enabled: true,
      interval: 1,
      language: 'auto',
      fadeEnabled: true,
      fadeDurationSec: 3,
      recentRecommendations: [],
    });
  });

  it('prunes expired history, deduplicates by latest timestamp, and enforces cap', () => {
    const now = 1_000_000_000;
    const pruned = pruneRecentHistory(
      [
        { videoId: 'EXPIRED', recommendedAt: now - RECENT_HISTORY_TTL_MS - 1 },
        { videoId: 'DUP', recommendedAt: now - 5000 },
        { videoId: 'DUP', recommendedAt: now - 1000 },
        { videoId: 'FRESH', recommendedAt: now - 2000 },
      ],
      now,
      2
    );

    expect(pruned).toEqual([
      { videoId: 'DUP', recommendedAt: now - 1000 },
      { videoId: 'FRESH', recommendedAt: now - 2000 },
    ]);
  });

  it('persists, patches, records recommendations, and clears history via SettingsStore', async () => {
    const store = new SettingsStore(createMemoryBackend());
    const now = 5_000_000;

    const initial = await store.load(now);
    expect(initial.enabled).toBe(false);
    expect(initial.interval).toBe(3);

    await store.patch({ enabled: true, interval: 5, language: 'zh-CN' }, now);
    await store.recordRecommendations(['R1', 'R2'], now + 100);
    const loaded = await store.load(now + 200);
    expect(loaded.enabled).toBe(true);
    expect(loaded.interval).toBe(5);
    expect(loaded.language).toBe('zh-CN');
    expect(loaded.recentRecommendations.map((r) => r.videoId)).toEqual([
      'R1',
      'R2',
    ]);

    await store.clearHistory(now + 300);
    const cleared = await store.load(now + 400);
    expect(cleared.recentRecommendations).toEqual([]);
  });

  it('resolves EN and zh-CN messages correctly', () => {
    expect(resolveLanguage('auto', 'zh-CN')).toBe('zh-CN');
    expect(resolveLanguage('auto', 'en-US')).toBe('en');
    expect(getMessages('en').intervalDesc(3)).toContain('every 3 playlist songs');
    expect(getMessages('zh-CN').intervalDesc(3)).toContain('每播放 3 首');
  });
});

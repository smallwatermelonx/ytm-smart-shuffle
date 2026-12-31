import { describe, expect, it } from 'vitest';
import { getMessages, resolveLanguage } from '../../src/core/i18n';
import {
  SettingsStore,
  clampInterval,
  normalizeSettings,
  pruneRecentHistory,
  type StorageBackend,
} from '../../src/core/storage';
import {
  MAX_RECENT_STARTS_PER_PLAYLIST,
  MAX_TRACKED_PLAYLISTS,
  RECENT_HISTORY_TTL_MS,
} from '../../src/core/types';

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
      recentStartsByPlaylist: {},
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

  it('persists, patches, records recommendations & playlist start memory, and clears history via SettingsStore', async () => {
    const store = new SettingsStore(createMemoryBackend());
    const now = 5_000_000;

    const initial = await store.load(now);
    expect(initial.enabled).toBe(false);
    expect(initial.interval).toBe(3);
    expect(initial.recentStartsByPlaylist).toEqual({});

    await store.patch({ enabled: true, interval: 5, language: 'zh-CN' }, now);
    await store.recordRecommendations(['R1', 'R2'], now + 100);
    await store.recordPlaylistStarts('PL_FAV', ['S1', 'S2']);
    await store.recordPlaylistStarts('PL_FAV', ['S3', 'S1']);

    const loaded = await store.load(now + 200);
    expect(loaded.enabled).toBe(true);
    expect(loaded.interval).toBe(5);
    expect(loaded.language).toBe('zh-CN');
    expect(loaded.recentRecommendations.map((r) => r.videoId)).toEqual([
      'R1',
      'R2',
    ]);
    expect(loaded.recentStartsByPlaylist?.['PL_FAV']).toEqual([
      'S3',
      'S1',
      'S2',
    ]);

    // Enforce per-playlist and playlist-count MRU caps
    const manyTracks = Array.from(
      { length: MAX_RECENT_STARTS_PER_PLAYLIST + 8 },
      (_, i) => `T_${i}`
    );
    await store.recordPlaylistStarts('PL_FAV', manyTracks);
    for (let p = 0; p < MAX_TRACKED_PLAYLISTS + 5; p++) {
      await store.recordPlaylistStarts(`PL_${p}`, [`V_${p}`]);
    }
    const capped = await store.load(now + 250);
    expect(
      Object.keys(capped.recentStartsByPlaylist ?? {}).length
    ).toBeLessThanOrEqual(MAX_TRACKED_PLAYLISTS);
    expect(capped.recentStartsByPlaylist?.['PL_0']).toBeUndefined();
    expect(
      capped.recentStartsByPlaylist?.[`PL_${MAX_TRACKED_PLAYLISTS + 4}`]
    ).toEqual([`V_${MAX_TRACKED_PLAYLISTS + 4}`]);

    await store.clearHistory(now + 300);
    const cleared = await store.load(now + 400);
    expect(cleared.recentRecommendations).toEqual([]);
    expect(cleared.recentStartsByPlaylist).toEqual({});
  });

  it('resolves EN and zh-CN messages correctly', () => {
    expect(resolveLanguage('auto', 'zh-CN')).toBe('zh-CN');
    expect(resolveLanguage('auto', 'en-US')).toBe('en');
    expect(getMessages('en').intervalDesc(3)).toContain('every 3 playlist songs');
    expect(getMessages('zh-CN').intervalDesc(3)).toContain('每播放 3 首');
  });
});

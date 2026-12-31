export type PlaybackMode = 'sequential' | 'shuffle' | 'smart-shuffle';

export type LanguageSetting = 'auto' | 'en' | 'zh-CN';
export type ResolvedLanguage = 'en' | 'zh-CN';

export interface RecentRecommendation {
  videoId: string;
  recommendedAt: number;
}

export interface SmartShuffleSettings {
  enabled: boolean;
  interval: number;
  language: LanguageSetting;
  fadeEnabled: boolean;
  fadeDurationSec: number;
  recentRecommendations: RecentRecommendation[];
  /** Per-playlist ring buffer of recently started/played track IDs so re-opening a playlist never repeats the same opening tracks. */
  recentStartsByPlaylist?: Record<string, string[]>;
}

export const DEFAULT_SETTINGS: SmartShuffleSettings = {
  enabled: false,
  interval: 3,
  language: 'auto',
  fadeEnabled: true,
  fadeDurationSec: 3,
  recentRecommendations: [],
  recentStartsByPlaylist: {},
};

export const MIN_INTERVAL = 1;
export const MAX_INTERVAL = 10;
export const MIN_FADE_DURATION_SEC = 1;
export const MAX_FADE_DURATION_SEC = 8;
export const MAX_RECENT_HISTORY = 200;
export const RECENT_HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_TRACKED_PLAYLISTS = 30;
export const MAX_RECENT_STARTS_PER_PLAYLIST = 24;

export interface QueueTrack {
  index: number;
  /** Exact index inside `rawQueue.items` for safe Redux `ADD_ITEMS` / `REMOVE_ITEM` dispatch. */
  rawIndex?: number;
  videoId: string;
  title: string;
  artist: string;
  selected: boolean;
  playlistId?: string;
  isExtensionInserted: boolean;
}

export interface QueueSnapshot {
  playlistId: string | null;
  currentIndex: number;
  shuffleEnabled: boolean;
  isGenerating: boolean;
  items: QueueTrack[];
}

export interface RecommendationCandidate {
  videoId: string;
  title: string;
  artist: string;
  source: 'playlist-radio' | 'seed-radio';
}

export interface RadioFetchResult {
  candidates: RecommendationCandidate[];
  continuationToken: string | null;
}

export interface RecommendationTransport {
  fetchPlaylistRadio(
    playlistId: string,
    continuationToken?: string | null
  ): Promise<RadioFetchResult>;
  fetchSeedRadio(
    videoId: string,
    continuationToken?: string | null
  ): Promise<RadioFetchResult>;
}

export interface InsertionPlanItem {
  insertAtIndex: number;
  candidate: RecommendationCandidate;
}

export type EngineHealth =
  | 'idle'
  | 'active'
  | 'degraded-no-candidates'
  | 'degraded-error';

export interface RuntimeStatus {
  mode: PlaybackMode;
  enabled: boolean;
  interval: number;
  playlistId: string | null;
  insertedInQueueCount: number;
  candidatePoolSize: number;
  health: EngineHealth;
  lastError: string | null;
}

export const BRIDGE_CHANNEL = 'ytm-smart-shuffle-bridge';

export type PageToContentMessage =
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'page';
      type: 'REQUEST_SETTINGS';
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'page';
      type: 'UPDATE_SETTINGS';
      patch: Partial<
        Pick<
          SmartShuffleSettings,
          'enabled' | 'interval' | 'language' | 'fadeEnabled' | 'fadeDurationSec'
        >
      >;
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'page';
      type: 'RECORD_RECOMMENDATIONS';
      videoIds: string[];
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'page';
      type: 'RECORD_PLAYLIST_START';
      playlistKey: string;
      videoIds: string[];
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'page';
      type: 'STATUS_UPDATE';
      status: RuntimeStatus;
    };

export type ContentToPageMessage =
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'content';
      type: 'SETTINGS_SYNC';
      settings: SmartShuffleSettings;
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'content';
      type: 'REQUEST_STATUS';
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'content';
      type: 'CLEAR_HISTORY';
    }
  | {
      channel: typeof BRIDGE_CHANNEL;
      source: 'content';
      type: 'RESHUFFLE_NOW';
    };

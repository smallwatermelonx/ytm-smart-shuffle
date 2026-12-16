import { fisherYatesShuffle } from './random';
import type { QueueSnapshot, QueueTrack } from './types';

export const INSERTED_MARKER_KEY = '__ytmSmartShuffleInserted';
export const SHUFFLED_MARKER_KEY = '__ytmSmartShuffleShuffled';

export interface RawRunsText {
  runs?: Array<{ text?: string }>;
}

export interface RawPlaylistPanelVideoRenderer {
  videoId?: string;
  title?: RawRunsText;
  longBylineText?: RawRunsText;
  shortBylineText?: RawRunsText;
  selected?: boolean;
  navigationEndpoint?: {
    watchEndpoint?: {
      playlistId?: string;
      videoId?: string;
    };
  };
  [INSERTED_MARKER_KEY]?: boolean;
  [SHUFFLED_MARKER_KEY]?: boolean;
}

export interface RawQueueItem {
  playlistPanelVideoRenderer?: RawPlaylistPanelVideoRenderer;
  playlistPanelVideoWrapperRenderer?: {
    primaryRenderer?: {
      playlistPanelVideoRenderer?: RawPlaylistPanelVideoRenderer;
    };
  };
}

export interface RawYtmQueueState {
  items?: RawQueueItem[];
  selectedItemIndex?: number;
  shuffleEnabled?: boolean;
  isGenerating?: boolean;
  playlistId?: string;
  header?: {
    playlistId?: string;
  };
  nextQueueItemId?: number;
}

export function unwrapQueueRenderer(
  item: RawQueueItem | null | undefined
): RawPlaylistPanelVideoRenderer | null {
  if (!item || typeof item !== 'object') return null;
  if (item.playlistPanelVideoRenderer) {
    return item.playlistPanelVideoRenderer;
  }
  return (
    item.playlistPanelVideoWrapperRenderer?.primaryRenderer
      ?.playlistPanelVideoRenderer ?? null
  );
}

export function readRunsText(field: RawRunsText | undefined): string {
  if (!field?.runs || !Array.isArray(field.runs)) return '';
  return field.runs.map((r) => r.text ?? '').join('').trim();
}

/**
 * Parses YouTube Music's Redux queue state into a normalized snapshot.
 * Extension ownership is determined strictly by the per-instance renderer
 * marker (`INSERTED_MARKER_KEY`) — never by `videoId` — so manually added
 * duplicate tracks are never misidentified or removed on disable.
 */
export function parseQueueSnapshot(
  rawQueue: RawYtmQueueState | null | undefined
): QueueSnapshot {
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const items: QueueTrack[] = [];
  let selectedFromItems = -1;
  let detectedPlaylistId: string | null =
    rawQueue?.playlistId ?? rawQueue?.header?.playlistId ?? null;

  for (let i = 0; i < rawItems.length; i++) {
    const renderer = unwrapQueueRenderer(rawItems[i]);
    if (!renderer?.videoId) continue;

    const itemPlaylistId =
      renderer.navigationEndpoint?.watchEndpoint?.playlistId;
    if (
      !detectedPlaylistId &&
      itemPlaylistId &&
      !itemPlaylistId.startsWith('RDAM')
    ) {
      detectedPlaylistId = itemPlaylistId;
    }

    const selected = Boolean(renderer.selected);
    if (selected && selectedFromItems === -1) {
      selectedFromItems = items.length;
    }

    const isExtensionInserted = Boolean(renderer[INSERTED_MARKER_KEY]);

    items.push({
      index: i,
      videoId: renderer.videoId,
      title: readRunsText(renderer.title),
      artist:
        readRunsText(renderer.shortBylineText) ||
        readRunsText(renderer.longBylineText),
      selected,
      playlistId: itemPlaylistId,
      isExtensionInserted,
    });
  }

  // Prefer the item explicitly marked `selected: true` because YTM's top-level
  // `selectedItemIndex` can remain stale from the previous playlist on sidebar
  // Play switches. Fall back to `selectedItemIndex` only if no item is marked.
  let currentIndex = -1;
  if (selectedFromItems >= 0) {
    currentIndex = selectedFromItems;
  } else if (
    typeof rawQueue?.selectedItemIndex === 'number' &&
    rawQueue.selectedItemIndex >= 0 &&
    rawQueue.selectedItemIndex < items.length
  ) {
    currentIndex = rawQueue.selectedItemIndex;
  }

  return {
    playlistId: detectedPlaylistId,
    currentIndex,
    shuffleEnabled: Boolean(rawQueue?.shuffleEnabled),
    isGenerating: Boolean(rawQueue?.isGenerating),
    items,
  };
}

/**
 * Extracts non-extension-inserted (original playlist) video IDs from a queue snapshot.
 */
export function extractOriginalVideoIds(snapshot: QueueSnapshot): Set<string> {
  const ids = new Set<string>();
  for (const item of snapshot.items) {
    if (!item.isExtensionInserted && item.videoId) {
      ids.add(item.videoId);
    }
  }
  return ids;
}

/**
 * Computes a lightweight signature of the original (non-inserted) track order
 * to detect when native shuffle or a playlist switch regenerated the queue.
 */
export function computeOriginalQueueSignature(snapshot: QueueSnapshot): string {
  const originalIds = snapshot.items
    .filter((t) => !t.isExtensionInserted)
    .slice(0, 12)
    .map((t) => t.videoId);
  return `${snapshot.playlistId ?? 'none'}::${originalIds.join(',')}`;
}

/**
 * Selects up to `maxSeeds` representative track IDs from the original playlist
 * for Seed-Track Radio fallback using Fisher-Yates random sampling so repeated
 * sessions explore different corners of the playlist.
 */
export function selectRepresentativeSeeds(
  snapshot: QueueSnapshot,
  maxSeeds: number = 3,
  rng?: () => number
): string[] {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const track of snapshot.items) {
    if (!track.isExtensionInserted && track.videoId && !seen.has(track.videoId)) {
      seen.add(track.videoId);
      uniqueIds.push(track.videoId);
    }
  }
  if (uniqueIds.length <= maxSeeds) {
    return uniqueIds;
  }
  return fisherYatesShuffle(uniqueIds, rng).slice(0, maxSeeds);
}

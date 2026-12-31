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
  queueItemId?: string | number;
  navigationEndpoint?: {
    watchEndpoint?: {
      playlistId?: string;
      videoId?: string;
    };
  };
  [INSERTED_MARKER_KEY]?: boolean;
  [SHUFFLED_MARKER_KEY]?: boolean;
}

export interface RawCounterpartRenderer {
  counterpartRenderer?: {
    playlistPanelVideoRenderer?: RawPlaylistPanelVideoRenderer;
  };
}

export interface RawQueueItem {
  queueItemId?: string | number;
  playlistPanelVideoRenderer?: RawPlaylistPanelVideoRenderer;
  playlistPanelVideoWrapperRenderer?: {
    queueItemId?: string | number;
    primaryRenderer?: {
      playlistPanelVideoRenderer?: RawPlaylistPanelVideoRenderer;
    };
    counterpart?: RawCounterpartRenderer[];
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

/**
 * Invokes `visitor` on all nested `playlistPanelVideoRenderer` instances inside
 * a queue item (both `primaryRenderer` and all Audio/Video `counterpart` entries).
 */
export function forEachQueueRenderer(
  item: RawQueueItem | null | undefined,
  visitor: (renderer: RawPlaylistPanelVideoRenderer) => void
): void {
  if (!item || typeof item !== 'object') return;
  if (item.playlistPanelVideoRenderer) {
    visitor(item.playlistPanelVideoRenderer);
  }
  const wrapper = item.playlistPanelVideoWrapperRenderer;
  if (wrapper?.primaryRenderer?.playlistPanelVideoRenderer) {
    visitor(wrapper.primaryRenderer.playlistPanelVideoRenderer);
  }
  if (Array.isArray(wrapper?.counterpart)) {
    for (const entry of wrapper.counterpart) {
      const cp = entry?.counterpartRenderer?.playlistPanelVideoRenderer;
      if (cp) visitor(cp);
    }
  }
}

export function isRawQueueItemSelected(
  item: RawQueueItem | null | undefined
): boolean {
  let selected = false;
  forEachQueueRenderer(item, (r) => {
    if (r.selected) selected = true;
  });
  return selected;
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
    const rawItem = rawItems[i];
    const renderer = unwrapQueueRenderer(rawItem);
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

    const selected = isRawQueueItemSelected(rawItem);
    const snapshotIndex = items.length;
    if (selected && selectedFromItems === -1) {
      selectedFromItems = snapshotIndex;
    }

    const isExtensionInserted = Boolean(renderer[INSERTED_MARKER_KEY]);

    items.push({
      index: snapshotIndex,
      rawIndex: i,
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
  // Play switches. Fall back to `selectedItemIndex` mapped by rawIndex/bounds.
  let currentIndex = -1;
  if (selectedFromItems >= 0) {
    currentIndex = selectedFromItems;
  } else if (
    typeof rawQueue?.selectedItemIndex === 'number' &&
    rawQueue.selectedItemIndex >= 0
  ) {
    const byRaw = items.findIndex(
      (it) => it.rawIndex === rawQueue.selectedItemIndex
    );
    if (byRaw >= 0) {
      currentIndex = byRaw;
    } else if (rawQueue.selectedItemIndex < items.length) {
      currentIndex = rawQueue.selectedItemIndex;
    }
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
    .slice(0, 16)
    .map((t) => t.videoId);
  return `${snapshot.playlistId ?? 'none'}::${originalIds.join(',')}`;
}

/**
 * Exact upcoming queue fingerprint used to detect any async `/youtubei/v1/next`
 * queue overwrite while recommendation requests are in flight.
 */
export function computeLiveQueueFingerprint(snapshot: QueueSnapshot): string {
  const start = Math.max(0, snapshot.currentIndex);
  const windowItems = snapshot.items
    .slice(start, start + 24)
    .map((t) => `${t.videoId}:${t.isExtensionInserted ? 'R' : 'O'}`);
  return `${snapshot.playlistId ?? 'none'}@${snapshot.currentIndex}/${snapshot.items.length}::${windowItems.join(',')}`;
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

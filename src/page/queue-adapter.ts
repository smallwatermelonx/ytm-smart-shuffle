import {
  INSERTED_MARKER_KEY,
  SHUFFLED_MARKER_KEY,
  parseQueueSnapshot,
  unwrapQueueRenderer,
  type RawQueueItem,
  type RawYtmQueueState,
} from '../core/playlist-adapter';
import { fisherYatesShuffle } from '../core/random';
import type { QueueSnapshot } from '../core/types';
import { fetchQueueItemPayload } from './innertube';

export interface YtmReduxStore {
  getState(): { queue?: RawYtmQueueState };
  dispatch(action: { type: string; payload?: unknown }): void;
  subscribe(listener: () => void): () => void;
}

function cloneQueueItemForReinsert(item: RawQueueItem): RawQueueItem {
  let cloned: RawQueueItem;
  try {
    cloned = JSON.parse(JSON.stringify(item)) as RawQueueItem;
  } catch {
    cloned = item;
  }
  const renderer = unwrapQueueRenderer(cloned) as
    | (Record<string, unknown> & { selected?: boolean })
    | null;
  if (renderer) {
    renderer.selected = false;
    renderer[SHUFFLED_MARKER_KEY] = true;
    delete renderer['queueItemId'];
  }
  return cloned;
}

/**
 * Returns true if the live queue has at least 2 upcoming original tracks
 * (`index > currentIndex`) that have NOT yet been stamped by our Fisher-Yates
 * shuffle pass. This catches F5 reloads, sidebar Play clicks, playlist switches,
 * async YTM queue overwrites, and newly loaded continuation pages reliably.
 */
export function hasUnshuffledUpcomingInQueue(
  rawQueue: RawYtmQueueState | null | undefined
): boolean {
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const snapshot = parseQueueSnapshot(rawQueue);
  const currentIndex = snapshot.currentIndex;
  if (currentIndex < 0 || rawItems.length <= currentIndex + 2) {
    return false;
  }

  let unshuffledCount = 0;
  for (let i = currentIndex + 1; i < rawItems.length; i++) {
    const renderer = unwrapQueueRenderer(rawItems[i]);
    if (!renderer?.videoId || renderer[INSERTED_MARKER_KEY]) continue;
    if (!renderer[SHUFFLED_MARKER_KEY]) {
      unshuffledCount++;
      if (unshuffledCount >= 2) return true;
    }
  }
  return false;
}

/**
 * Applies a true client-side Fisher-Yates shuffle to all upcoming original
 * tracks (`index > currentIndex`) in-place without touching or interrupting
 * the currently playing track. Deep-clones items and strips stale `queueItemId`
 * so Polymer's dom-repeat and YTM's Redux store cleanly re-render the new order.
 */
export function shuffleStoreUpcomingTracks(
  store: YtmReduxStore,
  rng?: () => number,
  avoidFirstVideoIds?: ReadonlySet<string>
): boolean {
  const rawQueue = store.getState()?.queue;
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const snapshot = parseQueueSnapshot(rawQueue);
  const currentIndex = snapshot.currentIndex;

  if (currentIndex < 0 || rawItems.length <= currentIndex + 2) {
    return false;
  }

  const upcomingOriginals: RawQueueItem[] = [];
  for (let i = currentIndex + 1; i < rawItems.length; i++) {
    const rawItem = rawItems[i];
    if (!rawItem) continue;
    const renderer = unwrapQueueRenderer(rawItem);
    if (!renderer?.videoId || renderer[INSERTED_MARKER_KEY]) continue;
    upcomingOriginals.push(rawItem);
  }

  if (upcomingOriginals.length < 2) {
    return false;
  }

  let shuffled = fisherYatesShuffle(upcomingOriginals, rng);
  const sameOrder = shuffled.every((item, idx) => item === upcomingOriginals[idx]);
  if (sameOrder && shuffled.length >= 2) {
    shuffled = [...shuffled.slice(1), shuffled[0]!];
  }

  // Ensure the first upcoming track avoids recently used start tracks for this playlist
  if (avoidFirstVideoIds && avoidFirstVideoIds.size > 0 && shuffled.length > 1) {
    const firstVid = unwrapQueueRenderer(shuffled[0])?.videoId;
    if (firstVid && avoidFirstVideoIds.has(firstVid)) {
      const altIdx = shuffled.findIndex((item) => {
        const vid = unwrapQueueRenderer(item)?.videoId;
        return Boolean(vid) && !avoidFirstVideoIds.has(vid!);
      });
      if (altIdx > 0) {
        const tmp = shuffled[0]!;
        shuffled[0] = shuffled[altIdx]!;
        shuffled[altIdx] = tmp;
      }
    }
  }

  const clonedItems = shuffled.map(cloneQueueItemForReinsert);
  const expectedLength = currentIndex + 1 + clonedItems.length;

  for (let i = rawItems.length - 1; i > currentIndex; i--) {
    store.dispatch({
      type: 'REMOVE_ITEM',
      payload: i,
    });
  }

  const freshQueue = store.getState()?.queue;
  store.dispatch({
    type: 'ADD_ITEMS',
    payload: {
      nextQueueItemId: freshQueue?.nextQueueItemId,
      index: currentIndex + 1,
      items: clonedItems,
      shuffleEnabled: false,
      shouldAssignIds: true,
    },
  });

  // Fallback: if YTM's reducer did not accept multi-item ADD_ITEMS, insert one by one
  const afterLength = store.getState()?.queue?.items?.length ?? 0;
  if (afterLength < expectedLength) {
    for (let i = afterLength - 1; i > currentIndex; i--) {
      store.dispatch({
        type: 'REMOVE_ITEM',
        payload: i,
      });
    }
    for (let idx = 0; idx < clonedItems.length; idx++) {
      const q = store.getState()?.queue;
      store.dispatch({
        type: 'ADD_ITEMS',
        payload: {
          nextQueueItemId: q?.nextQueueItemId,
          index: currentIndex + 1 + idx,
          items: [clonedItems[idx]!],
          shuffleEnabled: false,
          shouldAssignIds: true,
        },
      });
    }
  }

  return true;
}

interface YtmQueueController {
  store?: YtmReduxStore;
  shuffle?: () => void;
}

interface YtmHostElement extends HTMLElement {
  queue?: YtmQueueController;
}

export class YtmQueueAdapter {
  private unsubscribeFn: (() => void) | null = null;
  private isBatchMutating = false;
  private transitionMuteActive = false;
  private transitionWasMuted = false;
  private transitionMuteTimer: number | null = null;

  private getQueueController(): YtmQueueController | null {
    const app = document.querySelector('ytmusic-app') as YtmHostElement | null;
    if (app?.queue?.store) return app.queue;
    const queueEl = document.querySelector(
      'ytmusic-player-queue'
    ) as YtmHostElement | null;
    if (queueEl?.queue?.store) return queueEl.queue;
    const barEl = (document.querySelector('ytmusic-player-bar') ??
      document.querySelector('ytmusic-miniplayer')) as YtmHostElement | null;
    if (barEl?.queue?.store) return barEl.queue;
    return null;
  }

  private getStore(): YtmReduxStore | null {
    const store = this.getQueueController()?.store;
    if (
      store &&
      typeof store.getState === 'function' &&
      typeof store.dispatch === 'function'
    ) {
      return store;
    }
    return null;
  }

  isReady(): boolean {
    return this.getStore() !== null;
  }

  getSnapshot(): QueueSnapshot {
    const store = this.getStore();
    if (!store) {
      return {
        playlistId: null,
        currentIndex: -1,
        shuffleEnabled: false,
        isGenerating: false,
        items: [],
      };
    }
    const rawQueue = store.getState()?.queue;
    return parseQueueSnapshot(rawQueue);
  }

  subscribe(listener: () => void): boolean {
    const store = this.getStore();
    if (!store || typeof store.subscribe !== 'function') return false;
    this.unsubscribe();
    this.unsubscribeFn = store.subscribe(() => {
      if (this.isBatchMutating) return;
      listener();
    });
    return true;
  }

  unsubscribe(): void {
    if (this.unsubscribeFn) {
      this.unsubscribeFn();
      this.unsubscribeFn = null;
    }
  }

  triggerNativeShuffle(): boolean {
    const ctrl = this.getQueueController();
    if (ctrl && typeof ctrl.shuffle === 'function') {
      ctrl.shuffle();
      return true;
    }
    return false;
  }

  async insertTrack(
    index: number,
    videoId: string,
    shouldAbort?: () => boolean
  ): Promise<boolean> {
    if (shouldAbort?.()) return false;
    const store = this.getStore();
    if (!store) return false;

    const rawItem: RawQueueItem | null = await fetchQueueItemPayload(videoId);
    if (!rawItem || shouldAbort?.()) return false;

    const renderer = unwrapQueueRenderer(rawItem);
    if (!renderer) return false;

    renderer.selected = false;
    renderer[INSERTED_MARKER_KEY] = true;

    const liveStore = this.getStore();
    if (!liveStore || shouldAbort?.()) return false;

    const rawQueue = liveStore.getState()?.queue;
    const safeIndex = Math.max(
      0,
      Math.min(index, rawQueue?.items?.length ?? 0)
    );

    liveStore.dispatch({
      type: 'ADD_ITEMS',
      payload: {
        nextQueueItemId: rawQueue?.nextQueueItemId,
        index: safeIndex,
        items: [rawItem],
        shuffleEnabled: false,
        shouldAssignIds: true,
      },
    });
    return true;
  }

  removeTrack(index: number): boolean {
    const store = this.getStore();
    if (!store) return false;
    const items = store.getState()?.queue?.items ?? [];
    if (index < 0 || index >= items.length) return false;

    store.dispatch({
      type: 'REMOVE_ITEM',
      payload: index,
    });
    return true;
  }

  hasUnshuffledUpcomingTracks(): boolean {
    const store = this.getStore();
    if (!store) return false;
    return hasUnshuffledUpcomingInQueue(store.getState()?.queue);
  }

  getPlaybackCurrentTime(): number {
    const video = document.querySelector('video');
    const t = video?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  }

  /**
   * Temporarily mutes the `<video>` element during a playlist-start shuffle
   * hop so the user never hears a jarring snippet of track #0 before the
   * randomized track begins. Guaranteed to auto-restore after `failsafeMs`.
   */
  beginTransitionMute(failsafeMs: number = 2200): void {
    const video = document.querySelector('video');
    if (!video) return;
    if (!this.transitionMuteActive) {
      this.transitionMuteActive = true;
      this.transitionWasMuted = video.muted;
    }
    video.muted = true;
    if (this.transitionMuteTimer !== null) {
      window.clearTimeout(this.transitionMuteTimer);
    }
    this.transitionMuteTimer = window.setTimeout(() => {
      this.releaseTransitionMute();
    }, failsafeMs);
  }

  releaseTransitionMute(): void {
    if (this.transitionMuteTimer !== null) {
      window.clearTimeout(this.transitionMuteTimer);
      this.transitionMuteTimer = null;
    }
    if (!this.transitionMuteActive) return;
    this.transitionMuteActive = false;
    const video = document.querySelector('video');
    if (video) {
      video.muted = this.transitionWasMuted;
    }
  }

  advanceToNextTrack(): boolean {
    const nextHost = document.querySelector<HTMLElement>(
      'ytmusic-player-bar .next-button, ytmusic-miniplayer .next-button'
    );
    if (!nextHost) return false;
    const innerBtn = nextHost.querySelector<HTMLElement>('button') ?? nextHost;
    innerBtn.click();
    return true;
  }

  shuffleUpcomingOriginalTracks(
    rng?: () => number,
    avoidFirstVideoIds?: ReadonlySet<string>
  ): boolean {
    const store = this.getStore();
    if (!store) return false;

    this.isBatchMutating = true;
    try {
      return shuffleStoreUpcomingTracks(store, rng, avoidFirstVideoIds);
    } finally {
      this.isBatchMutating = false;
    }
  }
}

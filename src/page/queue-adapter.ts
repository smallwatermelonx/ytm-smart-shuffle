import {
  INSERTED_MARKER_KEY,
  parseQueueSnapshot,
  unwrapQueueRenderer,
  type RawQueueItem,
  type RawYtmQueueState,
} from '../core/playlist-adapter';
import { fisherYatesShuffle } from '../core/random';
import type { QueueSnapshot } from '../core/types';
import { fetchQueueItemPayload } from './innertube';

interface YtmReduxStore {
  getState(): { queue?: RawYtmQueueState };
  dispatch(action: { type: string; payload?: unknown }): void;
  subscribe(listener: () => void): () => void;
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

  /**
   * Applies a true client-side Fisher-Yates shuffle to all upcoming original
   * tracks (`index > currentIndex`) in-place without touching or interrupting
   * the currently playing track.
   */
  shuffleUpcomingOriginalTracks(rng?: () => number): boolean {
    const store = this.getStore();
    if (!store) return false;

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

    for (const item of shuffled) {
      const renderer = unwrapQueueRenderer(item);
      if (renderer) {
        renderer.selected = false;
      }
    }

    this.isBatchMutating = true;
    try {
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
          items: shuffled,
          shuffleEnabled: false,
          shouldAssignIds: true,
        },
      });
    } finally {
      this.isBatchMutating = false;
    }

    return true;
  }
}

import {
  INSERTED_MARKER_KEY,
  SHUFFLED_MARKER_KEY,
  forEachQueueRenderer,
  parseQueueSnapshot,
  readRunsText,
  unwrapQueueRenderer,
  type RawQueueItem,
  type RawYtmQueueState,
} from '../core/playlist-adapter';
import { cryptoRandom } from '../core/random';
import { orderSpotifyTrueShuffle } from '../core/true-shuffle';
import type { QueueSnapshot } from '../core/types';
import { fetchQueueItemPayload } from './innertube';

export interface YtmReduxStore {
  getState(): { queue?: RawYtmQueueState };
  dispatch(action: { type: string; payload?: unknown }): void;
  subscribe(listener: () => void): () => void;
}

export function cloneQueueItemForReinsert(item: RawQueueItem): RawQueueItem {
  let cloned: RawQueueItem;
  try {
    cloned = JSON.parse(JSON.stringify(item)) as RawQueueItem;
  } catch {
    cloned = item;
  }
  delete cloned.queueItemId;
  if (cloned.playlistPanelVideoWrapperRenderer) {
    delete cloned.playlistPanelVideoWrapperRenderer.queueItemId;
  }
  forEachQueueRenderer(cloned, (renderer) => {
    renderer.selected = false;
    renderer[SHUFFLED_MARKER_KEY] = true;
    delete renderer.queueItemId;
  });
  return cloned;
}

function getRawItemArtist(item: RawQueueItem): string {
  const r = unwrapQueueRenderer(item);
  if (!r) return '';
  return readRunsText(r.shortBylineText) || readRunsText(r.longBylineText);
}

/**
 * Returns true if the live queue has at least 2 upcoming original tracks
 * (`index > currentIndex`) that have NOT yet been stamped by our shuffle pass.
 * Catches F5 reloads, playlist Play/Shuffle clicks, playlist switches,
 * delayed `/youtubei/v1/next` overwrites, and newly loaded continuation pages.
 */
export function hasUnshuffledUpcomingInQueue(
  rawQueue: RawYtmQueueState | null | undefined
): boolean {
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const snapshot = parseQueueSnapshot(rawQueue);
  if (snapshot.currentIndex < 0) return false;
  const rawCurrentIndex =
    snapshot.items[snapshot.currentIndex]?.rawIndex ?? snapshot.currentIndex;
  if (rawItems.length <= rawCurrentIndex + 2) {
    return false;
  }

  let unshuffledCount = 0;
  for (let i = rawCurrentIndex + 1; i < rawItems.length; i++) {
    const renderer = unwrapQueueRenderer(rawItems[i]);
    if (!renderer?.videoId || renderer[INSERTED_MARKER_KEY]) continue;
    if (!renderer[SHUFFLED_MARKER_KEY]) {
      unshuffledCount++;
      if (unshuffledCount >= 2) return true;
    }
  }
  return false;
}

function replaceQueueTailAtomically(
  store: YtmReduxStore,
  insertStartIndex: number,
  oldTailCount: number,
  clonedItems: RawQueueItem[]
): void {
  const baseCountBeforeInsert = insertStartIndex + oldTailCount;
  const freshQueue = store.getState()?.queue;

  // Insert newly shuffled items FIRST before trimming old tail items so queue
  // length never drops to 1 (avoiding disabling `.next-button` or triggering
  // YouTube Music's near-end continuation / automix loader).
  store.dispatch({
    type: 'ADD_ITEMS',
    payload: {
      nextQueueItemId: freshQueue?.nextQueueItemId,
      index: insertStartIndex,
      items: clonedItems,
      shuffleEnabled: false,
      shouldAssignIds: true,
    },
  });

  let afterAddLength = store.getState()?.queue?.items?.length ?? 0;
  const expectedAfterBulkAdd = baseCountBeforeInsert + clonedItems.length;

  if (afterAddLength < expectedAfterBulkAdd) {
    // Clean up any partial bulk insertion before falling back to 1-by-1 ADD_ITEMS
    for (let i = afterAddLength - baseCountBeforeInsert; i > 0; i--) {
      store.dispatch({ type: 'REMOVE_ITEM', payload: insertStartIndex });
    }
    for (let idx = 0; idx < clonedItems.length; idx++) {
      const q = store.getState()?.queue;
      store.dispatch({
        type: 'ADD_ITEMS',
        payload: {
          nextQueueItemId: q?.nextQueueItemId,
          index: insertStartIndex + idx,
          items: [clonedItems[idx]!],
          shuffleEnabled: false,
          shouldAssignIds: true,
        },
      });
    }
    afterAddLength = store.getState()?.queue?.items?.length ?? 0;
  }

  // Now safely trim the old unshuffled tail items located after the newly inserted block
  const newEndIndex = insertStartIndex + clonedItems.length;
  for (let i = afterAddLength - 1; i >= newEndIndex; i--) {
    store.dispatch({
      type: 'REMOVE_ITEM',
      payload: i,
    });
  }
}

/**
 * Applies a Spotify-grade client-side shuffle (Web Crypto Fisher-Yates + artist
 * anti-clustering + leading-slot start-track avoidance + optional remote playlist
 * track blending) to all upcoming original tracks (`index > currentIndex`) without
 * interrupting the currently playing track.
 */
export function shuffleStoreUpcomingTracks(
  store: YtmReduxStore,
  rng?: () => number,
  avoidFirstVideoIds?: ReadonlySet<string>,
  extraRemoteItems?: readonly RawQueueItem[],
  maxUpcomingWindow: number = 0
): boolean {
  const rawQueue = store.getState()?.queue;
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const snapshot = parseQueueSnapshot(rawQueue);
  if (snapshot.currentIndex < 0) return false;

  const currentTrack = snapshot.items[snapshot.currentIndex];
  const rawCurrentIndex = currentTrack?.rawIndex ?? snapshot.currentIndex;
  const currentVideoId = currentTrack?.videoId ?? '';

  if (
    rawItems.length <= rawCurrentIndex + 2 &&
    (!extraRemoteItems || extraRemoteItems.length === 0)
  ) {
    return false;
  }

  const seenVideoIds = new Set<string>();
  if (currentVideoId) seenVideoIds.add(currentVideoId);
  for (let i = 0; i <= rawCurrentIndex && i < rawItems.length; i++) {
    const vid = unwrapQueueRenderer(rawItems[i])?.videoId;
    if (vid) seenVideoIds.add(vid);
  }

  const upcomingOriginals: RawQueueItem[] = [];
  for (let i = rawCurrentIndex + 1; i < rawItems.length; i++) {
    const rawItem = rawItems[i];
    if (!rawItem) continue;
    const renderer = unwrapQueueRenderer(rawItem);
    if (!renderer?.videoId || renderer[INSERTED_MARKER_KEY]) continue;
    upcomingOriginals.push(rawItem);
    seenVideoIds.add(renderer.videoId);
  }

  if (extraRemoteItems && extraRemoteItems.length > 0) {
    for (const remoteItem of extraRemoteItems) {
      const vid = unwrapQueueRenderer(remoteItem)?.videoId;
      if (!vid || seenVideoIds.has(vid)) continue;
      seenVideoIds.add(vid);
      upcomingOriginals.push(remoteItem);
    }
  }

  if (upcomingOriginals.length < 2 && !extraRemoteItems?.length) {
    return false;
  }

  const ordered = orderSpotifyTrueShuffle(upcomingOriginals, {
    rng,
    avoidLeadingIds: avoidFirstVideoIds,
    getId: (it) => unwrapQueueRenderer(it)?.videoId ?? '',
    getArtist: getRawItemArtist,
  });

  const bounded =
    maxUpcomingWindow > 0 && ordered.length > maxUpcomingWindow
      ? ordered.slice(0, maxUpcomingWindow)
      : ordered;

  const clonedItems = bounded.map(cloneQueueItemForReinsert);
  const insertStartIndex = rawCurrentIndex + 1;
  const oldTailCount = Math.max(0, rawItems.length - insertStartIndex);

  replaceQueueTailAtomically(
    store,
    insertStartIndex,
    oldTailCount,
    clonedItems
  );
  return true;
}

/**
 * Relocates a previously skipped track (e.g. Track #0 at `fromRawIndex = 0` after
 * playback has moved to `currentIndex >= 1`) to a random future slot in the queue
 * so the randomized starter track sits cleanly at visual Row #0.
 */
export function relocateStoreTrackToRandomUpcomingSlot(
  store: YtmReduxStore,
  fromRawIndex: number,
  rng: () => number = cryptoRandom
): boolean {
  const rawQueue = store.getState()?.queue;
  const rawItems = Array.isArray(rawQueue?.items) ? rawQueue.items : [];
  const snapshot = parseQueueSnapshot(rawQueue);
  if (snapshot.currentIndex <= 0) return false;

  const rawCurrentIndex =
    snapshot.items[snapshot.currentIndex]?.rawIndex ?? snapshot.currentIndex;
  if (
    fromRawIndex < 0 ||
    fromRawIndex >= rawCurrentIndex ||
    fromRawIndex >= rawItems.length
  ) {
    return false;
  }

  const targetItem = rawItems[fromRawIndex];
  if (!targetItem || !unwrapQueueRenderer(targetItem)?.videoId) return false;

  const cloned = cloneQueueItemForReinsert(targetItem);
  const minInsert = Math.min(rawItems.length, rawCurrentIndex + 2);
  const span = Math.max(1, rawItems.length - minInsert + 1);
  const insertAt = minInsert + Math.floor(rng() * span);

  store.dispatch({
    type: 'ADD_ITEMS',
    payload: {
      nextQueueItemId: rawQueue?.nextQueueItemId,
      index: insertAt,
      items: [cloned],
      shuffleEnabled: false,
      shouldAssignIds: true,
    },
  });
  store.dispatch({
    type: 'REMOVE_ITEM',
    payload: fromRawIndex,
  });
  return true;
}

interface YtmQueueController {
  store?: YtmReduxStore;
  shuffle?: () => void;
}

interface YtmPlayerBarElement extends HTMLElement {
  queue?: YtmQueueController;
  playerApi?: {
    nextVideo?: () => void;
  };
}

interface YtmMoviePlayerElement extends HTMLElement {
  nextVideo?: () => void;
}

interface QueueDomRowElement extends HTMLElement {
  data?: {
    videoId?: string;
  };
}

export class YtmQueueAdapter {
  private unsubscribeFn: (() => void) | null = null;
  private isBatchMutating = false;
  private transitionMuteActive = false;
  private transitionWasMuted = false;
  private transitionMuteTimer: number | null = null;

  private getQueueController(): YtmQueueController | null {
    const app = document.querySelector(
      'ytmusic-app'
    ) as YtmPlayerBarElement | null;
    if (app?.queue?.store) return app.queue;
    const queueEl = document.querySelector(
      'ytmusic-player-queue'
    ) as YtmPlayerBarElement | null;
    if (queueEl?.queue?.store) return queueEl.queue;
    const barEl = (document.querySelector('ytmusic-player-bar') ??
      document.querySelector('ytmusic-miniplayer')) as
      | YtmPlayerBarElement
      | null;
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

  getRawItemsRef(): RawQueueItem[] | null {
    const items = this.getStore()?.getState()?.queue?.items;
    return Array.isArray(items) ? items : null;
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

    forEachQueueRenderer(rawItem, (r) => {
      r.selected = false;
      r[INSERTED_MARKER_KEY] = true;
      delete r.queueItemId;
    });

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
    const snapshot = this.getSnapshot();
    const rawIdx = snapshot.items[index]?.rawIndex ?? index;
    const items = store.getState()?.queue?.items ?? [];
    if (rawIdx < 0 || rawIdx >= items.length) return false;

    store.dispatch({
      type: 'REMOVE_ITEM',
      payload: rawIdx,
    });
    return true;
  }

  hasUnshuffledUpcomingTracks(): boolean {
    const store = this.getStore();
    if (!store) return false;
    return hasUnshuffledUpcomingInQueue(store.getState()?.queue);
  }

  isPlaybackPaused(): boolean {
    const video = document.querySelector('video');
    return video ? video.paused : true;
  }

  getPlaybackCurrentTime(): number {
    const video = document.querySelector('video');
    const t = video?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  }

  beginTransitionMute(failsafeMs: number = 2500): void {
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

  /**
   * Advances playback to the newly shuffled next track (`targetVideoId`) using
   * three prioritized strategies:
   * 1) Direct YouTube player API (`playerBar.playerApi.nextVideo()` / `#movie_player.nextVideo()`);
   * 2) Shadow-DOM-piercing `.next-button` inner `<button>` click (skipping disabled states);
   * 3) Direct `<ytmusic-player-queue-item>` play button activation for `targetVideoId`.
   */
  advanceToNextTrack(targetVideoId?: string): boolean {
    const bar = document.querySelector(
      'ytmusic-player-bar'
    ) as YtmPlayerBarElement | null;
    if (typeof bar?.playerApi?.nextVideo === 'function') {
      try {
        bar.playerApi.nextVideo();
        return true;
      } catch {
        // Fall through to DOM/movie_player fallback
      }
    }

    const moviePlayer = document.getElementById(
      'movie_player'
    ) as YtmMoviePlayerElement | null;
    if (typeof moviePlayer?.nextVideo === 'function') {
      try {
        moviePlayer.nextVideo();
        return true;
      } catch {
        // Fall through to button click fallback
      }
    }

    const nextHost = document.querySelector<HTMLElement>(
      'ytmusic-player-bar .next-button, ytmusic-miniplayer .next-button'
    );
    if (nextHost && !nextHost.hasAttribute('disabled')) {
      const shadowBtn =
        nextHost.shadowRoot?.querySelector<HTMLElement>('button') ?? null;
      const lightBtn = nextHost.querySelector<HTMLElement>('button');
      const btn = shadowBtn ?? lightBtn ?? nextHost;
      if (
        !btn.hasAttribute('disabled') &&
        btn.getAttribute('aria-disabled') !== 'true'
      ) {
        btn.click();
        return true;
      }
    }

    if (targetVideoId) {
      const rows = document.querySelectorAll<QueueDomRowElement>(
        'ytmusic-player-queue-item'
      );
      for (const row of Array.from(rows)) {
        if (row.data?.videoId === targetVideoId) {
          const playBtn = row.querySelector<HTMLElement>(
            'ytmusic-play-button-renderer'
          );
          if (playBtn) {
            playBtn.click();
            return true;
          }
        }
      }
    }

    return false;
  }

  relocateSkippedFirstTrack(fromRawIndex: number = 0): boolean {
    const store = this.getStore();
    if (!store) return false;
    this.isBatchMutating = true;
    try {
      return relocateStoreTrackToRandomUpcomingSlot(store, fromRawIndex);
    } finally {
      this.isBatchMutating = false;
    }
  }

  shuffleUpcomingOriginalTracks(
    rng?: () => number,
    avoidFirstVideoIds?: ReadonlySet<string>,
    extraRemoteItems?: readonly RawQueueItem[],
    maxUpcomingWindow?: number
  ): boolean {
    const store = this.getStore();
    if (!store) return false;

    this.isBatchMutating = true;
    try {
      return shuffleStoreUpcomingTracks(
        store,
        rng,
        avoidFirstVideoIds,
        extraRemoteItems,
        maxUpcomingWindow
      );
    } finally {
      this.isBatchMutating = false;
    }
  }
}

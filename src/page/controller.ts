import {
  computeOriginalQueueSignature,
  extractOriginalVideoIds,
  selectRepresentativeSeeds,
} from '../core/playlist-adapter';
import { RecommendationProvider } from '../core/recommendation-provider';
import {
  bindCandidatesToSlots,
  computeRemovableInsertedIndices,
  computeUpcomingInsertionSlots,
} from '../core/smart-shuffle-engine';
import {
  BRIDGE_CHANNEL,
  DEFAULT_SETTINGS,
  type ContentToPageMessage,
  type EngineHealth,
  type PageToContentMessage,
  type PlaybackMode,
  type RuntimeStatus,
  type SmartShuffleSettings,
} from '../core/types';
import { YtmAudioFader } from './audio-fader';
import {
  createInnertubeTransport,
  fetchPlaylistVideoIds,
} from './innertube';
import { YtmQueueAdapter } from './queue-adapter';
import { PlayerUiInjector } from './ui-injector';

const RECONCILE_DEBOUNCE_MS = 450;
const STORE_POLL_INTERVAL_MS = 1000;
const LOOKAHEAD_SLOTS = 2;

export class SmartShuffleController {
  private readonly queueAdapter = new YtmQueueAdapter();
  private readonly audioFader = new YtmAudioFader();
  private readonly recommendationProvider = new RecommendationProvider(
    createInnertubeTransport()
  );
  private readonly ui: PlayerUiInjector;

  private settings: SmartShuffleSettings = { ...DEFAULT_SETTINGS };
  private uiMode: PlaybackMode = 'sequential';
  private knownPlaylistIds = new Set<string>();
  private hydratedPlaylists = new Set<string>();
  private sessionInsertedIds = new Set<string>();
  private activePlaylistId: string | null = null;
  private lastOriginalSignature: string | null = null;
  private health: EngineHealth = 'idle';
  private lastError: string | null = null;

  /**
   * Monotonic epoch incremented on disable, interval change, playlist switch,
   * or queue regeneration. Any in-flight async recommendation fetch or queue
   * insertion checks this epoch before mutating the queue to prevent races.
   */
  private reconcileEpoch = 0;
  private isReconciling = false;
  private pendingReconcile = false;
  private needsQueueShuffle = false;
  private lastShuffledSignature: string | null = null;
  private pendingStartTrackRandomize = false;
  private fastSwitchPending = false;
  private recentStartTracksByPlaylist = new Map<string, string[]>();
  private debounceTimer: number | null = null;
  private storePollTimer: number | null = null;
  private subscribedToStore = false;

  constructor() {
    this.ui = new PlayerUiInjector((event) =>
      this.handleNativeShuffleClick(event)
    );
  }

  start(): void {
    window.addEventListener('message', this.handleWindowMessage);
    window.addEventListener('yt-navigate-finish', this.handleNavigation);
    document.addEventListener('click', this.handleDocumentClickCapture, true);

    this.ui.start();
    this.audioFader.start();
    this.audioFader.updateConfig({
      enabled: this.settings.fadeEnabled,
      durationSec: this.settings.fadeDurationSec,
    });
    this.tryAttachStore();
    this.storePollTimer = window.setInterval(() => {
      if (!this.subscribedToStore) {
        this.tryAttachStore();
      }
    }, STORE_POLL_INTERVAL_MS);

    this.postToContent({
      channel: BRIDGE_CHANNEL,
      source: 'page',
      type: 'REQUEST_SETTINGS',
    });
  }

  private tryAttachStore(): void {
    if (this.subscribedToStore || !this.queueAdapter.isReady()) return;
    this.subscribedToStore = this.queueAdapter.subscribe(() => {
      this.scheduleReconcile(
        this.fastSwitchPending ? 30 : RECONCILE_DEBOUNCE_MS
      );
    });
    if (this.subscribedToStore) {
      this.scheduleReconcile();
    }
  }

  /**
   * Capture-phase click handler on playlist-level Play buttons (left sidebar
   * hover Play & playlist header Play). Immediately mutes `<video>` before YTM
   * decodes track #0 and switches to fast 30ms reconcile so jumping to the
   * randomized starting track is completely silent and seamless.
   */
  private handleDocumentClickCapture = (event: MouseEvent): void => {
    if (!this.settings.enabled) return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const playlistPlayBtn = target.closest(
      'ytmusic-guide-entry-renderer ytmusic-play-button-renderer, ytmusic-responsive-header-renderer ytmusic-play-button-renderer'
    );
    if (!playlistPlayBtn) return;

    this.queueAdapter.beginTransitionMute(2200);
    this.fastSwitchPending = true;
    this.pendingStartTrackRandomize = true;
  };

  private postToContent(msg: PageToContentMessage): void {
    window.postMessage(msg, window.location.origin);
  }

  private handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }
    const data = event.data as ContentToPageMessage | null;
    if (!data || data.channel !== BRIDGE_CHANNEL || data.source !== 'content') {
      return;
    }

    if (data.type === 'SETTINGS_SYNC') {
      const wasEnabled = this.settings.enabled;
      const intervalChanged = this.settings.interval !== data.settings.interval;
      this.settings = data.settings;
      this.audioFader.updateConfig({
        enabled: this.settings.fadeEnabled,
        durationSec: this.settings.fadeDurationSec,
      });

      if (this.settings.enabled) {
        this.uiMode = 'smart-shuffle';
      } else if (wasEnabled) {
        this.uiMode = 'sequential';
      }

      this.syncUi();

      if (wasEnabled && !this.settings.enabled) {
        this.reconcileEpoch++;
        this.cleanupUnplayedRecommendations();
      } else if (!wasEnabled && this.settings.enabled) {
        this.reconcileEpoch++;
        this.activateSmartShuffle();
      } else if (this.settings.enabled && intervalChanged) {
        this.reconcileEpoch++;
        this.cleanupUnplayedRecommendations();
        this.scheduleReconcile(150);
      } else {
        this.publishStatus();
      }
      return;
    }

    if (data.type === 'REQUEST_STATUS') {
      this.publishStatus();
      return;
    }

    if (data.type === 'CLEAR_HISTORY') {
      this.settings = { ...this.settings, recentRecommendations: [] };
      this.recommendationProvider.reset(this.activePlaylistId);
      this.publishStatus();
      return;
    }

    if (data.type === 'RESHUFFLE_NOW') {
      if (!this.settings.enabled) return;
      this.needsQueueShuffle = true;
      this.lastShuffledSignature = null;
      this.pendingStartTrackRandomize = false; // Never interrupt mid-song on manual reshuffle
      this.reconcileEpoch++;
      this.scheduleReconcile(50);
    }
  };

  private handleNavigation = (): void => {
    this.syncUi();
    this.scheduleReconcile(600);
  };

  /**
   * Spotify-style 3-state cycle directly on YouTube Music's native Shuffle button:
   *   1) sequential -> shuffle (native YTM click passes through!)
   *   2) shuffle -> smart-shuffle (intercepted; weaves recs without interrupting playback)
   *   3) smart-shuffle -> sequential (intercepted; cleans up unplayed recs without interruption)
   */
  private handleNativeShuffleClick(event: MouseEvent): void {
    if (this.uiMode === 'sequential') {
      // Let YouTube Music's native Shuffle execute normally
      this.uiMode = 'shuffle';
      this.syncUi();
      this.publishStatus();
      return;
    }

    if (this.uiMode === 'shuffle') {
      // Intercept so YTM does NOT re-shuffle and interrupt the current song;
      // reconcile() will apply an uninterrupted Fisher-Yates shuffle to upcoming tracks.
      event.preventDefault();
      event.stopImmediatePropagation();
      this.uiMode = 'smart-shuffle';
      this.settings = { ...this.settings, enabled: true };
      this.needsQueueShuffle = true;
      this.pendingStartTrackRandomize = false;
      this.reconcileEpoch++;
      this.postToContent({
        channel: BRIDGE_CHANNEL,
        source: 'page',
        type: 'UPDATE_SETTINGS',
        patch: { enabled: true },
      });
      this.syncUi();
      this.scheduleReconcile(150);
      return;
    }

    // smart-shuffle -> sequential (Off)
    event.preventDefault();
    event.stopImmediatePropagation();
    this.uiMode = 'sequential';
    this.settings = { ...this.settings, enabled: false };
    this.needsQueueShuffle = false;
    this.lastShuffledSignature = null;
    this.reconcileEpoch++;
    this.postToContent({
      channel: BRIDGE_CHANNEL,
      source: 'page',
      type: 'UPDATE_SETTINGS',
      patch: { enabled: false },
    });
    this.cleanupUnplayedRecommendations();
  }

  private activateSmartShuffle(): void {
    // Do NOT call YTM's async triggerNativeShuffle() here: its delayed /next
    // response overwrites our client-side Fisher-Yates shuffle back to YTM's
    // biased order. Instead, let reconcile() apply an immediate, uninterrupted
    // client-side Fisher-Yates shuffle directly to the upcoming queue.
    this.needsQueueShuffle = true;
    this.lastShuffledSignature = null;
    // Only randomize start track on fresh page load (before activePlaylistId is set)
    // or if playback hasn't really started yet; never interrupt mid-song toggle.
    if (
      this.activePlaylistId === null ||
      this.queueAdapter.getPlaybackCurrentTime() < 3
    ) {
      this.pendingStartTrackRandomize = true;
    }
    this.scheduleReconcile(180);
  }

  private cleanupUnplayedRecommendations(): void {
    const snapshot = this.queueAdapter.getSnapshot();
    const removableIndices = computeRemovableInsertedIndices(snapshot);
    for (const idx of removableIndices) {
      this.queueAdapter.removeTrack(idx);
    }
    this.health = 'idle';
    this.lastError = null;
    this.syncUi();
    this.publishStatus();
  }

  private hydratePlaylistInBackground(playlistId: string | null): void {
    if (
      !playlistId ||
      playlistId === 'LM' ||
      playlistId.startsWith('RDAM') ||
      this.hydratedPlaylists.has(playlistId)
    ) {
      return;
    }
    this.hydratedPlaylists.add(playlistId);
    void fetchPlaylistVideoIds(playlistId, 4).then((ids) => {
      if (this.activePlaylistId !== playlistId) return;
      for (const id of ids) {
        this.knownPlaylistIds.add(id);
      }
    });
  }

  private scheduleReconcile(delayMs: number = RECONCILE_DEBOUNCE_MS): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.reconcile();
    }, delayMs);
  }

  private async reconcile(): Promise<void> {
    if (this.isReconciling) {
      this.pendingReconcile = true;
      return;
    }

    this.isReconciling = true;
    try {
      let snapshot = this.queueAdapter.getSnapshot();

      // Detect playlist switch or queue reload (including replaying the same playlist)
      const signature = computeOriginalQueueSignature(snapshot);
      const hasExtensionInserted = snapshot.items.some(
        (t) => t.isExtensionInserted
      );

      if (snapshot.playlistId !== this.activePlaylistId) {
        this.reconcileEpoch++;
        this.activePlaylistId = snapshot.playlistId;
        this.knownPlaylistIds = extractOriginalVideoIds(snapshot);
        this.sessionInsertedIds.clear();
        this.recommendationProvider.reset(this.activePlaylistId);
        this.lastOriginalSignature = signature;
        this.lastShuffledSignature = null;
        this.pendingStartTrackRandomize = this.settings.enabled;
        this.needsQueueShuffle = this.settings.enabled;
        this.hydratePlaylistInBackground(this.activePlaylistId);
      } else {
        for (const id of extractOriginalVideoIds(snapshot)) {
          this.knownPlaylistIds.add(id);
        }
        if (
          this.lastOriginalSignature &&
          this.lastOriginalSignature !== signature
        ) {
          this.reconcileEpoch++;
          this.lastOriginalSignature = signature;
          // If YTM reloaded/replaced the queue (wiping all inserted items),
          // re-trigger Fisher-Yates shuffle & start-track randomization even for the same playlistId.
          if (this.settings.enabled && !hasExtensionInserted) {
            this.needsQueueShuffle = true;
            this.lastShuffledSignature = null;
            this.pendingStartTrackRandomize = true;
          }
        }
      }

      if (!this.settings.enabled) {
        this.needsQueueShuffle = false;
        this.lastShuffledSignature = null;
        this.fastSwitchPending = false;
        this.queueAdapter.releaseTransitionMute();
        this.health = 'idle';
        this.syncUi();
        this.publishStatus();
        return;
      }

      if (snapshot.isGenerating || snapshot.items.length === 0) {
        this.health = 'idle';
        this.syncUi();
        this.publishStatus();
        return;
      }

      // Apply true unbiased Fisher-Yates shuffle to upcoming original tracks
      // without interrupting the currently playing song. Ground-truth marker check
      // guarantees F5 refresh, sidebar Play clicks, playlist switches, and async
      // YTM queue overwrites never leave the Up Next queue in fixed order.
      if (
        (this.needsQueueShuffle ||
          this.lastShuffledSignature === null ||
          this.queueAdapter.hasUnshuffledUpcomingTracks()) &&
        snapshot.items.length > snapshot.currentIndex + 2
      ) {
        this.needsQueueShuffle = false;
        const playlistKey = snapshot.playlistId ?? '__queue__';
        const recentStarts =
          this.recentStartTracksByPlaylist.get(playlistKey) ?? [];
        const avoidSet = new Set(recentStarts);

        if (this.queueAdapter.shuffleUpcomingOriginalTracks(undefined, avoidSet)) {
          snapshot = this.queueAdapter.getSnapshot();
          const newSig = computeOriginalQueueSignature(snapshot);
          this.lastOriginalSignature = newSig;
          this.lastShuffledSignature = newSig;
          this.reconcileEpoch++;
          window.setTimeout(() => this.ui.refreshQueueBadges(), 200);

          // On playlist switch / fresh playlist load, unconditionally advance
          // to `currentIndex + 1` (the freshly shuffled random track avoiding
          // recent start tracks). Do NOT require `currentIndex === 0` because
          // YTM can retain the previous playlist's `selectedItemIndex` on
          // sidebar Play switches!
          if (
            this.pendingStartTrackRandomize &&
            snapshot.currentIndex >= 0 &&
            snapshot.currentIndex + 1 < snapshot.items.length
          ) {
            this.pendingStartTrackRandomize = false;
            this.fastSwitchPending = false;
            const expectedFromIndex = snapshot.currentIndex;
            const expectedPlaylistId = snapshot.playlistId;
            const nextIdx = expectedFromIndex + 1;
            const chosenStartId = snapshot.items[nextIdx]?.videoId;
            if (chosenStartId) {
              const updatedStarts = [
                chosenStartId,
                ...recentStarts.filter((id) => id !== chosenStartId),
              ].slice(0, 12);
              this.recentStartTracksByPlaylist.set(playlistKey, updatedStarts);
            }
            // Ensure `<video>` is muted during the brief skip so track #0 is
            // never audibly heard, then unmute cleanly once the random track loads.
            this.queueAdapter.beginTransitionMute(2000);
            window.setTimeout(() => {
              if (!this.settings.enabled) {
                this.queueAdapter.releaseTransitionMute();
                return;
              }
              const live = this.queueAdapter.getSnapshot();
              if (
                live.playlistId === expectedPlaylistId &&
                live.currentIndex === expectedFromIndex
              ) {
                this.queueAdapter.advanceToNextTrack();
              }
              // Release mute once YTM starts loading/playing the randomized track
              window.setTimeout(() => {
                this.queueAdapter.releaseTransitionMute();
              }, 220);
            }, 60);
            this.scheduleReconcile(550);
            return;
          }
        }
      }

      // If we had a pending transition mute (e.g. single-track playlist), release it now
      if (this.fastSwitchPending) {
        this.fastSwitchPending = false;
        this.queueAdapter.releaseTransitionMute();
      }

      const epoch = this.reconcileEpoch;
      const targetPlaylistId = snapshot.playlistId;
      const isStale = (): boolean => {
        if (!this.settings.enabled || this.reconcileEpoch !== epoch) {
          return true;
        }
        const live = this.queueAdapter.getSnapshot();
        return live.isGenerating || live.playlistId !== targetPlaylistId;
      };

      const slots = computeUpcomingInsertionSlots({
        snapshot,
        interval: this.settings.interval,
        lookaheadSlots: LOOKAHEAD_SLOTS,
      });

      if (slots.length === 0) {
        this.health = 'active';
        this.syncUi();
        this.publishStatus();
        return;
      }

      const queueVideoIds = new Set(snapshot.items.map((t) => t.videoId));
      const recentHistoryIds = new Set(
        this.settings.recentRecommendations.map((r) => r.videoId)
      );
      const seeds = selectRepresentativeSeeds(snapshot, 3);

      const candidates = await this.recommendationProvider.takeCandidates(
        slots.length,
        snapshot.playlistId,
        seeds,
        {
          playlistVideoIds: this.knownPlaylistIds,
          queueVideoIds,
          recentHistoryIds,
          sessionInsertedIds: this.sessionInsertedIds,
        }
      );

      // Abort cleanly if settings disabled, playlist switched, or queue regenerated during fetch
      if (isStale()) {
        if (this.settings.enabled) {
          this.pendingReconcile = true;
        }
        return;
      }

      if (candidates.length === 0) {
        const providerErr = this.recommendationProvider.getLastError();
        this.lastError = providerErr;
        this.health = providerErr
          ? 'degraded-error'
          : 'degraded-no-candidates';
        this.syncUi();
        this.publishStatus();
        return;
      }

      const plan = bindCandidatesToSlots(slots, candidates);
      const newlyInsertedIds: string[] = [];

      for (const step of plan) {
        if (isStale()) break;
        const ok = await this.queueAdapter.insertTrack(
          step.insertAtIndex,
          step.candidate.videoId,
          isStale
        );
        if (ok) {
          this.sessionInsertedIds.add(step.candidate.videoId);
          newlyInsertedIds.push(step.candidate.videoId);
        }
      }

      if (newlyInsertedIds.length > 0) {
        this.postToContent({
          channel: BRIDGE_CHANNEL,
          source: 'page',
          type: 'RECORD_RECOMMENDATIONS',
          videoIds: newlyInsertedIds,
        });
      }

      if (isStale()) {
        if (this.settings.enabled) {
          this.pendingReconcile = true;
        }
        return;
      }

      this.lastError = null;
      this.health = 'active';
      this.syncUi();
      // Polymer's dom-repeat flushes recycled queue-item .data asynchronously
      window.setTimeout(() => this.ui.refreshQueueBadges(), 250);
      window.setTimeout(() => this.ui.refreshQueueBadges(), 800);
      this.publishStatus();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.health = 'degraded-error';
      this.publishStatus();
    } finally {
      this.isReconciling = false;
      if (this.pendingReconcile) {
        this.pendingReconcile = false;
        this.scheduleReconcile(300);
      }
    }
  }

  private computePlaybackMode(): PlaybackMode {
    return this.uiMode;
  }

  private syncUi(): void {
    this.ui.updateState({
      mode: this.uiMode,
      language: this.settings.language,
    });
  }

  private publishStatus(): void {
    const snapshot = this.queueAdapter.getSnapshot();
    const insertedInQueueCount = snapshot.items.filter(
      (it) => it.isExtensionInserted && it.index > snapshot.currentIndex
    ).length;

    const status: RuntimeStatus = {
      mode: this.computePlaybackMode(),
      enabled: this.settings.enabled,
      interval: this.settings.interval,
      playlistId: snapshot.playlistId,
      insertedInQueueCount,
      candidatePoolSize: this.recommendationProvider.getPoolSize(),
      health: this.health,
      lastError: this.lastError,
    };

    this.postToContent({
      channel: BRIDGE_CHANNEL,
      source: 'page',
      type: 'STATUS_UPDATE',
      status,
    });
  }
}

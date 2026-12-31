import {
  computeLiveQueueFingerprint,
  computeOriginalQueueSignature,
  extractOriginalVideoIds,
  unwrapQueueRenderer,
  selectRepresentativeSeeds,
  type RawQueueItem,
} from '../core/playlist-adapter';
import { RecommendationProvider } from '../core/recommendation-provider';
import {
  bindCandidatesToSlots,
  computeRemovableInsertedIndices,
  computeUpcomingInsertionSlots,
} from '../core/smart-shuffle-engine';
import { PlaylistShuffleDeck } from '../core/true-shuffle';
import {
  BRIDGE_CHANNEL,
  DEFAULT_SETTINGS,
  type ContentToPageMessage,
  type EngineHealth,
  type PageToContentMessage,
  type PlaybackMode,
  type QueueSnapshot,
  type RuntimeStatus,
  type SmartShuffleSettings,
} from '../core/types';
import { YtmAudioFader } from './audio-fader';
import {
  createInnertubeTransport,
  fetchPlaylistVideoIds,
  fetchQueueItemPayloads,
} from './innertube';
import {
  detectPlaylistLaunchIntent,
  isExplicitTrackRowClick,
} from './playlist-launch';
import { YtmQueueAdapter } from './queue-adapter';
import { PlayerUiInjector } from './ui-injector';

const RECONCILE_DEBOUNCE_MS = 380;
const STORE_POLL_INTERVAL_MS = 1000;
const LOOKAHEAD_SLOTS = 2;
const REMOTE_BLEND_BATCH_SIZE = 14;
const LAUNCH_WINDOW_MS = 3600;
const PRE_SWAP_GRACE_MS = 340;

export class SmartShuffleController {
  private readonly queueAdapter = new YtmQueueAdapter();
  private readonly audioFader = new YtmAudioFader();
  private readonly recommendationProvider = new RecommendationProvider(
    createInnertubeTransport()
  );
  private readonly shuffleDeck = new PlaylistShuffleDeck();
  private readonly ui: PlayerUiInjector;

  private settings: SmartShuffleSettings = { ...DEFAULT_SETTINGS };
  private uiMode: PlaybackMode = 'sequential';
  private knownPlaylistIds = new Set<string>();
  private playlistGeneration = 0;
  private hasBlended = false;
  private blendRetryAt = 0;
  private sessionInsertedIds = new Set<string>();
  private activePlaylistId: string | null = null;
  private lastRecordedTrackId: string | null = null;
  private lastOriginalSignature: string | null = null;
  private health: EngineHealth = 'idle';
  private lastError: string | null = null;

  private reconcileEpoch = 0;
  private isReconciling = false;
  private pendingReconcile = false;
  private needsQueueShuffle = false;
  private lastShuffledSignature: string | null = null;
  private pendingStartTrackRandomize = false;
  private recentStartTracksByPlaylist = new Map<string, string[]>();

  // Playlist launch session tracking (covers 2-phase YTM `/next` loads & same-playlist re-clicks)
  private launchStartedAtMs = 0;
  private launchWindowUntilMs = 0;
  private preLaunchItemsRef: RawQueueItem[] | null = null;
  private startJumpTimer: number | null = null;
  private startJumpNonce = 0;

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
      const inLaunch = Date.now() < this.launchWindowUntilMs;
      this.scheduleReconcile(inLaunch ? 35 : RECONCILE_DEBOUNCE_MS);
    });
    if (this.subscribedToStore) {
      this.scheduleReconcile();
    }
  }

  /**
   * Captures all playlist-level Play & Shuffle clicks (header Play/Shuffle pill
   * buttons, 3-dot "Shuffle play", sidebar hover Play, and shelf card Play),
   * immediately masking Track #0 audio and arming a 2-phase launch session that
   * forces a brand-new true shuffle + verified random starter track even when
   * re-launching the exact same playlist!
   */
  private handleDocumentClickCapture = (event: MouseEvent): void => {
    if (!this.settings.enabled) return;
    if (isExplicitTrackRowClick(event)) {
      this.reconcileEpoch++;
      this.launchWindowUntilMs = 0;
      this.pendingStartTrackRandomize = false;
      this.cancelPendingStartJump();
      this.queueAdapter.releaseTransitionMute();
      return;
    }

    const intent = detectPlaylistLaunchIntent(event);
    if (!intent) return;

    this.beginPlaylistLaunchSession();
  };

  private beginPlaylistLaunchSession(): void {
    this.cancelPendingStartJump();
    const now = Date.now();
    this.launchStartedAtMs = now;
    this.launchWindowUntilMs = now + LAUNCH_WINDOW_MS;
    this.preLaunchItemsRef = this.queueAdapter.getRawItemsRef();
    this.needsQueueShuffle = true;
    this.pendingStartTrackRandomize = true;
    this.lastShuffledSignature = null;
    this.reconcileEpoch++;

    this.queueAdapter.beginTransitionMute(2600);
    // Probe quickly after click, plus fallback probes in case YTM reuses the in-memory queue
    this.scheduleReconcile(45);
    window.setTimeout(() => {
      if (this.settings.enabled && Date.now() < this.launchWindowUntilMs) {
        this.scheduleReconcile(25);
      }
    }, PRE_SWAP_GRACE_MS + 30);
  }

  private cancelPendingStartJump(): void {
    this.startJumpNonce++;
    if (this.startJumpTimer !== null) {
      window.clearTimeout(this.startJumpTimer);
      this.startJumpTimer = null;
    }
  }

  private shouldRandomizeFirstTrack(now = Date.now()): boolean {
    // A queue rewrite (including our own relocation) is never a new play intent.
    return this.settings.enabled && now < this.launchWindowUntilMs;
  }

  private postToContent(msg: PageToContentMessage): void {
    window.postMessage(msg, window.location.origin);
  }

  private mergePersistedStartMemory(
    persisted: Record<string, string[]> | undefined
  ): void {
    if (!persisted) return;
    for (const [key, list] of Object.entries(persisted)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const local = this.recentStartTracksByPlaylist.get(key) ?? [];
      const merged: string[] = [];
      const seen = new Set<string>();
      for (const id of [...local, ...list]) {
        if (id && !seen.has(id)) {
          seen.add(id);
          merged.push(id);
          if (merged.length >= 24) break;
        }
      }
      this.recentStartTracksByPlaylist.set(key, merged);
    }
  }

  private recordPlaylistStartTracks(
    playlistKey: string,
    videoIds: string[]
  ): void {
    const valid = videoIds.filter(Boolean);
    if (!playlistKey || valid.length === 0) return;

    const existing = this.recentStartTracksByPlaylist.get(playlistKey) ?? [];
    const updated: string[] = [];
    const seen = new Set<string>();
    for (const id of [...valid, ...existing]) {
      if (!seen.has(id)) {
        seen.add(id);
        updated.push(id);
        if (updated.length >= 24) break;
      }
    }
    this.recentStartTracksByPlaylist.set(playlistKey, updated);
    this.shuffleDeck.markPlayedOrQueued(valid);

    this.postToContent({
      channel: BRIDGE_CHANNEL,
      source: 'page',
      type: 'RECORD_PLAYLIST_START',
      playlistKey,
      videoIds: valid,
    });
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
      this.mergePersistedStartMemory(data.settings.recentStartsByPlaylist);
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
        this.launchWindowUntilMs = 0;
        this.reconcileEpoch++;
        this.cancelPendingStartJump();
        this.cleanupUnplayedRecommendations();
      } else if (!wasEnabled && this.settings.enabled) {
        this.reconcileEpoch++;
        this.activateSmartShuffle();
      } else if (this.settings.enabled && intervalChanged) {
        this.reconcileEpoch++;
        this.cleanupUnplayedRecommendations();
        this.scheduleReconcile(120);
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
      this.settings = {
        ...this.settings,
        recentRecommendations: [],
        recentStartsByPlaylist: {},
      };
      this.recentStartTracksByPlaylist.clear();
      this.recommendationProvider.reset(this.activePlaylistId);
      this.publishStatus();
      return;
    }

    if (data.type === 'RESHUFFLE_NOW') {
      if (!this.settings.enabled) return;
      this.needsQueueShuffle = true;
      this.lastShuffledSignature = null;
      this.pendingStartTrackRandomize = false;
      this.hasBlended = false;
      this.blendRetryAt = 0;
      this.reconcileEpoch++;
      this.scheduleReconcile(40);
    }
  };

  private handleNavigation = (): void => {
    this.syncUi();
    this.scheduleReconcile(450);
  };

  private handleNativeShuffleClick(event: MouseEvent): void {
    if (this.uiMode === 'sequential') {
      this.uiMode = 'shuffle';
      this.syncUi();
      this.publishStatus();
      return;
    }

    if (this.uiMode === 'shuffle') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.uiMode = 'smart-shuffle';
      this.settings = { ...this.settings, enabled: true };
      this.needsQueueShuffle = true;
      this.lastShuffledSignature = null;
      this.pendingStartTrackRandomize = false;
      this.reconcileEpoch++;
      this.postToContent({
        channel: BRIDGE_CHANNEL,
        source: 'page',
        type: 'UPDATE_SETTINGS',
        patch: { enabled: true },
      });
      this.syncUi();
      this.scheduleReconcile(100);
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    this.uiMode = 'sequential';
    this.settings = { ...this.settings, enabled: false };
    this.launchWindowUntilMs = 0;
    this.needsQueueShuffle = false;
    this.lastShuffledSignature = null;
    this.cancelPendingStartJump();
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
    this.needsQueueShuffle = true;
    this.lastShuffledSignature = null;
    this.pendingStartTrackRandomize = false;
    this.scheduleReconcile(140);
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
      playlistId.startsWith('RDAM')
    ) {
      return;
    }
    const generation = this.playlistGeneration;
    void fetchPlaylistVideoIds(playlistId, 12).then((ids) => {
      if (generation !== this.playlistGeneration || ids.length === 0) return;
      for (const id of ids) {
        this.knownPlaylistIds.add(id);
      }
      this.shuffleDeck.registerPlaylistTracks(playlistId, ids);
      // If the full playlist has tracks beyond YTM's initial 25-track queue window,
      // trigger one background blend pass so songs #26..#N enter the upcoming shuffle!
      if (
        this.settings.enabled &&
        ids.length > 25 &&
        !this.hasBlended
      ) {
        this.scheduleReconcile(120);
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

  private syncPlaylistLifecycle(snapshot: QueueSnapshot): void {
    const signature = computeOriginalQueueSignature(snapshot);
    const hasExtensionInserted = snapshot.items.some(
      (t) => t.isExtensionInserted
    );
    const now = Date.now();

    if (snapshot.playlistId !== this.activePlaylistId) {
      this.playlistGeneration++;
      this.reconcileEpoch++;
      this.activePlaylistId = snapshot.playlistId;
      this.knownPlaylistIds = extractOriginalVideoIds(snapshot);
      this.shuffleDeck.ensurePlaylist(this.activePlaylistId);
      this.shuffleDeck.registerPlaylistTracks(
        this.activePlaylistId,
        this.knownPlaylistIds
      );
      this.hasBlended = false;
      this.blendRetryAt = 0;
      this.sessionInsertedIds.clear();
      this.recommendationProvider.reset(this.activePlaylistId);
      this.lastOriginalSignature = signature;
      this.lastShuffledSignature = null;
      this.pendingStartTrackRandomize = this.shouldRandomizeFirstTrack(now);
      this.needsQueueShuffle = this.settings.enabled;
      this.hydratePlaylistInBackground(this.activePlaylistId);
    } else {
      const currentOriginals = extractOriginalVideoIds(snapshot);
      for (const id of currentOriginals) {
        this.knownPlaylistIds.add(id);
      }
      this.shuffleDeck.registerPlaylistTracks(
        this.activePlaylistId,
        currentOriginals
      );

      if (
        this.lastOriginalSignature &&
        this.lastOriginalSignature !== signature
      ) {
        this.reconcileEpoch++;
        this.lastOriginalSignature = signature;
        if (this.settings.enabled && !hasExtensionInserted) {
          this.needsQueueShuffle = true;
          this.lastShuffledSignature = null;
          if (this.shouldRandomizeFirstTrack(now)) {
            this.pendingStartTrackRandomize = true;
          }
        }
      }
    }

    // Track actual played song transitions so re-opening the playlist avoids songs already heard
    const currentTrack = snapshot.items[snapshot.currentIndex];
    if (
      this.settings.enabled &&
      currentTrack &&
      !currentTrack.isExtensionInserted &&
      currentTrack.videoId &&
      currentTrack.videoId !== this.lastRecordedTrackId &&
      !this.pendingStartTrackRandomize
    ) {
      this.lastRecordedTrackId = currentTrack.videoId;
      const playlistKey = snapshot.playlistId ?? '__queue__';
      this.recordPlaylistStartTracks(playlistKey, [currentTrack.videoId]);
    }
  }

  private async fetchRemoteBlendItems(
    snapshot: QueueSnapshot,
    avoidSet: ReadonlySet<string>
  ): Promise<RawQueueItem[]> {
    const playlistId = snapshot.playlistId;
    if (
      !playlistId ||
      this.shuffleDeck.getTotalKnownCount() <= extractOriginalVideoIds(snapshot).size
    ) {
      return [];
    }
    const liveIds = new Set(snapshot.items.map((t) => t.videoId));
    const sampledIds = this.shuffleDeck.sampleUnloadedTracks(
      playlistId,
      REMOTE_BLEND_BATCH_SIZE,
      liveIds,
      avoidSet,
      false
    );
    if (sampledIds.length === 0) return [];
    try {
      const requested = new Set(sampledIds);
      const items = await fetchQueueItemPayloads(sampledIds, REMOTE_BLEND_BATCH_SIZE);
      return items.filter(item => requested.delete(unwrapQueueRenderer(item)?.videoId ?? ''));
    } catch {
      return [];
    }
  }

  /**
   * Verified closed-loop start-track jumper:
   * Polls for up to four seconds until Redux `currentIndex` / playing `videoId`
   * actually moves off Track #0 onto `chosenStartId`, then relocates skipped Track #0
   * to a random future position so `chosenStartId` becomes visual Row #0, and smoothly
   * releases transition mute in coordination with `YtmAudioFader`.
   */
  private startVerifiedFirstTrackJump(
    expectedPlaylistId: string | null,
    expectedFromIndex: number,
    skippedFirstVideoId: string | undefined,
    chosenStartId: string,
    secondUpcomingId: string | undefined
  ): void {
    // Consume before dispatch. YTM can publish a new queue before confirming playback.
    this.launchWindowUntilMs = 0;
    this.cancelPendingStartJump();
    const nonce = this.startJumpNonce;
    const playlistKey = expectedPlaylistId ?? '__queue__';
    this.queueAdapter.beginTransitionMute(2400);

    let attempts = 0;
    const deadline = Date.now() + 4000;
    let dispatched = false;

    // A late queue refresh can restore the skipped row after the player has
    // already acknowledged nextVideo. Never issue another playback command.
    const settleRows = (): void => {
      if (nonce !== this.startJumpNonce || !this.settings.enabled) return;
      const live = this.queueAdapter.getSnapshot();
      if (live.isGenerating || live.playlistId !== expectedPlaylistId ||
          live.currentIndex !== 1 || !live.items[0] || live.items[0].videoId !== skippedFirstVideoId ||
          live.items[1]?.videoId !== chosenStartId) return;
      if (this.queueAdapter.relocateSkippedFirstTrack(live.items[0].rawIndex ?? 0)) {
        this.reconcileEpoch++;
        this.lastOriginalSignature = computeOriginalQueueSignature(this.queueAdapter.getSnapshot());
        this.scheduleReconcile(120);
      }
    };

    const finishJump = (confirmed: boolean): void => {
      if (nonce !== this.startJumpNonce) return;
      this.startJumpTimer = null;
      if (confirmed) {
        this.lastRecordedTrackId = chosenStartId;
        this.recordPlaylistStartTracks(
          playlistKey,
          secondUpcomingId ? [chosenStartId, secondUpcomingId] : [chosenStartId]
        );
      }
      if (expectedFromIndex === 0 && skippedFirstVideoId && dispatched) {
        if (confirmed) settleRows();
        window.setTimeout(settleRows, 650);
        window.setTimeout(settleRows, 2200);
      }
      window.setTimeout(() => {
        if (nonce !== this.startJumpNonce) return;
        this.queueAdapter.releaseTransitionMute();
        this.audioFader.notifyTransitionUnmute();
        this.scheduleReconcile(320);
      }, 120);
    };

    const step = (): void => {
      if (nonce !== this.startJumpNonce || !this.settings.enabled) {
        this.queueAdapter.releaseTransitionMute();
        return;
      }

      const live = this.queueAdapter.getSnapshot();
      if (Date.now() >= deadline) {
        finishJump(false);
        return;
      }
      if (attempts && (live.isGenerating || live.currentIndex < 0)) {
        this.startJumpTimer = window.setTimeout(step, 140);
        return;
      }
      if (live.playlistId !== expectedPlaylistId) {
        finishJump(false);
        return;
      }

      const liveCurrent = live.items[live.currentIndex];
      if (liveCurrent?.videoId === chosenStartId) {
        finishJump(true);
        return;
      }
      if (liveCurrent && liveCurrent.videoId !== skippedFirstVideoId) {
        finishJump(false);
        return;
      }

      // If YTM's delayed `/next` arrived mid-jump and overwrote the queue with unshuffled tracks,
      // abort this jump and let reconcile() re-shuffle the fresh `/next` payload immediately!
      if (!attempts && this.queueAdapter.hasUnshuffledUpcomingTracks()) {
        this.needsQueueShuffle = true;
        finishJump(false);
        this.scheduleReconcile(25);
        return;
      }

      if (!attempts && (live.currentIndex !== expectedFromIndex ||
          live.items[expectedFromIndex + 1]?.videoId !== chosenStartId)) {
        finishJump(false);
        return;
      }

      attempts++;
      if (attempts === 1) dispatched = this.queueAdapter.advanceToNextTrack(chosenStartId);
      this.startJumpTimer = window.setTimeout(step, attempts === 1 ? 85 : 140);
    };

    this.startJumpTimer = window.setTimeout(step, 40);
  }

  private async reconcile(): Promise<void> {
    if (this.isReconciling) {
      this.pendingReconcile = true;
      return;
    }

    if (this.startJumpTimer !== null) return;
    this.isReconciling = true;
    try {
      let snapshot = this.queueAdapter.getSnapshot();
      this.syncPlaylistLifecycle(snapshot);

      if (!this.settings.enabled) {
        this.needsQueueShuffle = false;
        this.lastShuffledSignature = null;
        this.launchWindowUntilMs = 0;
        this.cancelPendingStartJump();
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

      // During the first ~340ms after a playlist Play/Shuffle click, wait if YTM
      // hasn't swapped out the pre-click `queue.items` array yet so we don't consume
      // our shuffle/start-hop on the old queue right before `/next` arrives.
      const now = Date.now();
      if (
        now < this.launchWindowUntilMs &&
        this.preLaunchItemsRef !== null &&
        this.queueAdapter.getRawItemsRef() === this.preLaunchItemsRef &&
        now - this.launchStartedAtMs < PRE_SWAP_GRACE_MS
      ) {
        return;
      }

      const playlistKey = snapshot.playlistId ?? '__queue__';
      const unshuffledDetected =
        this.queueAdapter.hasUnshuffledUpcomingTracks();
      const needsRemoteBlend =
        Boolean(snapshot.playlistId) &&
        this.shuffleDeck.getTotalKnownCount() > extractOriginalVideoIds(snapshot).size &&
        now >= this.blendRetryAt &&
        (!this.hasBlended ||
          snapshot.items.slice(snapshot.currentIndex + 1).filter(t => !t.isExtensionInserted).length <= 5);

      // If YTM's delayed `/next` overwrote the queue back to unshuffled Track #0 during an active launch window,
      // keep the original launch intent until the first dispatch.
      if (
        unshuffledDetected &&
        this.shouldRandomizeFirstTrack(now) &&
        snapshot.currentIndex === 0
      ) {
        this.pendingStartTrackRandomize = true;
      }

      if (
        (this.needsQueueShuffle ||
          this.lastShuffledSignature === null ||
          unshuffledDetected ||
          needsRemoteBlend) &&
        (needsRemoteBlend || snapshot.items.length > snapshot.currentIndex + 2)
      ) {
        const blendOnly = !this.needsQueueShuffle && this.lastShuffledSignature !== null && !unshuffledDetected;
        this.needsQueueShuffle = false;
        const recentStarts =
          this.recentStartTracksByPlaylist.get(playlistKey) ?? [];
        const avoidSet = new Set(recentStarts);

        const epoch = this.reconcileEpoch;
        const fingerprint = computeLiveQueueFingerprint(snapshot);
        const extraRemoteItems = await this.fetchRemoteBlendItems(
          snapshot,
          avoidSet
        );
        // Re-snapshot after optional remote fetch
        snapshot = this.queueAdapter.getSnapshot();
        if (!this.settings.enabled || epoch !== this.reconcileEpoch ||
            snapshot.isGenerating || computeLiveQueueFingerprint(snapshot) !== fingerprint) {
          this.needsQueueShuffle = this.settings.enabled;
          this.pendingReconcile = this.settings.enabled;
          return;
        }
        if (needsRemoteBlend && !extraRemoteItems.length) this.blendRetryAt = Date.now() + 30000;

        if (
          ((!blendOnly && snapshot.items.length > snapshot.currentIndex + 2) || extraRemoteItems.length > 0) &&
          this.queueAdapter.shuffleUpcomingOriginalTracks(
            undefined,
            avoidSet,
            extraRemoteItems
          )
        ) {
          snapshot = this.queueAdapter.getSnapshot();
          if (extraRemoteItems.length) {
            this.hasBlended = true;
            this.shuffleDeck.markPlayedOrQueued(extractOriginalVideoIds(snapshot));
          }
          const newSig = computeOriginalQueueSignature(snapshot);
          this.lastOriginalSignature = newSig;
          this.lastShuffledSignature = newSig;
          this.reconcileEpoch++;
          window.setTimeout(() => this.ui.refreshQueueBadges(), 180);

          const canJumpStart =
            this.pendingStartTrackRandomize &&
            this.shouldRandomizeFirstTrack();
          this.pendingStartTrackRandomize = false;

          if (
            canJumpStart &&
            snapshot.currentIndex >= 0 &&
            snapshot.currentIndex + 1 < snapshot.items.length
          ) {
            const expectedFromIndex = snapshot.currentIndex;
            const skippedVideoId = snapshot.items[expectedFromIndex]?.videoId;
            const chosenStartId =
              snapshot.items[expectedFromIndex + 1]?.videoId;
            const secondUpcomingId =
              snapshot.items[expectedFromIndex + 2]?.videoId;

            if (chosenStartId) {
              this.startVerifiedFirstTrackJump(
                snapshot.playlistId,
                expectedFromIndex,
                skippedVideoId,
                chosenStartId,
                secondUpcomingId
              );
              return;
            }
          }
        }
      }

      await this.weaveRecommendations(snapshot);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.health = 'degraded-error';
      this.publishStatus();
    } finally {
      this.isReconciling = false;
      if (this.pendingReconcile) {
        this.pendingReconcile = false;
        this.scheduleReconcile(180);
      }
    }
  }

  private async weaveRecommendations(snapshot: QueueSnapshot): Promise<void> {
    const epoch = this.reconcileEpoch;
    const targetPlaylistId = snapshot.playlistId;
    let expectedFingerprint = computeLiveQueueFingerprint(snapshot);

    const isStale = (): boolean => {
      if (!this.settings.enabled || this.reconcileEpoch !== epoch) {
        return true;
      }
      const live = this.queueAdapter.getSnapshot();
      if (live.isGenerating || live.playlistId !== targetPlaylistId) {
        return true;
      }
      // Ground-truth race guard: if YTM's delayed `/next` replaced `queue.items`
      // with unshuffled sequential tracks while we were awaiting network requests,
      // abort insertion immediately so reconcile() reshuffles FIRST!
      if (this.queueAdapter.hasUnshuffledUpcomingTracks()) {
        this.needsQueueShuffle = true;
        return true;
      }
      return computeLiveQueueFingerprint(live) !== expectedFingerprint;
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

    if (isStale()) {
      if (this.settings.enabled) {
        this.pendingReconcile = true;
      }
      return;
    }

    if (candidates.length === 0) {
      const providerErr = this.recommendationProvider.getLastError();
      this.lastError = providerErr;
      this.health = providerErr ? 'degraded-error' : 'degraded-no-candidates';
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
        // Advance expected fingerprint to match our own confirmed insertion
        expectedFingerprint = computeLiveQueueFingerprint(
          this.queueAdapter.getSnapshot()
        );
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
    window.setTimeout(() => this.ui.refreshQueueBadges(), 220);
    window.setTimeout(() => this.ui.refreshQueueBadges(), 750);
    this.publishStatus();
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

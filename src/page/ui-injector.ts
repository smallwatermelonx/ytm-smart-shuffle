import { getMessages } from '../core/i18n';
import {
  INSERTED_MARKER_KEY,
  type RawPlaylistPanelVideoRenderer,
} from '../core/playlist-adapter';
import type { LanguageSetting, PlaybackMode } from '../core/types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BOUND_ATTR = 'data-ytm-smart-shuffle-bound';
const MODE_ATTR = 'data-ytm-ss-mode';
const OVERLAY_ATTR = 'data-ytm-smart-shuffle-overlay';
const DOT_ATTR = 'data-ytm-smart-shuffle-dot';
const BADGE_ATTR = 'data-ytm-smart-shuffle-badge';
const ITEM_MARK_ATTR = 'data-ytm-smart-shuffle-rec';

interface QueueItemElement extends HTMLElement {
  data?: RawPlaylistPanelVideoRenderer;
}

/**
 * Builds the Smart Shuffle icon via createElementNS (100% Trusted Types compliant,
 * zero innerHTML usage so YouTube Music's strict CSP never blocks injection).
 */
function createSparkleShuffleSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'ytm-ss-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const arrows = document.createElementNS(SVG_NS, 'path');
  arrows.setAttribute('fill', 'currentColor');
  arrows.setAttribute(
    'd',
    'M16.5 3.5l3.5 3.5-3.5 3.5V8h-2.1c-1.1 0-2 .6-2.6 1.5l-.8 1.3-1.4-2.1c.9-1.5 2.5-2.7 4.8-2.7h2.1V3.5zM4 6h2.7c1.9 0 3.4 1 4.4 2.6l3.4 5.3c.6.9 1.5 1.6 2.6 1.6H19v-2.5l3.5 3.5L19 20v-2.5h-1.9c-1.9 0-3.4-1-4.4-2.6l-3.4-5.3C8.7 8.7 7.8 8 6.7 8H4V6zm0 10h2.7c1.1 0 2-.6 2.6-1.5l.8-1.3 1.4 2.1c-.9 1.5-2.5 2.7-4.8 2.7H4v-2z'
  );

  const sparkle = document.createElementNS(SVG_NS, 'path');
  sparkle.setAttribute('class', 'ytm-ss-sparkle');
  sparkle.setAttribute('fill', 'currentColor');
  sparkle.setAttribute(
    'd',
    'M19.5 1.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z'
  );

  svg.appendChild(arrows);
  svg.appendChild(sparkle);
  return svg;
}

function createMiniSparkleSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const star = document.createElementNS(SVG_NS, 'path');
  star.setAttribute('fill', 'currentColor');
  star.setAttribute(
    'd',
    'M8 1l1.7 4.3L14 7l-4.3 1.7L8 13l-1.7-4.3L2 7l4.3-1.7L8 1z'
  );

  svg.appendChild(star);
  return svg;
}

/**
 * Integrates Smart Shuffle directly into YouTube Music's native Shuffle button
 * as a Spotify-style 3-state cycle:
 *   sequential (Off) -> shuffle (Native Shuffle) -> smart-shuffle (Smart Shuffle) -> sequential
 * without adding any extra button to the player bar.
 */
export class PlayerUiInjector {
  private mode: PlaybackMode = 'sequential';
  private language: LanguageSetting = 'auto';
  private observer: MutationObserver | null = null;
  private badgeSyncTimer: number | null = null;
  private rafScheduled = false;
  private boundHosts = new Set<HTMLElement>();

  constructor(
    private readonly onNativeShuffleClick: (event: MouseEvent) => void
  ) {}

  private readonly captureClickHandler = (event: MouseEvent): void => {
    this.onNativeShuffleClick(event);
  };

  start(): void {
    this.ensureNativeButtonBound();
    this.refreshQueueBadges();

    if (this.observer) return;
    this.observer = new MutationObserver(() => {
      if (this.rafScheduled) return;
      this.rafScheduled = true;
      requestAnimationFrame(() => {
        this.rafScheduled = false;
        this.ensureNativeButtonBound();
        this.refreshQueueBadges();
      });
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    if (this.badgeSyncTimer === null) {
      // Catch Polymer in-place .data recycling on playlist switches / queue scroll
      this.badgeSyncTimer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        this.ensureNativeButtonBound();
        this.refreshQueueBadges();
      }, 1200);
    }
  }

  destroy(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.badgeSyncTimer !== null) {
      window.clearInterval(this.badgeSyncTimer);
      this.badgeSyncTimer = null;
    }
    for (const host of this.boundHosts) {
      host.removeEventListener('click', this.captureClickHandler, true);
      host.classList.remove('ytm-ss-native-host');
      host.removeAttribute(BOUND_ATTR);
      host.removeAttribute(MODE_ATTR);
    }
    this.boundHosts.clear();
    document.querySelectorAll(`[${OVERLAY_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll(`[${DOT_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll(`[${BADGE_ATTR}]`).forEach((el) => el.remove());
    document
      .querySelectorAll(`[${ITEM_MARK_ATTR}]`)
      .forEach((el) => el.removeAttribute(ITEM_MARK_ATTR));
  }

  updateState(params: {
    mode: PlaybackMode;
    language: LanguageSetting;
  }): void {
    this.mode = params.mode;
    this.language = params.language;
    this.ensureNativeButtonBound();
    this.syncBoundButtons();
    this.refreshQueueBadges();
  }

  private findNativeShuffleButtons(): HTMLElement[] {
    const results: HTMLElement[] = [];
    const seen = new Set<HTMLElement>();

    // Support BOTH classic ytmusic-player-bar and new ytmusic-miniplayer layouts
    const containers = [
      document.querySelector('ytmusic-player-bar'),
      document.querySelector('ytmusic-miniplayer'),
    ].filter((el): el is Element => el !== null);

    for (const container of containers) {
      const explicit = container.querySelectorAll<HTMLElement>(
        'yt-icon-button.shuffle, tp-yt-paper-icon-button.shuffle, yt-icon-button.expand-shuffle'
      );
      explicit.forEach((el) => {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      });

      if (results.length === 0) {
        const buttons = Array.from(container.querySelectorAll('button'));
        for (const btn of buttons) {
          const aria = (btn.getAttribute('aria-label') ?? '').toLowerCase();
          if (aria.includes('shuffle') || aria.includes('随机播放')) {
            const host =
              (btn.closest('yt-icon-button') as HTMLElement | null) ?? btn;
            if (!seen.has(host)) {
              seen.add(host);
              results.push(host);
            }
          }
        }
      }
    }

    return results;
  }

  private ensureNativeButtonBound(): void {
    // Prune detached hosts
    for (const host of Array.from(this.boundHosts)) {
      if (!host.isConnected) {
        host.removeEventListener('click', this.captureClickHandler, true);
        this.boundHosts.delete(host);
      }
    }

    const targets = this.findNativeShuffleButtons();
    for (const host of targets) {
      if (!this.boundHosts.has(host)) {
        host.classList.add('ytm-ss-native-host');
        host.setAttribute(BOUND_ATTR, 'true');
        host.addEventListener('click', this.captureClickHandler, true);
        this.boundHosts.add(host);
      }

      if (!host.querySelector(`[${OVERLAY_ATTR}="true"]`)) {
        const overlay = document.createElement('span');
        overlay.setAttribute(OVERLAY_ATTR, 'true');
        overlay.className = 'ytm-ss-overlay-icon';
        overlay.appendChild(createSparkleShuffleSvg());
        host.appendChild(overlay);
      }

      if (!host.querySelector(`[${DOT_ATTR}="true"]`)) {
        const dot = document.createElement('span');
        dot.setAttribute(DOT_ATTR, 'true');
        dot.className = 'ytm-ss-mode-dot';
        dot.setAttribute('aria-hidden', 'true');
        host.appendChild(dot);
      }

      this.syncSingleHost(host);
    }
  }

  private syncBoundButtons(): void {
    for (const host of this.boundHosts) {
      this.syncSingleHost(host);
    }
  }

  private syncSingleHost(host: HTMLElement): void {
    const msg = getMessages(this.language);
    host.setAttribute(MODE_ATTR, this.mode);

    const tooltip =
      this.mode === 'smart-shuffle'
        ? msg.tooltipCycleToOff
        : this.mode === 'shuffle'
          ? msg.tooltipCycleToSmartShuffle
          : msg.tooltipCycleToShuffle;

    host.title = tooltip;
    const innerBtn =
      host.tagName === 'BUTTON'
        ? host
        : (host.querySelector('button') as HTMLElement | null);
    if (innerBtn) {
      innerBtn.setAttribute('title', tooltip);
      innerBtn.setAttribute(
        'aria-pressed',
        this.mode === 'sequential' ? 'false' : 'true'
      );
    }
  }

  refreshQueueBadges(): void {
    const msg = getMessages(this.language);
    const rows = document.querySelectorAll<QueueItemElement>(
      'ytmusic-player-queue-item'
    );

    rows.forEach((row) => {
      // Strictly per-instance marker: manually added duplicate tracks are never misbadged
      const isRec = Boolean(row.data?.[INSERTED_MARKER_KEY]);
      const existingBadge = row.querySelector(`[${BADGE_ATTR}="true"]`);

      if (!isRec) {
        if (existingBadge) existingBadge.remove();
        row.removeAttribute(ITEM_MARK_ATTR);
        return;
      }

      row.setAttribute(ITEM_MARK_ATTR, 'true');
      const titleHost =
        row.querySelector('.song-info') ??
        row.querySelector('.song-title')?.parentElement;
      if (!titleHost) return;

      if (existingBadge) {
        const labelSpan = existingBadge.querySelector('.ytm-ss-badge-text');
        if (labelSpan) labelSpan.textContent = msg.recommendedBadge;
        existingBadge.setAttribute('title', msg.recommendedTooltip);
        return;
      }

      const badge = document.createElement('span');
      badge.setAttribute(BADGE_ATTR, 'true');
      badge.className = 'ytm-ss-rec-badge';
      badge.title = msg.recommendedTooltip;
      badge.appendChild(createMiniSparkleSvg());

      const textSpan = document.createElement('span');
      textSpan.className = 'ytm-ss-badge-text';
      textSpan.textContent = msg.recommendedBadge;
      badge.appendChild(textSpan);

      titleHost.appendChild(badge);
    });
  }
}

import { getMessages } from '../core/i18n';
import {
  INSERTED_MARKER_KEY,
  type RawPlaylistPanelVideoRenderer,
} from '../core/playlist-adapter';
import type { LanguageSetting } from '../core/types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BTN_ATTR = 'data-ytm-smart-shuffle-btn';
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
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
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

export class PlayerUiInjector {
  private enabled = false;
  private language: LanguageSetting = 'auto';
  private insertedVideoIds = new Set<string>();
  private observer: MutationObserver | null = null;
  private rafScheduled = false;

  constructor(private readonly onToggleClick: () => void) {}

  start(): void {
    this.ensureButtonInjected();
    this.refreshQueueBadges();

    if (this.observer) return;
    this.observer = new MutationObserver(() => {
      if (this.rafScheduled) return;
      this.rafScheduled = true;
      requestAnimationFrame(() => {
        this.rafScheduled = false;
        this.ensureButtonInjected();
        this.refreshQueueBadges();
      });
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  destroy(): void {
    this.observer?.disconnect();
    this.observer = null;
    document.querySelectorAll(`[${BTN_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll(`[${BADGE_ATTR}]`).forEach((el) => el.remove());
    document
      .querySelectorAll(`[${ITEM_MARK_ATTR}]`)
      .forEach((el) => el.removeAttribute(ITEM_MARK_ATTR));
  }

  updateState(params: {
    enabled: boolean;
    language: LanguageSetting;
    insertedVideoIds: ReadonlySet<string>;
  }): void {
    this.enabled = params.enabled;
    this.language = params.language;
    this.insertedVideoIds = new Set(params.insertedVideoIds);
    this.ensureButtonInjected();
    this.syncButtonAppearance();
    this.refreshQueueBadges();
  }

  private findShuffleAnchor(): HTMLElement | null {
    // Support BOTH classic ytmusic-player-bar and new ytmusic-miniplayer layouts (verified in M0)
    const hosts = [
      document.querySelector('ytmusic-player-bar'),
      document.querySelector('ytmusic-miniplayer'),
    ].filter((el): el is Element => el !== null);

    for (const host of hosts) {
      const explicit = host.querySelector(
        'yt-icon-button.shuffle, tp-yt-paper-icon-button.shuffle, .shuffle'
      ) as HTMLElement | null;
      if (explicit) return explicit;

      const buttons = Array.from(host.querySelectorAll('button'));
      const shuffleBtn = buttons.find((btn) => {
        const aria = (btn.getAttribute('aria-label') ?? '').toLowerCase();
        return aria.includes('shuffle') || aria.includes('随机播放');
      });
      if (shuffleBtn) {
        return (
          (shuffleBtn.closest('yt-icon-button') as HTMLElement | null) ??
          shuffleBtn
        );
      }
    }
    return null;
  }

  private ensureButtonInjected(): void {
    const anchor = this.findShuffleAnchor();
    if (!anchor || !anchor.parentElement) return;

    const existing = anchor.parentElement.querySelector(
      `[${BTN_ATTR}="true"]`
    ) as HTMLButtonElement | null;
    if (existing) {
      this.syncSingleButton(existing);
      return;
    }

    // Remove stale duplicate buttons elsewhere before inserting
    document
      .querySelectorAll(`[${BTN_ATTR}="true"]`)
      .forEach((el) => el.remove());

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute(BTN_ATTR, 'true');
    btn.className = 'ytm-ss-toggle-btn';
    btn.appendChild(createSparkleShuffleSvg());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onToggleClick();
    });

    anchor.insertAdjacentElement('afterend', btn);
    this.syncSingleButton(btn);
  }

  private syncButtonAppearance(): void {
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      `[${BTN_ATTR}="true"]`
    );
    buttons.forEach((btn) => this.syncSingleButton(btn));
  }

  private syncSingleButton(btn: HTMLButtonElement): void {
    const msg = getMessages(this.language);
    btn.setAttribute('aria-pressed', String(this.enabled));
    const tooltip = this.enabled
      ? msg.buttonTooltipDisable
      : msg.buttonTooltipEnable;
    btn.setAttribute('aria-label', tooltip);
    btn.title = tooltip;
    btn.classList.toggle('ytm-ss-active', this.enabled);
  }

  refreshQueueBadges(): void {
    const msg = getMessages(this.language);
    const rows = document.querySelectorAll<QueueItemElement>(
      'ytmusic-player-queue-item'
    );

    rows.forEach((row) => {
      const data = row.data;
      const videoId = data?.videoId ?? '';
      const isRec =
        Boolean(data?.[INSERTED_MARKER_KEY]) ||
        (videoId.length > 0 && this.insertedVideoIds.has(videoId));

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

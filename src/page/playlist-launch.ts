export type PlaylistLaunchKind = 'playlist-shuffle' | 'playlist-play';

interface PolymerEndpointHost extends HTMLElement {
  data?: {
    navigationEndpoint?: {
      watchPlaylistEndpoint?: { playlistId?: string; params?: string };
      watchEndpoint?: { playlistId?: string; videoId?: string };
    };
    serviceEndpoint?: {
      watchPlaylistEndpoint?: { playlistId?: string; params?: string };
    };
    playNavigationEndpoint?: {
      watchPlaylistEndpoint?: { playlistId?: string; params?: string };
      watchEndpoint?: { playlistId?: string; videoId?: string };
    };
  };
  navigationEndpoint?: {
    watchPlaylistEndpoint?: { playlistId?: string; params?: string };
    watchEndpoint?: { playlistId?: string; videoId?: string };
  };
}

const HEADER_CONTAINER_SELECTOR = [
  'ytmusic-responsive-header-renderer',
  'ytmusic-detail-header-renderer',
  'ytmusic-editable-playlist-detail-header-renderer',
  'ytmusic-immersive-header-renderer',
].join(', ');

const MENU_ITEM_SELECTOR = [
  'ytmusic-menu-navigation-item-renderer',
  'ytmusic-menu-service-item-renderer',
].join(', ');

const CARD_PLAY_SELECTOR = [
  'ytmusic-guide-entry-renderer ytmusic-play-button-renderer',
  'ytmusic-two-row-item-renderer ytmusic-play-button-renderer',
].join(', ');

const TRACK_ROW_SELECTOR = [
  'ytmusic-playlist-shelf-renderer ytmusic-responsive-list-item-renderer',
  'ytmusic-shelf-renderer ytmusic-responsive-list-item-renderer',
].join(', ');

const SHUFFLE_KEYWORDS = [
  'shuffle',
  '随机播放',
  '隨機播放',
  'シャッフル',
  '셔플',
  'aleatorio',
  'aléatoire',
];

const PLAY_KEYWORDS = [
  'play',
  '播放',
  '再生',
  '재생',
  'reproducir',
  'lecture',
];

const EXCLUDED_ACTION_KEYWORDS = [
  'radio',
  '电台',
  '電台',
  'ラジオ',
  'save',
  'library',
  'share',
  '分享',
  'edit',
  '编辑',
  'download',
  '下载',
  'more',
  '更多',
  'menu',
  'next',
  'add to queue',
];

function resolveClickTarget(
  eventOrTarget: MouseEvent | HTMLElement | null
): HTMLElement | null {
  if (!eventOrTarget) return null;
  if ('composedPath' in eventOrTarget) {
    const path =
      typeof eventOrTarget.composedPath === 'function'
        ? eventOrTarget.composedPath()
        : [];
    const firstEl = path.find(
      (node): node is HTMLElement =>
        Boolean(node) && typeof (node as HTMLElement).closest === 'function'
    );
    return firstEl ?? (eventOrTarget.target as HTMLElement | null);
  }
  return eventOrTarget;
}

function extractElementLabel(el: HTMLElement): string {
  const parts: string[] = [];
  const aria = el.getAttribute('aria-label');
  if (aria) parts.push(aria);
  const title = el.getAttribute('title');
  if (title) parts.push(title);
  const innerBtn = el.querySelector<HTMLElement>('button, a');
  if (innerBtn) {
    const btnAria = innerBtn.getAttribute('aria-label');
    if (btnAria) parts.push(btnAria);
    const btnTitle = innerBtn.getAttribute('title');
    if (btnTitle) parts.push(btnTitle);
  }
  const text = (el.textContent ?? '').trim();
  if (text && text.length <= 48) {
    parts.push(text);
  }
  return parts.join(' ').toLowerCase();
}

function hasWatchPlaylistEndpoint(el: HTMLElement | null): boolean {
  let cur: HTMLElement | null = el;
  for (let depth = 0; cur && depth < 5; depth++) {
    const host = cur as PolymerEndpointHost;
    if (
      host.data?.navigationEndpoint?.watchPlaylistEndpoint ||
      host.data?.serviceEndpoint?.watchPlaylistEndpoint ||
      host.data?.playNavigationEndpoint?.watchPlaylistEndpoint ||
      host.navigationEndpoint?.watchPlaylistEndpoint
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function matchesAny(label: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => label.includes(kw));
}

/**
 * Returns true if the click originated on a specific individual song row inside a
 * playlist/shelf tracklist (excluding clicks on its 3-dot overflow menu).
 */
export function isExplicitTrackRowClick(
  eventOrTarget: MouseEvent | HTMLElement | null
): boolean {
  const target = resolveClickTarget(eventOrTarget);
  if (!target || typeof target.closest !== 'function') return false;
  if (
    target.closest(
      'ytmusic-player-bar, ytmusic-miniplayer, ytmusic-player-queue, ytmusic-menu-renderer'
    )
  ) {
    return false;
  }
  return Boolean(target.closest(TRACK_ROW_SELECTOR));
}

/**
 * Inspects a DOM click target (or composedPath root) to determine whether the
 * user clicked a **playlist-level** Shuffle or Play entry point (header Play/Shuffle
 * pill buttons, 3-dot "Shuffle play" menu items, left sidebar hover Play, or
 * library/home album/playlist card Play overlays).
 *
 * Intentionally returns `null` when the user clicks a specific individual song row
 * inside a tracklist (`ytmusic-playlist-shelf-renderer ytmusic-responsive-list-item-renderer`)
 * so their explicitly chosen song plays first while upcoming tracks still shuffle!
 */
export function detectPlaylistLaunchIntent(
  eventOrTarget: MouseEvent | HTMLElement | null
): PlaylistLaunchKind | null {
  const target = resolveClickTarget(eventOrTarget);
  if (!target || typeof target.closest !== 'function') return null;

  // Never intercept clicks inside the bottom player bar or queue panel itself
  if (
    target.closest(
      'ytmusic-player-bar, ytmusic-miniplayer, ytmusic-player-queue'
    )
  ) {
    return null;
  }

  // Never override an explicit click on an individual track row in a playlist/shelf
  if (target.closest(TRACK_ROW_SELECTOR)) {
    return null;
  }

  // 1. Sidebar guide entry & two-row playlist/album card overlay Play button
  const cardPlay = target.closest<HTMLElement>(CARD_PLAY_SELECTOR);
  if (cardPlay) {
    const label = extractElementLabel(cardPlay);
    return matchesAny(label, SHUFFLE_KEYWORDS)
      ? 'playlist-shuffle'
      : 'playlist-play';
  }

  // 2. Three-dot popup menu items ("Shuffle play" / "随机播放")
  const menuItem = target.closest<HTMLElement>(MENU_ITEM_SELECTOR);
  if (menuItem) {
    const label = extractElementLabel(menuItem);
    if (matchesAny(label, EXCLUDED_ACTION_KEYWORDS)) return null;
    if (matchesAny(label, SHUFFLE_KEYWORDS)) {
      return 'playlist-shuffle';
    }
    if (hasWatchPlaylistEndpoint(menuItem) && matchesAny(label, PLAY_KEYWORDS)) {
      return 'playlist-play';
    }
    return null;
  }

  // 3. Playlist / Album detail page header controls (both icon & pill buttons)
  const header = target.closest<HTMLElement>(HEADER_CONTAINER_SELECTOR);
  if (header) {
    const control = target.closest<HTMLElement>(
      'ytmusic-play-button-renderer, yt-button-renderer, yt-button-shape, yt-icon-button, tp-yt-paper-icon-button, button, a'
    );
    if (!control || !header.contains(control)) return null;

    const label = extractElementLabel(control);
    if (matchesAny(label, EXCLUDED_ACTION_KEYWORDS)) return null;

    if (matchesAny(label, SHUFFLE_KEYWORDS)) {
      return 'playlist-shuffle';
    }
    if (
      control.tagName.toLowerCase() === 'ytmusic-play-button-renderer' ||
      hasWatchPlaylistEndpoint(control) ||
      matchesAny(label, PLAY_KEYWORDS)
    ) {
      return 'playlist-play';
    }
  }

  return null;
}

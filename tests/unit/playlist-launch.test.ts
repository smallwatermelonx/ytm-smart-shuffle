import { describe, expect, it } from 'vitest';
import {
  detectPlaylistLaunchIntent,
  isExplicitTrackRowClick,
} from '../../src/page/playlist-launch';

interface MockDomNode {
  tagName: string;
  attrs: Record<string, string>;
  textContent: string;
  parentElement: MockDomNode | null;
  children: MockDomNode[];
  data?: Record<string, unknown>;
  getAttribute(name: string): string | null;
  contains(other: unknown): boolean;
  querySelector(selector: string): MockDomNode | null;
  closest(selector: string): MockDomNode | null;
}

function splitTopLevelCommas(selectorList: string): string[] {
  return selectorList
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function matchesSingleChain(node: MockDomNode, chain: string): boolean {
  const parts = chain.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (node.tagName.toLowerCase() !== parts[parts.length - 1]) return false;

  let cur: MockDomNode | null = node.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    const targetTag = parts[i]!;
    while (cur && cur.tagName.toLowerCase() !== targetTag) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function matchesSelectorList(node: MockDomNode, selectorList: string): boolean {
  return splitTopLevelCommas(selectorList).some((chain) =>
    matchesSingleChain(node, chain)
  );
}

function el(
  tagName: string,
  options: {
    attrs?: Record<string, string>;
    text?: string;
    data?: Record<string, unknown>;
    children?: MockDomNode[];
  } = {}
): MockDomNode {
  const node: MockDomNode = {
    tagName: tagName.toUpperCase(),
    attrs: options.attrs ?? {},
    textContent: options.text ?? '',
    parentElement: null,
    children: options.children ?? [],
    data: options.data,
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    },
    contains(other: unknown) {
      let cur = other as MockDomNode | null;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    querySelector(selector: string) {
      for (const child of this.children) {
        if (matchesSelectorList(child, selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    closest(selector: string) {
      let cur: MockDomNode | null = this;
      while (cur) {
        if (matchesSelectorList(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
  };

  for (const child of node.children) {
    child.parentElement = node;
    if (!node.textContent && child.textContent) {
      node.textContent = child.textContent;
    }
  }
  return node;
}

describe('Playlist Launch & Track Row Click Intent Detection (v0.3.0)', () => {
  it('detects Shuffle pill button inside ytmusic-responsive-header-renderer (EN & zh-CN)', () => {
    const innerSpan = el('span', { text: '随机播放' });
    const innerBtn = el('button', {
      attrs: { 'aria-label': '随机播放' },
      children: [innerSpan],
    });
    const buttonShape = el('yt-button-shape', { children: [innerBtn] });
    const buttonRenderer = el('yt-button-renderer', {
      children: [buttonShape],
    });
    el('ytmusic-responsive-header-renderer', {
      children: [buttonRenderer],
    });

    expect(
      detectPlaylistLaunchIntent(innerSpan as unknown as HTMLElement)
    ).toBe('playlist-shuffle');
  });

  it('detects Play button inside ytmusic-editable-playlist-detail-header-renderer', () => {
    const icon = el('yt-icon');
    const playBtn = el('ytmusic-play-button-renderer', {
      attrs: { 'aria-label': 'Play playlist' },
      children: [icon],
    });
    el('ytmusic-editable-playlist-detail-header-renderer', {
      children: [playBtn],
    });

    expect(detectPlaylistLaunchIntent(icon as unknown as HTMLElement)).toBe(
      'playlist-play'
    );
  });

  it('detects 3-dot menu "Shuffle play" item while ignoring "Start radio" or "Share"', () => {
    const shuffleText = el('yt-formatted-string', { text: 'Shuffle play' });
    const shuffleMenu = el('ytmusic-menu-navigation-item-renderer', {
      children: [shuffleText],
    });
    expect(
      detectPlaylistLaunchIntent(shuffleText as unknown as HTMLElement)
    ).toBe('playlist-shuffle');
    expect(
      detectPlaylistLaunchIntent(shuffleMenu as unknown as HTMLElement)
    ).toBe('playlist-shuffle');

    const radioText = el('yt-formatted-string', { text: 'Start radio' });
    el('ytmusic-menu-navigation-item-renderer', {
      children: [radioText],
    });
    expect(
      detectPlaylistLaunchIntent(radioText as unknown as HTMLElement)
    ).toBeNull();
  });

  it('detects sidebar and album/playlist card overlay Play buttons', () => {
    const playOverlay = el('ytmusic-play-button-renderer', {
      attrs: { 'aria-label': '播放' },
    });
    el('ytmusic-two-row-item-renderer', { children: [playOverlay] });

    expect(
      detectPlaylistLaunchIntent(playOverlay as unknown as HTMLElement)
    ).toBe('playlist-play');
  });

  it('excludes individual track row clicks inside playlist tracklist and flags isExplicitTrackRowClick', () => {
    const rowPlayBtn = el('ytmusic-play-button-renderer', {
      attrs: { 'aria-label': 'Play Song 7' },
    });
    const listRow = el('ytmusic-responsive-list-item-renderer', {
      children: [rowPlayBtn],
    });
    el('ytmusic-playlist-shelf-renderer', { children: [listRow] });

    expect(
      detectPlaylistLaunchIntent(rowPlayBtn as unknown as HTMLElement)
    ).toBeNull();
    expect(
      isExplicitTrackRowClick(rowPlayBtn as unknown as HTMLElement)
    ).toBe(true);
  });

  it('never triggers on bottom player bar or queue panel controls', () => {
    const barNext = el('tp-yt-paper-icon-button', {
      attrs: { 'aria-label': 'Shuffle' },
    });
    el('ytmusic-player-bar', { children: [barNext] });

    expect(
      detectPlaylistLaunchIntent(barNext as unknown as HTMLElement)
    ).toBeNull();
    expect(isExplicitTrackRowClick(barNext as unknown as HTMLElement)).toBe(
      false
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  INSERTED_MARKER_KEY,
  computeLiveQueueFingerprint,
  computeOriginalQueueSignature,
  extractOriginalVideoIds,
  parseQueueSnapshot,
  selectRepresentativeSeeds,
  type RawYtmQueueState,
} from '../../src/core/playlist-adapter';

describe('PlaylistAdapter', () => {
  it('unwraps both playlistPanelVideoRenderer and playlistPanelVideoWrapperRenderer (including counterpart selection & rawIndex)', () => {
    const raw: RawYtmQueueState = {
      shuffleEnabled: true,
      isGenerating: false,
      items: [
        {
          playlistPanelVideoRenderer: {
            videoId: 'V1',
            title: { runs: [{ text: 'Song 1' }] },
            shortBylineText: { runs: [{ text: 'Artist 1' }] },
            selected: false,
            navigationEndpoint: { watchEndpoint: { playlistId: 'PL_MAIN' } },
          },
        },
        {}, // Non-track continuation/automix placeholder row
        {
          playlistPanelVideoWrapperRenderer: {
            primaryRenderer: {
              playlistPanelVideoRenderer: {
                videoId: 'V2',
                title: { runs: [{ text: 'Song 2' }] },
                longBylineText: { runs: [{ text: 'Artist 2' }] },
                selected: false,
              },
            },
            counterpart: [
              {
                counterpartRenderer: {
                  playlistPanelVideoRenderer: {
                    videoId: 'V2_MV',
                    selected: true,
                  },
                },
              },
            ],
          },
        },
        {
          playlistPanelVideoRenderer: {
            videoId: 'REC1',
            title: { runs: [{ text: 'Recommended' }] },
            selected: false,
            [INSERTED_MARKER_KEY]: true,
          },
        },
      ],
    };

    const snap = parseQueueSnapshot(raw);
    expect(snap.playlistId).toBe('PL_MAIN');
    // Index in filtered snapshot is 1, while rawIndex in Redux store is 2!
    expect(snap.currentIndex).toBe(1);
    expect(snap.items[1]?.rawIndex).toBe(2);
    expect(snap.shuffleEnabled).toBe(true);
    expect(snap.items).toHaveLength(3);
    expect(snap.items[0]?.title).toBe('Song 1');
    expect(snap.items[1]?.videoId).toBe('V2');
    expect(snap.items[2]?.isExtensionInserted).toBe(true);

    expect(Array.from(extractOriginalVideoIds(snap))).toEqual(['V1', 'V2']);
  });

  it('keeps original queue signature stable when inserting recommendations, while computeLiveQueueFingerprint tracks exact upcoming mutations', () => {
    const baseRaw: RawYtmQueueState = {
      playlistId: 'PL_1',
      items: [
        { playlistPanelVideoRenderer: { videoId: 'A', selected: true } },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
        { playlistPanelVideoRenderer: { videoId: 'C' } },
      ],
    };
    const withRecRaw: RawYtmQueueState = {
      playlistId: 'PL_1',
      items: [
        { playlistPanelVideoRenderer: { videoId: 'A', selected: true } },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
        {
          playlistPanelVideoRenderer: {
            videoId: 'R1',
            [INSERTED_MARKER_KEY]: true,
          },
        },
        { playlistPanelVideoRenderer: { videoId: 'C' } },
      ],
    };
    const shuffledRaw: RawYtmQueueState = {
      playlistId: 'PL_1',
      items: [
        { playlistPanelVideoRenderer: { videoId: 'C', selected: true } },
        { playlistPanelVideoRenderer: { videoId: 'A' } },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
      ],
    };

    const snapBase = parseQueueSnapshot(baseRaw);
    const snapWithRec = parseQueueSnapshot(withRecRaw);
    const snapShuffled = parseQueueSnapshot(shuffledRaw);

    const sigBase = computeOriginalQueueSignature(snapBase);
    const sigWithRec = computeOriginalQueueSignature(snapWithRec);
    const sigShuffled = computeOriginalQueueSignature(snapShuffled);

    expect(sigWithRec).toBe(sigBase);
    expect(sigShuffled).not.toBe(sigBase);
    expect(computeLiveQueueFingerprint(snapWithRec)).not.toBe(
      computeLiveQueueFingerprint(snapBase)
    );
  });

  it('selects unique random representative seeds excluding inserted tracks', () => {
    const snap = parseQueueSnapshot({
      playlistId: 'PL_1',
      items: [
        { playlistPanelVideoRenderer: { videoId: 'A' } },
        {
          playlistPanelVideoRenderer: {
            videoId: 'R1',
            [INSERTED_MARKER_KEY]: true,
          },
        },
        { playlistPanelVideoRenderer: { videoId: 'B' } },
        { playlistPanelVideoRenderer: { videoId: 'C' } },
        { playlistPanelVideoRenderer: { videoId: 'D' } },
        { playlistPanelVideoRenderer: { videoId: 'E' } },
        { playlistPanelVideoRenderer: { videoId: 'F' } },
      ],
    });

    const seeds = selectRepresentativeSeeds(snap, 3);
    expect(seeds).toHaveLength(3);
    expect(new Set(seeds).size).toBe(3);
    expect(seeds).not.toContain('R1');
    for (const s of seeds) {
      expect(['A', 'B', 'C', 'D', 'E', 'F']).toContain(s);
    }
  });
});

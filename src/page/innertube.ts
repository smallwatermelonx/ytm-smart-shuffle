import {
  readRunsText,
  unwrapQueueRenderer,
  type RawQueueItem,
} from '../core/playlist-adapter';
import type {
  RadioFetchResult,
  RecommendationCandidate,
  RecommendationTransport,
} from '../core/types';

interface YtcfgLike {
  get?(key: string): unknown;
}

declare global {
  interface Window {
    ytcfg?: YtcfgLike;
  }
}

interface NextResponse {
  contents?: {
    singleColumnMusicWatchNextResultsRenderer?: {
      tabbedRenderer?: {
        watchNextTabbedResultsRenderer?: {
          tabs?: Array<{
            tabRenderer?: {
              content?: {
                musicQueueRenderer?: {
                  content?: {
                    playlistPanelRenderer?: {
                      contents?: RawQueueItem[];
                      continuations?: Array<{
                        nextRadioContinuationData?: { continuation?: string };
                        nextContinuationData?: { continuation?: string };
                      }>;
                    };
                  };
                };
              };
            };
          }>;
        };
      };
    };
  };
  continuationContents?: {
    playlistPanelContinuation?: {
      contents?: RawQueueItem[];
      continuations?: Array<{
        nextRadioContinuationData?: { continuation?: string };
        nextContinuationData?: { continuation?: string };
      }>;
    };
  };
}

interface GetQueueResponse {
  queueDatas?: Array<{
    content?: RawQueueItem;
  }>;
}

function getInnertubeHeaders(): Record<string, string> {
  const clientName = String(
    window.ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_NAME') ?? 67
  );
  const clientVersion = String(
    window.ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_VERSION') ?? ''
  );
  return {
    'Content-Type': 'application/json',
    'X-YouTube-Client-Name': clientName,
    'X-YouTube-Client-Version': clientVersion,
  };
}

function getInnertubeContext(): unknown {
  const ctx = window.ytcfg?.get?.('INNERTUBE_CONTEXT');
  if (!ctx) {
    throw new Error('YouTube Music runtime context is not ready');
  }
  return ctx;
}

async function postInnertube<T>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<T> {
  const context = getInnertubeContext();
  const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: getInnertubeHeaders(),
    body: JSON.stringify({ context, ...payload }),
  });
  if (!res.ok) {
    throw new Error(`YouTube Music request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

function extractRadioResult(
  data: NextResponse,
  source: 'playlist-radio' | 'seed-radio'
): RadioFetchResult {
  const panel =
    data.continuationContents?.playlistPanelContinuation ??
    data.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
      ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.musicQueueRenderer?.content?.playlistPanelRenderer;

  const rawItems = panel?.contents ?? [];
  const candidates: RecommendationCandidate[] = [];

  for (const item of rawItems) {
    const renderer = unwrapQueueRenderer(item);
    if (!renderer?.videoId) continue;
    candidates.push({
      videoId: renderer.videoId,
      title: readRunsText(renderer.title),
      artist:
        readRunsText(renderer.shortBylineText) ||
        readRunsText(renderer.longBylineText),
      source,
    });
  }

  const cont = panel?.continuations?.[0];
  const continuationToken =
    cont?.nextRadioContinuationData?.continuation ??
    cont?.nextContinuationData?.continuation ??
    null;

  return { candidates, continuationToken };
}

export function createInnertubeTransport(): RecommendationTransport {
  return {
    async fetchPlaylistRadio(
      playlistId: string,
      continuationToken?: string | null
    ): Promise<RadioFetchResult> {
      const radioPlaylistId = playlistId.startsWith('RDAMPL')
        ? playlistId
        : `RDAMPL${playlistId}`;

      const body: Record<string, unknown> = continuationToken
        ? { continuation: continuationToken }
        : {
            playlistId: radioPlaylistId,
            isAudioOnly: true,
            enablePersistentPlaylistPanel: true,
          };

      const data = await postInnertube<NextResponse>('next', body);
      return extractRadioResult(data, 'playlist-radio');
    },

    async fetchSeedRadio(
      videoId: string,
      continuationToken?: string | null
    ): Promise<RadioFetchResult> {
      const body: Record<string, unknown> = continuationToken
        ? { continuation: continuationToken }
        : {
            videoId,
            playlistId: `RDAMVM${videoId}`,
            isAudioOnly: true,
            enablePersistentPlaylistPanel: true,
          };

      const data = await postInnertube<NextResponse>('next', body);
      return extractRadioResult(data, 'seed-radio');
    },
  };
}

/**
 * Fetches a clean playlistPanelVideoRenderer payload for a given videoId
 * so it can be inserted into the live Redux queue via ADD_ITEMS.
 */
export async function fetchQueueItemPayload(
  videoId: string
): Promise<RawQueueItem | null> {
  const data = await postInnertube<GetQueueResponse>('music/get_queue', {
    videoIds: [videoId],
  });
  return data.queueDatas?.[0]?.content ?? null;
}

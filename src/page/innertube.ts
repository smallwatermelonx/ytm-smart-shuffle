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
 * Batch-fetches clean `playlistPanelVideoRenderer` queue payloads for multiple
 * `videoIds` in bounded chunks via same-origin `/youtubei/v1/music/get_queue`.
 * Enables pulling tracks 26..1,500+ of large playlists directly into the active queue.
 */
export async function fetchQueueItemPayloads(
  videoIds: readonly string[],
  chunkSize: number = 20
): Promise<RawQueueItem[]> {
  const validIds = videoIds.filter(
    (id) => typeof id === 'string' && id.length > 0
  );
  if (validIds.length === 0) return [];

  const results: RawQueueItem[] = [];
  const step = Math.max(1, chunkSize);

  for (let offset = 0; offset < validIds.length; offset += step) {
    const slice = validIds.slice(offset, offset + step);
    const data = await postInnertube<GetQueueResponse>('music/get_queue', {
      videoIds: slice,
    });
    for (const entry of data.queueDatas ?? []) {
      if (entry?.content && unwrapQueueRenderer(entry.content)?.videoId) {
        results.push(entry.content);
      }
    }
  }

  return results;
}

/**
 * Fetches a clean playlistPanelVideoRenderer payload for a single videoId
 * so it can be inserted into the live Redux queue via ADD_ITEMS.
 */
export async function fetchQueueItemPayload(
  videoId: string
): Promise<RawQueueItem | null> {
  const items = await fetchQueueItemPayloads([videoId], 1);
  return items[0] ?? null;
}

/**
 * Recursively collects videoIds and the first nextContinuationData token
 * from a YouTube Music `/youtubei/v1/browse` playlist response.
 */
export function extractBrowsePlaylistPage(node: unknown): {
  videoIds: string[];
  continuationToken: string | null;
} {
  const videoIds = new Set<string>();
  let continuationToken: string | null = null;

  const stack: unknown[] = [node];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        stack.push(cur[i]);
      }
      continue;
    }

    const obj = cur as Record<string, unknown>;
    const playlistItemData = obj['playlistItemData'] as
      | { videoId?: unknown }
      | undefined;
    if (typeof playlistItemData?.videoId === 'string') {
      videoIds.add(playlistItemData.videoId);
    }

    const watchEndpoint = obj['watchEndpoint'] as
      | { videoId?: unknown }
      | undefined;
    if (typeof watchEndpoint?.videoId === 'string') {
      videoIds.add(watchEndpoint.videoId);
    }

    if (!continuationToken) {
      const nextCont = obj['nextContinuationData'] as
        | { continuation?: unknown }
        | undefined;
      if (typeof nextCont?.continuation === 'string') {
        continuationToken = nextCont.continuation;
      }
      const contCmd = obj['continuationCommand'] as
        | { token?: unknown }
        | undefined;
      if (!continuationToken && typeof contCmd?.token === 'string') {
        continuationToken = contCmd.token;
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }

  return { videoIds: Array.from(videoIds), continuationToken };
}

/**
 * Hydrates the full list of videoIds belonging to a playlist via same-origin
 * `/youtubei/v1/browse` (including `LM` Liked Music via `VLLM`, bounded to
 * `maxPages` continuations) for both full-playlist True Shuffle sampling and
 * recommendation deduplication.
 */
export async function fetchPlaylistVideoIds(
  playlistId: string,
  maxPages: number = 12
): Promise<string[]> {
  if (!playlistId || playlistId.startsWith('RDAM')) {
    return [];
  }

  const allIds = new Set<string>();
  const browseId = playlistId.startsWith('VL')
    ? playlistId
    : `VL${playlistId}`;

  let continuation: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    try {
      const body: Record<string, unknown> = continuation
        ? { continuation }
        : { browseId };
      const data = await postInnertube<unknown>('browse', body);
      const parsed = extractBrowsePlaylistPage(data);
      for (const id of parsed.videoIds) {
        allIds.add(id);
      }
      if (!parsed.continuationToken) break;
      continuation = parsed.continuationToken;
    } catch {
      break;
    }
  }

  return Array.from(allIds);
}

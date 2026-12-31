import {
  HISTORY_STORAGE_KEY,
  PREFS_STORAGE_KEY,
  SHUFFLE_MEMORY_STORAGE_KEY,
  SettingsStore,
  createChromeStorageBackend,
} from '../core/storage';
import {
  BRIDGE_CHANNEL,
  type ContentToPageMessage,
  type PageToContentMessage,
  type RuntimeStatus,
  type SmartShuffleSettings,
} from '../core/types';

const settingsStore = new SettingsStore(createChromeStorageBackend());
let latestStatus: RuntimeStatus | null = null;

function postToPage(msg: ContentToPageMessage): void {
  window.postMessage(msg, window.location.origin);
}

async function syncSettingsToPage(): Promise<SmartShuffleSettings> {
  const settings = await settingsStore.load();
  postToPage({
    channel: BRIDGE_CHANNEL,
    source: 'content',
    type: 'SETTINGS_SYNC',
    settings,
  });
  return settings;
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) {
    return;
  }
  const msg = event.data as PageToContentMessage | null;
  if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.source !== 'page') {
    return;
  }

  if (msg.type === 'REQUEST_SETTINGS') {
    void syncSettingsToPage();
    return;
  }

  if (msg.type === 'UPDATE_SETTINGS') {
    void settingsStore.patch(msg.patch).then((updated) => {
      postToPage({
        channel: BRIDGE_CHANNEL,
        source: 'content',
        type: 'SETTINGS_SYNC',
        settings: updated,
      });
    });
    return;
  }

  if (msg.type === 'RECORD_RECOMMENDATIONS') {
    void settingsStore.recordRecommendations(msg.videoIds);
    return;
  }

  if (msg.type === 'RECORD_PLAYLIST_START') {
    void settingsStore.recordPlaylistStarts(msg.playlistKey, msg.videoIds);
    return;
  }

  if (msg.type === 'STATUS_UPDATE') {
    latestStatus = msg.status;
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (
    !changes[PREFS_STORAGE_KEY] &&
    !changes[HISTORY_STORAGE_KEY] &&
    !changes[SHUFFLE_MEMORY_STORAGE_KEY]
  ) {
    return;
  }
  void syncSettingsToPage();
});

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (!request || typeof request !== 'object') return false;

  if (request.type === 'GET_STATUS') {
    postToPage({
      channel: BRIDGE_CHANNEL,
      source: 'content',
      type: 'REQUEST_STATUS',
    });
    if (latestStatus) {
      sendResponse({ ok: true, status: latestStatus });
      return false;
    }
    window.setTimeout(() => {
      sendResponse({ ok: true, status: latestStatus });
    }, 120);
    return true;
  }

  if (request.type === 'CLEAR_HISTORY') {
    void settingsStore.clearHistory().then((updated) => {
      postToPage({
        channel: BRIDGE_CHANNEL,
        source: 'content',
        type: 'CLEAR_HISTORY',
      });
      postToPage({
        channel: BRIDGE_CHANNEL,
        source: 'content',
        type: 'SETTINGS_SYNC',
        settings: updated,
      });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (request.type === 'RESHUFFLE_NOW') {
    postToPage({
      channel: BRIDGE_CHANNEL,
      source: 'content',
      type: 'RESHUFFLE_NOW',
    });
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

void syncSettingsToPage();

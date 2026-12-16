import { getMessages } from '../core/i18n';
import {
  SettingsStore,
  clampFadeDuration,
  clampInterval,
  createChromeStorageBackend,
} from '../core/storage';
import {
  MAX_INTERVAL,
  MIN_INTERVAL,
  type LanguageSetting,
  type RuntimeStatus,
  type SmartShuffleSettings,
} from '../core/types';

const settingsStore = new SettingsStore(createChromeStorageBackend());

const els = {
  appName: document.getElementById('app-name') as HTMLElement,
  tagline: document.getElementById('app-tagline') as HTMLElement,
  toggleLabel: document.getElementById('toggle-label') as HTMLElement,
  toggleStateText: document.getElementById('toggle-state-text') as HTMLElement,
  enabledToggle: document.getElementById('enabled-toggle') as HTMLInputElement,
  intervalLabel: document.getElementById('interval-label') as HTMLElement,
  intervalPill: document.getElementById('interval-pill') as HTMLElement,
  intervalDesc: document.getElementById('interval-desc') as HTMLElement,
  intervalDec: document.getElementById('interval-dec') as HTMLButtonElement,
  intervalInc: document.getElementById('interval-inc') as HTMLButtonElement,
  presetBtns: Array.from(
    document.querySelectorAll<HTMLButtonElement>('.preset-btn[data-interval]')
  ),
  fadeLabel: document.getElementById('fade-label') as HTMLElement,
  fadeDesc: document.getElementById('fade-desc') as HTMLElement,
  fadeToggle: document.getElementById('fade-toggle') as HTMLInputElement,
  fadePresetBtns: Array.from(
    document.querySelectorAll<HTMLButtonElement>('.fade-preset-btn')
  ),
  languageLabel: document.getElementById('language-label') as HTMLElement,
  languageSelect: document.getElementById(
    'language-select'
  ) as HTMLSelectElement,
  langOptAuto: document.getElementById('lang-opt-auto') as HTMLOptionElement,
  langOptEn: document.getElementById('lang-opt-en') as HTMLOptionElement,
  langOptZh: document.getElementById('lang-opt-zh') as HTMLOptionElement,
  statusHeading: document.getElementById('status-heading') as HTMLElement,
  statusDot: document.getElementById('status-dot') as HTMLElement,
  statusText: document.getElementById('status-text') as HTMLElement,
  historyCount: document.getElementById('history-count') as HTMLElement,
  reshuffleBtn: document.getElementById('reshuffle-btn') as HTMLButtonElement,
  clearHistoryBtn: document.getElementById(
    'clear-history-btn'
  ) as HTMLButtonElement,
  privacyNote: document.getElementById('privacy-note') as HTMLElement,
};

let currentSettings: SmartShuffleSettings;
let currentStatus: RuntimeStatus | null = null;
let hasYtmTab = false;
let tabReachable = false;

function render(): void {
  const msg = getMessages(currentSettings.language);
  els.appName.textContent = msg.appName;
  els.tagline.textContent = msg.tagline;
  els.toggleLabel.textContent = msg.toggleLabel;
  els.toggleStateText.textContent = currentSettings.enabled
    ? msg.smartShuffleOn
    : msg.smartShuffleOff;
  els.enabledToggle.checked = currentSettings.enabled;

  els.intervalLabel.textContent = msg.intervalLabel;
  els.intervalPill.textContent = `${currentSettings.interval} : 1`;
  els.intervalDesc.textContent = msg.intervalDesc(currentSettings.interval);
  els.intervalDec.disabled = currentSettings.interval <= MIN_INTERVAL;
  els.intervalInc.disabled = currentSettings.interval >= MAX_INTERVAL;

  els.presetBtns.forEach((btn) => {
    const val = Number(btn.dataset.interval);
    btn.classList.toggle('active', val === currentSettings.interval);
  });

  els.fadeLabel.textContent = msg.fadeLabel;
  els.fadeDesc.textContent = msg.fadeDesc(
    currentSettings.fadeDurationSec,
    currentSettings.fadeEnabled
  );
  els.fadeToggle.checked = currentSettings.fadeEnabled;
  els.fadePresetBtns.forEach((btn) => {
    const val = Number(btn.dataset.fade);
    btn.classList.toggle(
      'active',
      currentSettings.fadeEnabled && val === currentSettings.fadeDurationSec
    );
    btn.disabled = !currentSettings.fadeEnabled;
  });

  els.languageLabel.textContent = msg.languageLabel;
  els.langOptAuto.textContent = msg.languageAuto;
  els.langOptEn.textContent = msg.languageEn;
  els.langOptZh.textContent = msg.languageZh;
  els.languageSelect.value = currentSettings.language;

  els.statusHeading.textContent = msg.statusHeading;
  els.statusDot.classList.remove('active', 'degraded');

  if (!hasYtmTab) {
    els.statusText.textContent = msg.statusNoTab;
  } else if (!tabReachable) {
    els.statusDot.classList.add('degraded');
    els.statusText.textContent = msg.statusNeedsRefresh;
  } else if (!currentStatus || currentStatus.health === 'idle') {
    els.statusText.textContent = msg.statusIdle;
  } else if (currentStatus.health === 'active') {
    els.statusDot.classList.add('active');
    els.statusText.textContent = msg.statusActive(
      currentStatus.insertedInQueueCount
    );
  } else if (currentStatus.health === 'degraded-no-candidates') {
    els.statusDot.classList.add('degraded');
    els.statusText.textContent = msg.statusDegradedNoCandidates;
  } else {
    els.statusDot.classList.add('degraded');
    els.statusText.textContent = msg.statusDegradedError;
  }

  els.historyCount.textContent = msg.historyCount(
    currentSettings.recentRecommendations.length
  );
  els.reshuffleBtn.textContent = msg.reshuffleBtn;
  els.reshuffleBtn.disabled = !currentSettings.enabled || !tabReachable;
  els.clearHistoryBtn.textContent = msg.clearHistoryBtn;
  els.privacyNote.textContent = msg.privacyNote;
}

async function queryYtmTabStatus(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({
      url: 'https://music.youtube.com/*',
    });
    const target = tabs.find((t) => t.active) ?? tabs[0];
    if (!target?.id) {
      hasYtmTab = false;
      tabReachable = false;
      currentStatus = null;
      return;
    }
    hasYtmTab = true;
    const response = (await chrome.tabs.sendMessage(target.id, {
      type: 'GET_STATUS',
    })) as { ok?: boolean; status?: RuntimeStatus | null } | undefined;
    tabReachable = Boolean(response?.ok);
    currentStatus = response?.status ?? null;
  } catch {
    tabReachable = false;
    currentStatus = null;
  }
}

async function updateInterval(next: number): Promise<void> {
  currentSettings = await settingsStore.patch({
    interval: clampInterval(next),
  });
  render();
}

async function init(): Promise<void> {
  currentSettings = await settingsStore.load();
  await queryYtmTabStatus();
  render();

  els.enabledToggle.addEventListener('change', async () => {
    currentSettings = await settingsStore.patch({
      enabled: els.enabledToggle.checked,
    });
    render();
    window.setTimeout(async () => {
      await queryYtmTabStatus();
      render();
    }, 600);
  });

  els.intervalDec.addEventListener('click', () => {
    void updateInterval(currentSettings.interval - 1);
  });

  els.intervalInc.addEventListener('click', () => {
    void updateInterval(currentSettings.interval + 1);
  });

  els.presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      void updateInterval(Number(btn.dataset.interval));
    });
  });

  els.fadeToggle.addEventListener('change', async () => {
    currentSettings = await settingsStore.patch({
      fadeEnabled: els.fadeToggle.checked,
    });
    render();
  });

  els.fadePresetBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentSettings = await settingsStore.patch({
        fadeDurationSec: clampFadeDuration(Number(btn.dataset.fade)),
      });
      render();
    });
  });

  els.languageSelect.addEventListener('change', async () => {
    const lang = els.languageSelect.value as LanguageSetting;
    currentSettings = await settingsStore.patch({ language: lang });
    render();
  });

  els.reshuffleBtn.addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({
        url: 'https://music.youtube.com/*',
      });
      const target = tabs.find((t) => t.active) ?? tabs[0];
      if (target?.id) {
        await chrome.tabs.sendMessage(target.id, { type: 'RESHUFFLE_NOW' });
      }
    } catch {
      // Ignore tab messaging errors
    }
    window.setTimeout(async () => {
      await queryYtmTabStatus();
      render();
    }, 600);
  });

  els.clearHistoryBtn.addEventListener('click', async () => {
    currentSettings = await settingsStore.clearHistory();
    try {
      const tabs = await chrome.tabs.query({
        url: 'https://music.youtube.com/*',
      });
      await Promise.all(
        tabs
          .filter((t): t is chrome.tabs.Tab & { id: number } =>
            Boolean(t.id)
          )
          .map((t) =>
            chrome.tabs
              .sendMessage(t.id, { type: 'CLEAR_HISTORY' })
              .catch(() => undefined)
          )
      );
    } catch {
      // Ignore tab messaging errors if no tab is active
    }
    render();
  });
}

void init();

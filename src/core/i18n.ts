import type { LanguageSetting, ResolvedLanguage } from './types';

export interface Messages {
  appName: string;
  tagline: string;
  smartShuffleOn: string;
  smartShuffleOff: string;
  toggleLabel: string;
  modeLabel: string;
  modeSequential: string;
  modeShuffle: string;
  modeSmartShuffle: string;
  intervalLabel: string;
  intervalDesc: (n: number) => string;
  fadeLabel: string;
  fadeDesc: (sec: number, enabled: boolean) => string;
  languageLabel: string;
  languageAuto: string;
  languageEn: string;
  languageZh: string;
  recommendedBadge: string;
  recommendedTooltip: string;
  statusHeading: string;
  statusNoTab: string;
  statusNeedsRefresh: string;
  statusIdle: string;
  statusActive: (insertedCount: number) => string;
  statusDegradedNoCandidates: string;
  statusDegradedError: string;
  clearHistoryBtn: string;
  reshuffleBtn: string;
  historyCleared: string;
  historyCount: (count: number) => string;
  privacyNote: string;
  buttonTooltipEnable: string;
  buttonTooltipDisable: string;
  tooltipCycleToShuffle: string;
  tooltipCycleToSmartShuffle: string;
  tooltipCycleToOff: string;
}

const EN_MESSAGES: Messages = {
  appName: 'YTM Smart Shuffle',
  tagline: 'Discover new songs while shuffling your playlists',
  smartShuffleOn: 'Smart Shuffle: On',
  smartShuffleOff: 'Smart Shuffle: Off',
  toggleLabel: 'Smart Shuffle',
  modeLabel: 'Playback Mode',
  modeSequential: 'Sequential',
  modeShuffle: 'Native Shuffle',
  modeSmartShuffle: 'Smart Shuffle',
  intervalLabel: 'Recommendation Frequency',
  intervalDesc: (n) =>
    n === 1
      ? 'Insert 1 recommended song after every playlist song'
      : `Insert 1 recommended song every ${n} playlist songs`,
  fadeLabel: 'Smooth Fade',
  fadeDesc: (sec, enabled) =>
    enabled
      ? `Smooth ${sec}s fade-out & gentle intro fade-in between tracks`
      : 'Audio fade-in / fade-out is off',
  languageLabel: 'Language',
  languageAuto: 'Auto',
  languageEn: 'English',
  languageZh: '简体中文',
  recommendedBadge: 'Smart',
  recommendedTooltip: 'Recommended by YTM Smart Shuffle',
  statusHeading: 'Live Session',
  statusNoTab: 'Open music.youtube.com to use Smart Shuffle',
  statusNeedsRefresh: 'Refresh your YouTube Music tab (F5) to activate',
  statusIdle: 'Ready — start playing a playlist',
  statusActive: (c) => `Active — ${c} recommended ${c === 1 ? 'track' : 'tracks'} queued`,
  statusDegradedNoCandidates: 'No new recommendations available — playing native shuffle',
  statusDegradedError: 'Recommendation fetch failed — playing native shuffle',
  clearHistoryBtn: 'Clear Recent History',
  reshuffleBtn: 'Reshuffle Queue',
  historyCleared: 'Recent recommendation history cleared',
  historyCount: (c) => `${c} recent ${c === 1 ? 'track' : 'tracks'} tracked locally`,
  privacyNote: 'Local only. Never modifies your playlists or uploads data.',
  buttonTooltipEnable: 'Enable Smart Shuffle (mix in YouTube Music recommendations)',
  buttonTooltipDisable: 'Disable Smart Shuffle (remove unplayed recommendations)',
  tooltipCycleToShuffle: 'Shuffle (click again for Smart Shuffle)',
  tooltipCycleToSmartShuffle: 'Shuffle: On — click for Smart Shuffle',
  tooltipCycleToOff: 'Smart Shuffle: On — click to turn off',
};

const ZH_MESSAGES: Messages = {
  appName: 'YTM Smart Shuffle',
  tagline: '随机播放歌单时自动穿插个性化推荐新歌',
  smartShuffleOn: '智能随机：已开启',
  smartShuffleOff: '智能随机：已关闭',
  toggleLabel: '智能随机播放',
  modeLabel: '播放模式',
  modeSequential: '顺序播放',
  modeShuffle: '原生随机',
  modeSmartShuffle: '智能随机',
  intervalLabel: '推荐插入频率',
  intervalDesc: (n) => `每播放 ${n} 首原歌单歌曲，穿插 1 首推荐歌曲`,
  fadeLabel: '平滑淡入淡出',
  fadeDesc: (sec, enabled) =>
    enabled
      ? `歌曲结尾 ${sec} 秒平滑淡出、下首柔和淡入，消除切歌硬切感`
      : '淡入淡出已关闭',
  languageLabel: '界面语言',
  languageAuto: '跟随系统',
  languageEn: 'English',
  languageZh: '简体中文',
  recommendedBadge: '推荐',
  recommendedTooltip: '由 YTM Smart Shuffle 推荐',
  statusHeading: '当前状态',
  statusNoTab: '请先打开 music.youtube.com',
  statusNeedsRefresh: '请刷新 YouTube Music 页面（F5）以启用插件',
  statusIdle: '就绪 — 播放任意歌单后自动生效',
  statusActive: (c) => `运行中 — 队列已穿插 ${c} 首待播推荐歌曲`,
  statusDegradedNoCandidates: '暂无更多新推荐，已自动降级为普通随机播放',
  statusDegradedError: '获取推荐失败，已自动降级为普通随机播放',
  clearHistoryBtn: '清空近期推荐记录',
  reshuffleBtn: '立即重新洗牌',
  historyCleared: '已清空近期推荐记录',
  historyCount: (c) => `本地已记录 ${c} 首近期推荐歌曲（用于去重）`,
  privacyNote: '仅本地运行，不修改原始歌单，不上传任何播放数据。',
  buttonTooltipEnable: '开启智能随机播放（穿插 YouTube Music 推荐歌曲）',
  buttonTooltipDisable: '关闭智能随机播放（移除尚未播放的推荐歌曲）',
  tooltipCycleToShuffle: '随机播放（再次点击切换至智能随机）',
  tooltipCycleToSmartShuffle: '原生随机已开启 — 再点一次开启智能随机',
  tooltipCycleToOff: '智能随机已开启 — 再点一次关闭随机',
};

export function resolveLanguage(
  setting: LanguageSetting,
  browserLocale?: string
): ResolvedLanguage {
  if (setting === 'en' || setting === 'zh-CN') {
    return setting;
  }
  const locale = (
    browserLocale ??
    (typeof navigator !== 'undefined' ? navigator.language : 'en')
  ).toLowerCase();
  return locale.startsWith('zh') ? 'zh-CN' : 'en';
}

export function getMessages(
  setting: LanguageSetting,
  browserLocale?: string
): Messages {
  return resolveLanguage(setting, browserLocale) === 'zh-CN'
    ? ZH_MESSAGES
    : EN_MESSAGES;
}

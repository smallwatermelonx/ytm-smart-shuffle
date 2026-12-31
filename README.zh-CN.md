# YTM Smart Shuffle

[English](./README.md) | [简体中文](./README.zh-CN.md)

**为 YouTube Music 提供 Spotify 级真随机 + 智能推荐穿插体验（True Smart Shuffle）** —— 彻底解决原生假随机与首曲固定问题，在全歌单真随机播放的同时自动穿插个性化推荐新歌，不修改原始歌单与收藏。

> **当前版本：** `v0.3.0` —— Spotify 级真随机引擎（突破首屏 25 首限制的全歌单无放回牌堆采样、同歌手防连撞、跨会话首曲防重复记忆、先增后删原子队列替换及平滑切歌淡入淡出）。

## 核心体验

当你在 YouTube Music 开启智能随机并点击任意歌单的「播放」或「随机播放」时，YTM Smart Shuffle 会对**完整歌单**执行真随机洗牌（突破网页端初始仅加载前 25 首的限制），每次从真正的随机首曲开播，自动打散同一歌手的连续扎堆曲目，并按设定间隔（默认 `3:1`）在临时队列中动态穿插 YouTube Music 推荐新歌：

```text
全歌单真随机队列：  M → C → K → B → H → E
智能随机穿插队列：  M → C → K → R1 → B → H → E → R2
                                ^^                ^^
                                推荐歌曲
```

- **Spotify 级真随机体验：** 采用 Web Crypto（`crypto.getRandomValues`）无偏洗牌、全歌单 `/browse` 无放回牌堆抽样（覆盖第 26～1200+ 首）、同歌手反聚簇打散，以及跨会话起始曲去重记忆，彻底告别“每次点开永远第 1 首、第 2 首固定不变”。
- **不修改原歌单：** 仅操作临时播放队列，绝不修改你的歌单、收藏或点赞状态。
- **复用原生推荐：** 优先使用 YouTube Music 原生歌单电台（`RDAMPL`），在喜欢的音乐（`LM`）或私有歌单下自动降级至代表曲目单曲电台（`RDAMVM`），无需外部服务器。
- **本地隐私优先：** 权限严格限定于 `https://music.youtube.com/*` 与 `chrome.storage.local`，不提取凭据、不上传任何数据。
- **轻量开源：** 纯 TypeScript 编写的 Chrome Manifest V3 扩展，MIT 许可证。

## 功能列表（`v0.3.0`）

| 功能 | 状态 |
| --- | --- |
| 原生随机按钮三态无缝接管（顺序 → 普通随机 → 智能真随机） | 已实现并验证 |
| Spotify 级全歌单真随机（Web Crypto + 同歌手防连撞 + 突破 25 首牌堆混洗） | 已实现并验证 |
| 全入口随机首曲开播（覆盖歌单页胶囊按钮、三点菜单随机播放、侧栏及卡片播放） | 已实现并验证 |
| 推荐歌曲插入频率配置（1–10 首，默认 `3:1`）+ 弹窗一键立即重排队列 | 已实现并验证 |
| 推荐歌曲独立视觉标识（`✦ 推荐` / `✦ Smart`） | 已实现并验证 |
| 切歌平滑淡入淡出过渡（1–8 秒可调） | 已实现并验证 |
| 推荐歌曲去重、完整原歌单过滤与 7 天近期记录过滤 | 已实现并验证 |
| 关闭智能随机后仅清理未播放推荐歌曲并无中断恢复 | 已实现并验证 |
| 英文 / 简体中文双语界面 + 深浅色主题自适应 | 已实现并验证 |

## 本地构建与更新（Chrome 开发者模式）

### 环境要求
- Node.js 18+ 与 npm
- Google Chrome（或 Chromium 内核浏览器）

### 构建扩展产物
```bash
git clone https://github.com/smallwatermelonx/ytm-smart-shuffle.git
cd ytm-smart-shuffle
npm install
npm run build
```

构建完成后，可直接加载的扩展产物位于 `dist/` 目录。

### 加载或更新到 Chrome
1. 打开 Chrome 地址栏访问 `chrome://extensions/` 并开启右上角 **开发者模式**。
2. 首次安装点击 **加载已解压的扩展程序（Load unpacked）** 并选择 `dist/` 目录；若已安装旧版，拉取最新代码执行 `npm run build` 后，在扩展卡片点击 **刷新（⟳）** 并刷新打开的 YouTube Music 页面即可生效。

## 本地验证与测试

```bash
npm run typecheck   # TypeScript 严格类型检查
npm test            # 单元测试 + 合成场景测试
npm run build       # 构建生产环境 MV3 扩展 -> dist/
```

## 已知限制与分发合规说明

- **仅限本地开发者模式自用（`v0.x`）：** 当前实现依赖 YouTube Music Web 端内部队列状态（`ytmusic-app.queue.store`）及同源未公开 Innertube 接口（`/youtubei/v1/next`、`/youtubei/v1/music/get_queue`、`/youtubei/v1/browse`），定位为本地开发者模式个人工具，暂未面向 Chrome Web Store 公开分发。
- 若未来网页端内部结构调整，扩展会自动安全降级，不影响正常播放。

## 项目文档

- [M0 核心技术可行性验证报告](./docs/M0_REPORT.md)
- [架构设计](./docs/ARCHITECTURE.md)
- [研发路线图](./docs/ROADMAP.md)
- [M3 测试与验收报告](./docs/ACCEPTANCE_REPORT.md)
- [开发与协作规范](./AGENTS.md)

## 许可证

[MIT](./LICENSE)

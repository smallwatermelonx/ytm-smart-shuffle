# YTM Smart Shuffle

[English](./README.md) | [简体中文](./README.zh-CN.md)

**为 YouTube Music 提供类似 Spotify Smart Shuffle 的智能随机播放功能** —— 在随机播放自己歌单的同时，自动穿插个性化推荐新歌，不修改原始歌单与收藏。

> **项目状态：** 一期（`v0.1.0`）已完成研发并通过单元测试、合成场景测试及真实浏览器加载验收，待项目所有者最终体验验收后再决定是否发布至 Chrome Web Store。

## 核心体验

当你在 YouTube Music 随机播放歌单时，YTM Smart Shuffle 会按设定的间隔（默认每播放 3 首原歌单歌曲穿插 1 首推荐歌曲），在临时播放队列中动态插入 YouTube Music 推荐的新歌曲：

```text
原始歌单随机队列：  A → D → B → F → C → E
智能随机队列：      A → D → B → R1 → F → C → E → R2
                                ^^                ^^
                                推荐歌曲
```

- **不修改原歌单：** 仅操作临时播放队列，不更改你的歌单、收藏或点赞状态。
- **复用原生推荐：** 优先使用 YouTube Music 原生歌单电台（`RDAMPL`），在收藏歌单（`LM`）或异常时自动降级至代表曲目单曲电台（`RDAMVM`），无需后端或自研推荐模型。
- **本地隐私优先：** 权限严格限定于 `https://music.youtube.com/*` 与 `chrome.storage.local`，不提取凭据、不上传播放记录。
- **轻量开源：** 纯 TypeScript 编写的 Chrome Manifest V3 扩展（构建产物约 45 KB），采用 MIT 许可证。

## 一期功能列表

| 功能 | 状态 |
| --- | --- |
| 原生顺序播放 | 已实现 |
| 原生随机播放 | 已实现 |
| 智能随机播放模式 | 已实现并验收 |
| 推荐歌曲插入频率配置（1–10 首，默认 `3:1`） | 已实现并验收 |
| 推荐歌曲独立视觉标识（`✦ 推荐` / `✦ Smart`） | 已实现并验收 |
| 推荐歌曲去重、原歌单过滤与 7 天近期记录过滤 | 已实现并验收 |
| 关闭智能随机后仅清理未播放的扩展推荐歌曲并无中断恢复 | 已实现并验收 |
| 本地保存用户设置（`chrome.storage.local`） | 已实现并验收 |
| 英文 / 简体中文双语界面 + 深浅色主题自适应 | 已实现并验收 |

## 本地构建与安装（Chrome 开发者模式）

### 环境要求
- Node.js 20+ 与 npm
- Google Chrome（或 Chromium 内核浏览器）

### 构建扩展产物
```bash
git clone https://github.com/smallwatermelonx/ytm-smart-shuffle.git
cd ytm-smart-shuffle
npm install
npm run build
```

构建完成后，可直接加载的扩展产物位于 `dist/` 目录。

### 加载到 Chrome
1. 打开 Chrome 地址栏并访问 `chrome://extensions/`。
2. 开启右上角 **开发者模式（Developer mode）**。
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库的 `dist/` 目录。
4. 打开 [https://music.youtube.com](https://music.youtube.com) 并播放任意歌单即可使用。

## 使用说明

- **播放器内一键切换：** 在 YouTube Music 底部播放器栏的原生“随机播放”按钮旁，点击带星标的智能随机按钮即可开启或关闭。
- **推荐歌曲识别：** 扩展穿插的歌曲在右侧“接下来播放”队列中会显示薄荷绿左侧边条与 `✦ 推荐` / `✦ Smart` 徽标。
- **设置弹窗：** 点击浏览器工具栏扩展图标，可调整推荐穿插频率（默认每 3 首穿插 1 首）、切换中英文界面、查看实时运行状态或清空本地近期推荐去重记录。

## 本地验证与测试

```bash
npm run typecheck   # TypeScript 严格类型检查
npm test            # 单元测试（19 项）+ 合成场景测试（4 组）
npm run build       # 构建生产环境 MV3 扩展 -> dist/
```

详细可行性研究与真实浏览器验收证据请参见 [docs/M0_REPORT.md](./docs/M0_REPORT.md) 与 [docs/ACCEPTANCE_REPORT.md](./docs/ACCEPTANCE_REPORT.md)。

## 已知限制与分发合规说明

- **仅限本地开发者模式自用（v0.1.x）：** 当前实现依赖 YouTube Music Web 端内部队列状态（`ytmusic-app.queue.store`）以及未公开的同源 Innertube 接口（`/youtubei/v1/next`、`/youtubei/v1/music/get_queue`、`/youtubei/v1/browse`）。鉴于 YouTube 开发者政策对未经许可使用未文档化接口存在明确限制，**v0.1.x 现阶段定位为本地 Chrome 开发者模式体验与个人工具，尚未满足 Chrome Web Store 公开上架合规条件**（将在 v1.0.0 阶段单独评估合规与发布方案）。
- 若未来网页端内部结构调整，扩展会自动降级，不影响正常播放。
- 已同时兼容 `ytmusic-player-bar` 与新版 `ytmusic-miniplayer` 两种底栏形态，但后续新的 A/B 实验可能需要同步更新锚点选择器。
- 对于「喜欢的音乐（`LM`）」或私有歌单，当歌单电台（`RDAMPL`）不可用时，会自动降级使用队列代表曲目的单曲电台（`RDAMVM`）获取推荐。

## 一期明确排除

- 自研音乐推荐模型或 AI 音乐分析
- 云端账号与跨设备数据同步
- 完整独立播放器或歌单迁移工具
- 广告屏蔽及会员限制绕过
- 移动端客户端与 Chrome Web Store 自动发布

## 项目文档

- [M0 核心技术可行性验证报告](./docs/M0_REPORT.md)
- [架构设计](./docs/ARCHITECTURE.md)
- [研发路线图](./docs/ROADMAP.md)
- [M3 测试与验收报告](./docs/ACCEPTANCE_REPORT.md)
- [开发与协作规范](./AGENTS.md)

## 许可证

[MIT](./LICENSE)

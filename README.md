# 晨昏线 · 24 小时新闻简报

一个完全运行在 **GitHub Pages + GitHub Actions** 上的国内新闻简报。每 2 小时自动抓取公开 RSS，只保留最近 7 天，生成安静的卡片式阅读页。无需服务器、数据库或 API Key。

线上地址：<https://hai1995.github.io/look-news/>

## 特性

- **全自动**：Actions 定时采集、入库、清理并发布，无需人工干预。
- **错峰采集**：中国法定工作日 `09:00–18:00` 每 30 分钟更新一次，其余时间（含节假日）每 2 小时更新一次；每轮带 0–8 分钟随机延迟，避开整点高峰。
- **合规抓取**：请求前检查 `robots.txt`，遵守 `Crawl-delay`，默认间隔 1.2 秒。
- **只存摘要**：保存标题、短摘要和原文链接，不抓取正文、不绕过付费墙。
- **稳定 ID**：文章使用 canonical URL 的 SHA-1 前 12 位作为 ID，便于去重、更新和已读维护。
- **更新检测**：标题或摘要变化时写入 `updatedAt`，前端显示「有更新」。
- **失效检测**：文章从信息源消失 36 小时后，限量发起 HEAD 请求，404/410 标记为已删除。
- **7 天窗口**：自动清理过时内容，移除信息源后其历史条目也会同步清除。
- **中文优先**：只保留中文标题的文章，过滤英文条目。
- **阅读体验**：分类、搜索、只看未读、深色模式、响应式布局；已读状态仅保存在浏览器 `localStorage`。

## 当前信息源

| 栏目 | 信息源 |
| --- | --- |
| 科技 | 爱范儿、少数派、Solidot、IT之家、雷锋网、极客公园 |
| 商业 | 界面新闻、钛媒体、中新财经、虎嗅 |
| 社会 | 中新社会、中新教育、中新体育、新浪新闻、澎湃新闻 |
| 健康 | 中新健康 |
| 文化 | 中新文化、机核、知乎日报 |
| 热搜 | 微博热搜、百度热搜、抖音热搜、今日头条热榜 |
| 娱乐 | 哔哩哔哩热搜 |

## 运行机制

```text
GitHub Actions (cron)
        │
        ▼
scripts/collect.mjs
  ├─ 检查 robots.txt / 限速
  ├─ 解析 RSS / Atom
  ├─ 去重、更新检测、失效检测
  ├─ 清理 7 天前内容与非中文条目
  └─ 写入 data/news.json
        │
        ├─ 提交数据到 main
        │
        ▼
构建 .site → 上传 Pages Artifact → 发布
```

工作流文件：[update-news.yml](.github/workflows/update-news.yml)

```yaml
schedule:
  - cron: '12 */2 * * *'          # 2 小时基础档（偶数小时 :12）
  - cron: '42 1-9 * * *'          # 工作时间 :42
  - cron: '12 1,3,5,7,9 * * *'    # 工作时间奇数小时 :12
```

GitHub cron 使用 UTC，以上对应北京时间的 `:12` / `:42`。`scripts/should-run.mjs` 会读取 `holiday-cn` 的法定节假日与调休数据：

- 工作日 `09:00–18:00`：每 30 分钟执行一次。
- 其余时间与节假日：只执行 2 小时基础档。
- 节假日数据获取失败时，退回按周一至周五判断。

工作流在实际采集前会随机等待 0–8 分钟，避开整点高峰；GitHub 实际触发本身也可能延迟数分钟。

## 采集规则

- 只读取公开 RSS/Atom，不抓取文章正文。
- 每次请求前解析并遵守目标站点的 `robots.txt`；被禁止时跳过该源。
- 同一域名请求间隔取 `requestDelayMs` 与站点 `Crawl-delay` 的较大值。
- User-Agent：`ChenhunNewsBot/1.0 (+站点地址; RSS reader; respects robots.txt)`。
- 摘要来自 RSS 描述，经清洗、解码和截断（约 170 字），不做二次创作。
- 失效检测每轮最多 10 条，每条 24 小时内最多检查一次。

## 本地开发

要求 Node.js 20 及以上。

```bash
npm install
npm run collect     # 抓取并更新 data/news.json
npm run serve       # 需要 Python 3；默认 http://localhost:4173
```

`npm run serve` 使用 `python3 -m http.server`。如果没有 Python，也可以用任意静态服务器托管仓库根目录。页面只依赖同源的 `data/news.json`。

## 部署到 GitHub Pages

1. 将仓库推送到 GitHub 的 `main` 分支。
2. 打开 **Settings → Pages → Build and deployment**，把 Source 设为 **GitHub Actions**。
3. 打开 **Settings → Actions → General → Workflow permissions**，选择 **Read and write permissions**。
4. 进入 **Actions → 新闻同步与发布 → Run workflow**，手动运行一次。
5. 等待部署完成，访问 `https://<用户名>.github.io/<仓库名>/`。

注意事项：

- 工作流需要向 `main` 提交数据。如果启用了分支保护，请允许 GitHub Actions 写入，或改用 Personal Access Token。
- 公开仓库的定时工作流若长期无活动可能被 GitHub 暂停，在 Actions 页面重新启用即可。
- 定时任务可能延迟，页面页脚会显示预计的下一次更新时间。

## 配置信息源

编辑 [config/feeds.json](config/feeds.json)：

```json
{
  "windowDays": 7,
  "maxItems": 600,
  "categoryMaxItems": {
    "科技": 600,
    "商业": 600,
    "社会": 600,
    "健康": 600,
    "文化": 600,
    "热搜": 600,
    "娱乐": 600
  },
  "requestDelayMs": 1200,
  "maxDeletionChecks": 10,
  "feeds": [
    {
      "id": "ifanr",
      "name": "爱范儿",
      "category": "科技",
      "url": "https://www.ifanr.com/feed"
    }
  ]
}
```

- `id` 用于标识信息源，保持稳定；修改 `id` 会视为新源，旧条目会在清理阶段被移除。
- 默认按 RSS/Atom 解析；`type: "json"` 表示 JSON 数据源，需用 `parser` 指定解析器（`sina`、`bilibiliHot`、`douyinHot`、`toutiaoHot`）。
- `maxItems` 是所有未单独配置栏目的合计上限；`categoryMaxItems` 可为指定栏目设置独立上限，当前各栏目各 600 条，总量最高 4200 条。
- 页面采用分批渲染，首屏仅渲染前 60 条，点击「加载更多」再继续追加，避免数据量增大后卡顿。
- 没有发布时间的榜单类信息源可设置 `useFetchTime: true`，以首次抓取时间作为发布时间。
- `category` 需要与前端栏目一致。新增栏目时，同时修改 [app.js](assets/app.js) 中的 `CATEGORIES` 与 [styles.css](assets/styles.css) 中的 `--cat-*` 配色。
- 移除某个源后无需手动改数据：下一轮采集会把它从 `data/news.json` 中清理掉。
- 新增源前请确认其 RSS 地址可用，并检查站点条款与 `robots.txt`。

## 数据结构

[data/news.json](data/news.json) 由采集脚本生成，页面只读该文件。

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-09T06:28:38.494Z",
  "windowDays": 7,
  "counts": { "total": 447, "added": 104, "updated": 9, "deleted": 0, "pruned": 0 },
  "feeds": { "total": 15, "ok": 15, "failed": [] },
  "sources": [],
  "items": []
}
```

单条内容的主要字段：

| 字段 | 说明 |
| --- | --- |
| `id` | canonical URL 哈希，稳定标识 |
| `title` / `summary` | 清洗后的标题与摘要 |
| `url` | 原文链接（已移除跟踪参数） |
| `source` / `sourceId` | 展示名称与信息源标识 |
| `category` | 栏目 |
| `publishedAt` | 发布时间 |
| `firstSeenAt` | 首次采集时间 |
| `missingSince` | 从信息源消失的起点，用于失效检测 |
| `updatedAt` / `revisions` | 最近更新时间与修订次数 |
| `contentHash` | 标题 + 摘要的指纹 |
| `deleted` / `deletedAt` | 原文失效标记 |
| `lastCheckedAt` | 最近一次失效检查时间 |

浏览器已读记录使用 `localStorage` 键 `chenhun.read.v1`：

```json
{
  "文章ID": { "h": "内容指纹", "t": "阅读时间" }
}
```

内容指纹变化后，该文章会重新显示为未读，并出现「有更新」提示。记录不会上传，也不会跨设备同步。

## 文件结构

```text
.
├─ .github/workflows/update-news.yml  # 定时采集与 Pages 发布
├─ assets/
│  ├─ app.js                          # 前端渲染、筛选、已读状态
│  └─ styles.css                      # 编辑风格与响应式样式
├─ config/feeds.json                  # 信息源、7 天窗口、限速配置
├─ data/news.json                     # 自动生成的新闻数据
├─ scripts/collect.mjs                # RSS 采集、robots、更新/失效检测
├─ index.html                         # 静态页面
├─ package.json
└─ package-lock.json
```

## 已知限制

- 更新检测基于 RSS 中的标题与摘要；如果原文只改了正文，RSS 未变化，则无法感知。
- 失效检测只能识别 404/410；软 404、付费墙或防爬拦截不会被判定为删除。
- 定时任务依赖 GitHub Actions，可能延迟或被暂停，不适合对时间精度要求极高的场景。
- 已读状态保存在本地浏览器，换设备或清理浏览器数据后不会保留。
- 页面是纯静态站点，搜索只在已加载的数据中进行。

## 合规与版权

- 本项目只读取公开发布的 RSS/Atom 摘要，不复制全文，不绕过登录、付费墙或反爬限制。
- 所有新闻标题、摘要与图片版权归原作者及发布媒体所有，页面均保留原文链接。
- 如某个信息源不希望被收录，请将其从 `config/feeds.json` 中移除；下一轮运行会自动清理相关条目。

## License

仓库内的代码可自由参考与修改；新闻内容版权归原媒体所有。

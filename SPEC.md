# GitHub 仓库流量归档 + 可视化看板 — 构建规格 (Build Spec)

> **这是什么 / What this file is**
> 一份**给未来的 Claude CLI 编码会话**读取并据此从零构建项目的完整规格书。
> 用户会在 VS Code 打开本文件夹，让 Claude CLI 读这个 `SPEC.md` 开始动手。
> 所有 API 端点、token 权限、速率限制、合并算法等技术细节均已**联网核实**（见 [§15 References](#15-参考来源-references)）。
>
> **本项目要做成一个通用的开源工具**：不写死任何用户名/仓库名，任何人 "Use this template" → 填自己的 PAT → 开启 Pages，就能自动扫描并展示**自己账号下所有仓库**的流量。所有关键决策已在本文档中**定稿**（见 [§13](#13-已定稿的配置默认-resolved-config)），可直接开工。

---

## 目录

1. [项目目标 (Goals)](#1-项目目标-goals)
2. [背景：为什么要做这个](#2-背景为什么要做这个-background)
3. [需求与非需求](#3-需求与非需求)
4. [已核实的关键技术事实](#4-已核实的关键技术事实-verified-facts)
5. [总体架构与数据流](#5-总体架构与数据流-architecture)
6. [仓库目录结构](#6-仓库目录结构-folder-layout)
7. [配置文件 config.json](#7-配置文件-configjson)
8. [数据格式与合并规则](#8-数据格式与合并规则-data-format--merge-rule)
9. [前端设计](#9-前端设计-frontend)
10. [认证、密钥与他人上手 (Onboarding)](#10-认证密钥与他人上手-onboarding)
11. [分步构建计划](#11-分步构建计划-build-plan)
12. [已知限制与坑](#12-已知限制与坑-gotchas)
13. [已定稿的配置默认](#13-已定稿的配置默认-resolved-config)
14. [验收标准](#14-验收标准-definition-of-done)
15. [参考来源](#15-参考来源-references)

---

## 1. 项目目标 (Goals)

做一个**独立、可开源、可被他人复用**的 GitHub 仓库工具，它能：

1. **自动发现**"提供 PAT 的那个用户"作为 **owner / collaborator / 组织成员**能访问、且**有 push 权限**、且**为公开**的所有仓库。
   - 不写死任何用户名/仓库名 —— 靠 `/user/repos`（按 token 归属用户返回）实现通用。
   - 无 push 权限（拿不到 traffic）或私有的仓库**自动跳过**。
2. **每日 cron 抓取并累计归档**每个仓库的流量，突破 GitHub 只保留 14 天的限制：
   - `git clone` 总数 (`clones.count`)、独立 cloner (`clones.uniques`)
   - views 总数 (`views.count`)、独立 visitors (`views.uniques`)
3. **发布 GitHub Pages 网页**，用**折线图**展示各指标随时间变化，且支持：
   - **从某具体日期到某具体日期**的区间选择 (From / To)。
   - 选择单个 / 多个仓库，以及**所有仓库汇总 (aggregate)**。
4. **可被他人复用**：别人 "Use this template" 生成自己的副本，填入自己的 `TRAFFIC_TOKEN`、开启 Pages（可选改 `config.json`），即可扫描并展示**他们自己**的仓库——无需改任何代码。

---

## 2. 背景：为什么要做这个 (Background)

源于一段调研对话，核心结论（"为什么必须自建归档"）：

| 数据 | 是否公开 | 谁能看到 | 历史保留 |
|------|---------|---------|---------|
| ⭐ Star / 🍴 Fork / 👁 Watch 数 | ✅ 公开 | 所有人 | 永久（当前值） |
| **Clone 次数 / 独立 cloner** | ❌ 私有 | 仅 owner + push 权限者 | **仅最近 14 天** |
| **Views / 独立 visitors** | ❌ 私有 | 仅 owner + push 权限者 | **仅最近 14 天** |

- 别人 clone/浏览你的 repo，**公众看不到次数**；只有你（Insights → Traffic）能看，且只有 14 天。
- GitHub **原生没有**"从创建至今的累计流量"，也**无法补录**过去数据。
- 唯一办法：**每天调 Traffic API，把 14 天窗口 merge 进长期历史文件**，越攒越全。
- **数据只能从归档脚本第一次运行那天起累积**，之前的找不回 —— **越早部署越好。**

> Watch = 订阅通知（收到该仓库更新推送），不同于 Star（仅收藏、不推送）。仅术语澄清，与本项目无直接关系。

---

## 3. 需求与非需求

### 3.1 必须有 (Must have)
- **通用**：零写死用户名/仓库名，扫描"PAT 归属用户"的仓库；他人复用只需换 secret + 可选改 `config.json`。
- 自动发现 owner + collaborator + 组织成员（有 push 权限、**公开**）的仓库；其余自动跳过。
- 每日归档 clones/views 的 total 与 uniques，累计成长期历史。
- 静态网页折线图 + **From/To 日期区间** + 多仓库选择 + 汇总。
- 全部托管在**同一个** GitHub 仓库，靠 GitHub Actions 免费自动化，**无服务器/数据库**。

### 3.2 明确不做 (Non-goals)
- 不补录 14 天以前的历史（GitHub 不提供）。
- 不做后端服务、不接数据库（纯静态 + Actions）。
- **默认不扫描私有仓库**（保证公开 Pages 零隐私泄露；可通过 `config.json` 显式开启，见 [§7](#7-配置文件-configjson)）。
- 不追求实时（每日一次即可，API 本身按天分桶）。

### 3.3 复用现成工具 vs 自建 —— 结论：自建
调研评估过 `jgehrcke/github-repo-stats`、`astrochun/github-stats-pages`、`repohistory` 等。**结论：自建一个小型采集器，只借用现成工具里"按日期 upsert 合并"这条经过验证的算法。** 理由：
- **没有现成工具能自动发现 owner+collaborator 仓库** —— 这段代码无论如何都得自己写。
- `jgehrcke` 存 CSV 到单独分支、报告是**固定图表、无日期区间选择器**；用它仍要自己写整个前端 + CSV→JSON + 动态 matrix 编排，复杂度更高。
- 真正的采集 + 合并约 150 行，唯一正确性风险（窗口去重）用 [§8 的 upsert 规则](#8-数据格式与合并规则-data-format--merge-rule) 即可解决。

---

## 4. 已核实的关键技术事实 (Verified Facts)

> ⚠️ 均已联网核实（GitHub 官方文档，2026-07）。构建时以此为准，不要凭记忆改动端点/权限。

### 4.1 Traffic API（每个仓库）
- 端点（`https://api.github.com`）：
  - `GET /repos/{owner}/{repo}/traffic/clones`
  - `GET /repos/{owner}/{repo}/traffic/views`
- 参数 `per=day`（默认）。**只返回最近 14 天**；时间戳对齐 UTC 当天 0 点；**0 活动日期被省略**，数组通常 0–15 条。
- **需要对该仓库有 push（写）权限**，否则 **403**。
- 响应（clones 与 views 同形，仅数组键名不同）：
```jsonc
{ "count": 173, "uniques": 128,
  "clones": [ { "timestamp": "2016-10-10T00:00:00Z", "count": 2, "uniques": 1 } ] }
{ "count": 14850, "uniques": 3782,
  "views":  [ { "timestamp": "2016-10-10T00:00:00Z", "count": 440, "uniques": 143 } ] }
```
- 语义：`count` 含重复；`uniques` 每主体计一次。**unique clones 可能 > unique visitors**（clone 不需访问网页）。

### 4.2 仓库枚举 + 过滤（本项目定稿逻辑）
- 用 `GET /user/repos`（**认证用户**，通用性来源），**不要**用 `/users/{username}/repos`（只公开、且无 `permissions`）。
- 参数：`affiliation=owner,collaborator,organization_member`（三种全要）。
- **绝不同时传 `type` 与 `affiliation`/`visibility`** → 会 **422**。
- 分页：`per_page=100`，跟随 `Link: …; rel="next"` 直到无 `next`；**不要依赖 `rel="last"`**。
- 每个 repo 有 `permissions` 布尔组 `{admin, maintain, push, triage, pull}`（累进）。
- **本项目的 keep 判定**（默认值见 [§13](#13-已定稿的配置默认-resolved-config)，均由 `config.json` 驱动）：
  ```js
  keep = repo.permissions.push === true          // traffic 必需（Write/Maintain/Admin 都为 true）
      && (config.include_private ? true : repo.private === false)   // 默认只公开
      && (config.include_archived ? true : repo.archived === false) // 默认含 archived
      && (config.include_forks    ? true : repo.fork     === false) // 默认含 fork
  ```
  - **不要只用 `admin`** 判定 push（会漏掉 Write/Maintain 的 collaborator）。
- 有用字段：`repo.private`、`repo.fork`、`repo.archived`、`repo.visibility`、`repo.id`（重命名追踪）。
- **SSO 坑**：SAML/SSO 组织若 PAT 未授权，其仓库会被**静默省略**；唯一信号是响应头 `X-GitHub-SSO: partial-results; organizations=…` —— **务必检查并打日志警告**，提示用户去 token 设置 "Configure SSO" 授权。

### 4.3 认证（重要）
- **默认推荐：classic PAT，scope = `public_repo`**（因为默认只扫公开仓库；`public_repo` 已足够读公开仓库的 traffic，且**天然无法触碰私有仓库**——对一个别人也会用的开源工具是很好的安全属性）。
  - **仅当** `config.include_private=true` 时，才需要升级到 classic PAT `repo` scope。
  - 若发现某些**公开的** org/collaborator 仓库没被列出，也可升级到 `repo` 兜底。
  - **fine-grained PAT 不适合**：它必须在创建时逐个列出仓库，无法自动覆盖将来新建的仓库——与"自动发现"目标冲突。
- **Actions 自带的 `GITHUB_TOKEN` 读不了 traffic！** traffic 需要 `Administration: read`，而 workflow `permissions:` 块**根本没有 `administration` 键**，调用必返回 `403 "Resource not accessible by integration"`。**必须用 PAT。**

### 4.4 速率限制
- 每 PAT **5,000 请求/小时**；二级限制 **≤100 并发**、**≤900 points/分钟**（每 GET=1，约 15 req/s）。
- 每仓库约 2 个 GET；应**限流**（<15 req/s、<100 并发），尊重 `Retry-After` / `x-ratelimit-*` 头。

---

## 5. 总体架构与数据流 (Architecture)

同一仓库里两个**解耦的** GitHub Actions workflow，都提交到 `main`：

```
┌──────────────────── ARCHIVER（cron，每天 23:00 UTC）────────────────────┐
│ 0. 读 config.json                                                        │
│ 1. GET /user/repos?affiliation=owner,collaborator,organization_member    │
│    &per_page=100 → 跟随 Link rel="next" 取全量；检查 X-GitHub-SSO 头       │
│ 2. 过滤：push===true 且 公开 且(按 config)含/排 archived、fork            │
│ 3. 每个保留 repo：GET /traffic/clones + /traffic/views (per=day)         │
│ 4. 按 date upsert 合并进 data/repos/<owner>__<repo>.json ← 突破 14 天窗口  │
│ 5. 重写 data/index.json（清单）+ data/aggregate.json（汇总）             │
│ 6. git commit + push data/ 到 main                                       │
└───────────────────────────────┬──────────────────────────────────────────┘
                                 │ push 到 main (paths: data/**, 前端文件)
                                 ▼
┌──────────────── DEPLOY PAGES（on push / 手动 dispatch）─────────────────┐
│ configure-pages → upload-pages-artifact(path ".") → deploy-pages (OIDC) │
└───────────────────────────────┬──────────────────────────────────────────┘
                                 ▼
   静态站点：index.html + app.js 加载 config.json + data/index.json → 懒加载
   所选仓库 JSON → Chart.js 画折线；原生 From/To <input type=date> 控 x 轴 min/max。
```

**认证分工：** 归档 workflow 用 secret `TRAFFIC_TOKEN`（classic PAT）读 traffic 并 `contents: write` 提交；部署 workflow 用默认 `GITHUB_TOKEN`（`pages: write` + `id-token: write`）。

---

## 6. 仓库目录结构 (Folder Layout)

```
/                                   # Pages 发布根 = 仓库根
├─ index.html                       # 应用外壳
├─ app.js                           # 加载 config+index.json，画 Chart.js，接日期筛选
├─ styles.css
├─ config.json                      # 每个使用者可编辑的配置（见 §7）
├─ vendor/                          # 本地 vendored（CSP 安全，不用 CDN）：
│   ├─ chart.umd.js                 #   Chart.js v4
│   ├─ chartjs-adapter-date-fns.bundle.js
│   └─ chartjs-plugin-zoom.js
├─ scripts/
│   └─ archive.mjs                  # Node 20 采集器（读config→枚举→抓取→合并→写）
├─ data/
│   ├─ index.json                   # 仓库清单（前端 picker 数据源）
│   ├─ aggregate.json               # 跨仓库每日汇总（归档器预计算）
│   └─ repos/
│       ├─ octocat__hello-world.json
│       └─ owner__other-repo.json
├─ .github/workflows/
│   ├─ archive-traffic.yml
│   └─ deploy-pages.yml
├─ package.json                     # type: module, Node 20, 无运行时依赖（内置 fetch）
├─ .env.example                     # 本地跑归档器的示例（GH_TOKEN=...）
└─ README.md                        # 面向"复用者"的上手说明（见 §10.2）
```

> 每仓库文件名用 `__` 分隔 owner/repo（路径不能有 `/`）。

---

## 7. 配置文件 config.json

**目的**：让每个复用者**不改代码**就能调整行为；同一份文件既被 `archive.mjs`（后端）读，也被 `app.js`（前端）读。

```jsonc
{
  // 后端（archive.mjs）读取：
  "affiliations": ["owner", "collaborator", "organization_member"],
  "include_private":  false,   // 默认只公开仓库；改 true 需 PAT 升级到 repo scope
  "include_archived": true,    // 含归档仓库
  "include_forks":    true,    // 含 fork 仓库

  // 前端（app.js）读取：
  "site_title": "My GitHub Traffic Dashboard",
  "default_metric": "views",   // views | unique_views | clones | unique_clones
  "default_range_days": 90     // 首次加载默认显示最近 N 天
}
```

- **本用户的定稿默认**（见 [§13](#13-已定稿的配置默认-resolved-config)）就是上面这份：三种 affiliation 全含、含 archived/fork、**只公开**。
- **cron 时间不在此文件**：GitHub Actions 的 `on.schedule` 必须写死在 YAML 里，无法从 config 动态读取。改频率请直接编辑 `archive-traffic.yml`（默认 `0 23 * * *`）。
- `include_private=true` 时，README 与代码注释必须提醒：**(1)** PAT 需 `repo` scope；**(2)** 若 Pages 公开，私有仓库名与流量会被公开——需接受或改用私有 Pages（Enterprise）。

---

## 8. 数据格式与合并规则 (Data Format & Merge Rule)

**格式：JSON，每仓库一文件 + 一清单。** 浏览器原生 `fetch().json()`，保留 total/uniques 嵌套，无需 CSV 解析。按天粒度，UTC 0 点对齐。

**每仓库** `data/repos/<owner>__<repo>.json`：
```json
{ "owner": "octocat", "repo": "hello-world",
  "updated_at": "2026-07-06T23:00:00Z",
  "series": [
    { "date": "2026-06-30", "views": 42, "unique_views": 15, "clones": 8, "unique_clones": 5 } ] }
```

**清单** `data/index.json`（加仓库无需改前端）：
```json
{ "generated_at": "2026-07-06T23:00:00Z",
  "repos": [ { "id": "octocat__hello-world", "owner": "octocat", "repo": "hello-world",
    "path": "repos/octocat__hello-world.json", "first_date": "2025-11-02", "last_date": "2026-07-06" } ] }
```

**汇总** `data/aggregate.json`：同 `series` 结构，跨所有仓库按 `date` 求和，归档器预计算。

### ⚠️ 合并规则（本项目最核心的正确性要求）

Traffic API 的 14 天窗口在每天运行之间**互相重叠**，**直接拼接会重复计数**。每次运行，对 API 返回的每个日期，**按 `date` upsert（覆盖）**：
- API 的"最近 14 天"值**权威**，**覆盖**已存的同日期值；
- 比窗口更早的日期**原样保留**。
- 这样 `count`/total 类指标正确累积。

**uniques 不可跨天相加！** unique visitors/cloners 是"每日窗口去重计数"，跨天求和无意义。只存每日 uniques；**绝不**累加成"累计独立数"。图表展示"每日 uniques"或"累计 total"折线。

---

## 9. 前端设计 (Frontend)

- **图表库：Chart.js v4** + **chartjs-plugin-zoom** + **date-fns 适配器**，全部本地 vendored。选它而非 ECharts/Plotly：体积最小（tree-shaken ~25–35 KB gzip）、MIT、时间轴 API 最简、有官方一方 zoom 插件；数据量小，重型库无收益。
- **日期区间：两个原生 `<input type="date">`（From/To）作为唯一真值源**，接到 `options.scales.x.min`/`.max` + `chart.update()`。加快捷预设（7d/30d/90d/All）。zoom 插件提供可选拖拽缩放，缩放后把 min/max 写回 date input；**Reset** 调 `chart.resetZoom()`。
- **多仓库 UX**：从 `index.json` 生成 checkbox 列表；每个勾选仓库 = 一条叠加折线（色盲友好、图例点击切换）。**指标切换**（Views / Unique views / Clones / Unique clones）一次一个，避免量纲冲突。**"所有仓库汇总"开关**：选中仓库客户端按 `date` 求和，或加载 `aggregate.json`。**懒加载**：首次勾选才 fetch 该仓库 JSON、内存缓存。
- 页面标题用 `config.json` 的 `site_title`；首屏按 `default_metric` / `default_range_days` 初始化。
- 日期筛选**全局**作用于所有显示的 series。

---

## 10. 认证、密钥与他人上手 (Onboarding)

### 10.1 本用户初次部署
1. 创建 **classic PAT**，勾 **`public_repo`**（只扫公开→足够；`include_private=true` 才需 `repo`）。
2. 本仓库 **Settings → Secrets and variables → Actions** 加 secret **`TRAFFIC_TOKEN`** = 该 PAT。
3. 若属于 SAML/SSO 组织：PAT 设置页 **"Configure SSO" → Authorize** 相关组织。
4. **Settings → Pages → Source = "GitHub Actions"**。
5. （可选）编辑 `config.json`。
6. 手动触发 `archive-traffic` workflow 种下首份数据 → 确认 `deploy-pages` 跑通 → 打开线上页面。

### 10.2 README 必须写给"复用者"的步骤（本项目要交付一份这样的 README）
> 这是给**任何 fork/套用本模板的人**看的，必须清晰到零基础可用：

1. 点绿色 **"Use this template" → Create a new repository**（把本仓库设为 template repository）。
2. 在**自己的**新仓库里创建 classic PAT（`public_repo`；私有仓库需 `repo`）。
3. 加 secret `TRAFFIC_TOKEN`；Settings → Pages → Source = GitHub Actions。
4. （可选）改 `config.json`（含/不含私有、archived、fork、标题等）。
5. Actions 页手动 Run 一次 `archive-traffic`；等 `deploy-pages` 完成，访问 `https://<你的用户名>.github.io/<仓库名>/`。
6. 之后每天自动更新。README 需醒目标注：**默认只统计公开仓库**；开启私有需理解隐私影响。

---

## 11. 分步构建计划 (Build Plan)

1. **脚手架**：建 [§6](#6-仓库目录结构-folder-layout) 目录；`package.json`（`type: module`、Node 20、无运行时依赖）；`config.json`（[§7](#7-配置文件-configjson) 默认值）；seed 空 `data/index.json`（`{"generated_at":null,"repos":[]}`）；`.env.example`。
2. **写 `scripts/archive.mjs`**：
   1. 读 `process.env.GH_TOKEN` 与 `config.json`。
   2. 枚举 `/user/repos?affiliation=<config.affiliations>&per_page=100`，跟随 `Link` `rel="next"`；检查并打印 `X-GitHub-SSO` 警告。
   3. 按 [§4.2 keep 判定](#42-仓库枚举--过滤本项目定稿逻辑) 过滤。
   4. 限流（<15 req/s、<100 并发）。每仓库抓 `/traffic/clones` + `/traffic/views`；`403` 跳过并记日志。
   5. 读已有每仓库 JSON，按 `date` upsert（[§8](#8-数据格式与合并规则-data-format--merge-rule)），写回。
   6. 重新生成 `data/index.json` + `data/aggregate.json`。
3. **写 `index.html` + `app.js` + `styles.css`**：加载 `config.json` + `index.json`；渲染 picker + 指标切换 + From/To + Reset；Chart.js + zoom 画图；懒加载、客户端汇总、日期↔轴 min/max 联动。
4. **Vendor 前端库**：Chart.js v4、date-fns 适配器 bundle、chartjs-plugin-zoom 下载并提交到 `vendor/`（不用 CDN，CSP 安全）。
5. **写 `.github/workflows/archive-traffic.yml`**：
   ```yaml
   on: { schedule: [{ cron: "0 23 * * *" }], workflow_dispatch: {} }
   permissions: { contents: write }
   # checkout → node scripts/archive.mjs (env GH_TOKEN=secrets.TRAFFIC_TOKEN)
   #          → git add data/ → commit "|| echo no changes" → push
   ```
6. **写 `.github/workflows/deploy-pages.yml`**：
   ```yaml
   on: { push: { branches: [main], paths: ["data/**","index.html","app.js","styles.css","config.json","vendor/**"] }, workflow_dispatch: {} }
   permissions: { pages: write, id-token: write }
   concurrency: { group: "pages", cancel-in-progress: true }
   # checkout → configure-pages@v5 → upload-pages-artifact@v3(path ".") → deploy-pages@v4 (env github-pages)
   ```
7. **写 README.md**：含 [§10.2](#102-readme-必须写给复用者的步骤本项目要交付一份这样的-readme) 的复用者步骤 + 截图占位 + 隐私说明。
8. **配置仓库**：加 `TRAFFIC_TOKEN`；Pages Source = GitHub Actions；把仓库设成 **template repository**（Settings → Template repository 打勾）；按需 SSO 授权。
9. **Bootstrap**：手动 `workflow_dispatch` 触发归档 → 确认部署 → 打开线上页面验证。

---

## 12. 已知限制与坑 (Gotchas)

- **14 天保留 = 只能向前累积**，无法回填；连续 >14 天没跑会留永久空洞 —— 每日 cron 必须。
- **`GITHUB_TOKEN` 读不了 traffic**（无 `administration` 权限键）—— 必须用 PAT。
- **uniques 不可相加**；只有"每日 uniques"或"累计 total"有意义。
- **重叠窗口若拼接会双计** —— upsert-by-date 合并是必须。
- **SAML/SSO 组织会静默漏仓库** —— 除非 PAT 已 SSO 授权；`X-GitHub-SSO: partial-results` 是唯一信号。
- **`type` + `affiliation`/`visibility` → 422** —— 只用 `affiliation`。
- **push 权限可能在枚举与抓取间变化** → 每仓库 `403` 优雅跳过。
- **速率/二级限制**：单 PAT 5,000 req/hr，仍控 <15 req/s、<100 并发。
- **仓库重命名**改变 `owner__repo` 文件名并孤立旧历史 —— 需要时用 repo `id` 关联，否则新名下重新开始。
- **`include_private=true` + 公开 Pages = 泄露**：私有仓库名与流量会公开，务必在 README/代码里警示。

---

## 13. 已定稿的配置默认 (Resolved Config)

> 以下为用户已拍板的决策，即 `config.json` 的默认值。构建时直接采用，无需再问。

| 项 | 决策 | 落地 |
|----|------|------|
| affiliation 范围 | **owner + collaborator + 组织成员** 全含 | `affiliations: ["owner","collaborator","organization_member"]` |
| archived 仓库 | **包含** | `include_archived: true` |
| fork 仓库 | **包含** | `include_forks: true` |
| 私有仓库 | **不扫描（只公开）** | `include_private: false` |
| Token scope | `public_repo`（默认公开足够） | secret `TRAFFIC_TOKEN` |
| 通用化 | **做成 template repo，人人可扫自己账号** | `/user/repos` 按 token 归属；零写死名字 |
| cron | 每天 `0 23 * * *` UTC | 写在 `archive-traffic.yml` |

---

## 14. 验收标准 (Definition of Done)

- [ ] `archive.mjs` 读 `config.json`，枚举全部 owner+collaborator+org（push、公开）仓库，跳过无 push/私有者，含 archived/fork，打印 SSO 警告（若有）。
- [ ] 抓取 clones/views 并按 `date` upsert 合并；重跑不重复计数；uniques 不被累加。
- [ ] `data/index.json` / `data/aggregate.json` / 每仓库文件按 [§8](#8-数据格式与合并规则-data-format--merge-rule) 格式生成。
- [ ] `archive-traffic.yml` 每日 cron + 手动触发，用 `TRAFFIC_TOKEN` 提交 `data/`。
- [ ] `deploy-pages.yml` 发布静态站到 GitHub Pages。
- [ ] 网页能：加载仓库清单、多选叠加折线、切 4 指标、From/To 精确筛选、拖拽缩放并 Reset、显示汇总；标题/默认项来自 `config.json`。
- [ ] **通用性**：仓库设为 template；README 有零基础复用者步骤；无任何写死的用户名/仓库名。
- [ ] 至少跑通一次真实 `workflow_dispatch`，线上页面见真实数据。

---

## 15. 参考来源 (References)

均为 2026-07 联网核实的一手来源：

**Traffic API / 权限**
- REST — repository traffic: https://docs.github.com/en/rest/metrics/traffic
- Fine-grained PAT 所需权限: https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- Managing PATs（classic scope）: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- Workflow syntax — GITHUB_TOKEN permissions（无 administration 键）: https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions
- Automatic token authentication: https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication
- REST rate limits: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- Viewing traffic（14 天限制）: https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository
- 社区讨论（count vs uniques）: https://github.com/orgs/community/discussions/75232
- 社区讨论（GITHUB_TOKEN 403）: https://github.com/orgs/community/discussions/69154

**仓库枚举**
- List repositories for the authenticated user (`GET /user/repos`): https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user
- Pagination（Link header, per_page 100）: https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
- Repository roles（push/maintain/admin 映射）: https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization
- 授权 PAT 用于 SAML SSO: https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-single-sign-on/authorizing-a-personal-access-token-for-use-with-single-sign-on

**现成工具（借鉴合并算法/权衡）**
- jgehrcke/github-repo-stats: https://github.com/jgehrcke/github-repo-stats （多仓库 matrix: https://github.com/jgehrcke/github-repo-stats/issues/18 ；合并算法 analyze.py: https://raw.githubusercontent.com/jgehrcke/github-repo-stats/main/analyze.py ）
- astrochun/github-stats-pages（唯一自动发现，但仅公开+owner）: https://github.com/astrochun/github-stats-pages
- repohistory（托管 SaaS，有日期区间）: https://github.com/repohistory/repohistory ｜ https://repohistory.com/
- 其他: https://github.com/nchah/github-traffic-stats ｜ https://github.com/star-history/star-history

**前端 / 部署**
- Chart.js（MIT, time scale）: https://www.chartjs.org/docs/
- chartjs-plugin-zoom（MIT, 时间轴缩放/平移）: https://github.com/chartjs/chartjs-plugin-zoom
- GitHub Pages via Actions — deploy-pages: https://github.com/actions/deploy-pages ｜ upload-pages-artifact: https://github.com/actions/upload-pages-artifact
- Custom workflows for Pages: https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages

---

*本 spec 由调研工作流（4 路并行联网调研 + 综合）生成，技术细节已核实，配置决策已定稿，可直接开工。*

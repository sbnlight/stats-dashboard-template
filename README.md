# 📈 GitHub Traffic Dashboard

**Archive your repositories' traffic (clones, views, unique visitors) every day — beyond GitHub's 14-day limit — and browse it as an interactive dashboard on GitHub Pages.**

GitHub only keeps the last **14 days** of traffic data, and only the repo owner (or someone with push access) can see it. This template runs a daily GitHub Action that snapshots the traffic for **all of your public repositories** and merges it into a growing history in this repo — then publishes a clean, interactive line-chart dashboard to GitHub Pages. No server, no database, 100% free on GitHub Actions + Pages.

> ✨ **Reusable by design.** Nothing is hardcoded to a username or repo. It scans whatever repositories your token can access — click **“Use this template”**, add one secret, enable Pages, and it tracks *your* repos.

![Dashboard — light](docs/screenshot-light.png#gh-light-mode-only)
![Dashboard — dark](docs/screenshot-dark.png#gh-dark-mode-only)

---

## Why this exists

| Data | Public? | Who can see it | History kept |
|------|:-------:|----------------|--------------|
| ⭐ Stars / 🍴 Forks | ✅ | Everyone | Forever (current value) |
| **Clones / unique cloners** | ❌ | Owner + push access only | **Last 14 days only** |
| **Views / unique visitors** | ❌ | Owner + push access only | **Last 14 days only** |

GitHub has **no built-in "traffic since day one,"** and you **can't backfill** the past. The only way to build long-term history is to call the Traffic API every day and merge the rolling 14-day window into a permanent file. **Data accumulates from the first day you run the archiver — so the sooner you deploy, the more history you keep.**

---

## Features

- 🔍 **Auto-discovers your repos** — owner, collaborator, and organization-member repos (including archived & forks), no names hardcoded.
- 🗓️ **Breaks the 14-day limit** — daily `upsert`-by-date merge that never double-counts overlapping windows.
- 📊 **Interactive dashboard** — overlay multiple repos, switch metrics (click the KPI tiles or the top control), pick an exact **From/To** date range (with 7d/30d/90d/All presets), and an **all-repos total** overlay.
- 🎛️ **KPI tiles, a table view, tooltips** — thousands-separated numbers, localized dates, a metric-aware “Top 5”, a resizable repo list, and an accessible data-table twin.
- 🌗 **Light & dark themes** (follows your system, with a manual toggle), colorblind-safe palette, responsive on mobile.
- 🔒 **Public-only by default** — zero privacy leakage on your public Pages site (opt into private repos explicitly).
- 🧩 **Zero runtime dependencies** — the archiver is plain Node 20 (built-in `fetch`); the front-end vendors Chart.js locally (no CDN).

---

## 🚀 Quick start — use this as a template

You do **not** need to write any code. About 5 minutes:

1. **Create your copy.** Click the green **“Use this template” → Create a new repository**. Make it **public** (required for free GitHub Pages).
2. **Make a token.** Go to **GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)**. Tick the **`public_repo`** scope. Copy the token.
   *(Only tick the broader `repo` scope if you plan to also track **private** repos — see [Privacy](#-privacy--safety).)*
3. **Add the secret.** In *your new repo* → **Settings → Secrets and variables → Actions → New repository secret**. Name it exactly **`TRAFFIC_TOKEN`** and paste the token.
4. **Turn on Pages.** **Settings → Pages → Build and deployment → Source = “GitHub Actions.”**
5. **Seed the data.** **Actions → “Archive traffic” → Run workflow.** When it finishes, the **“Deploy Pages”** workflow runs automatically. (First run may show few days — history grows daily.)
6. **Open your dashboard** at **`https://<your-username>.github.io/<your-repo>/`**.

That's it — from now on it updates itself every day at **23:00 UTC**.

> 🧷 **Using SAML/SSO organizations?** Authorize your token for them: on the token page click **“Configure SSO” → Authorize** for each org. Otherwise those org repos are silently skipped (the archiver logs a warning if it detects this).

> 🔑 **Note:** the archiver pushes the data commit with your `TRAFFIC_TOKEN` on purpose — a push made with the default `GITHUB_TOKEN` does **not** trigger the Pages deploy. So `TRAFFIC_TOKEN` must be able to push to your repo (`public_repo` covers your public repos).

---

## 🔐 Privacy & safety

- **By default, only your PUBLIC repositories are tracked**, and only public traffic data lands in this repo. Your Pages site exposes nothing that isn't already yours to share.
- The **`public_repo`** token scope **cannot read private repositories at all** — a deliberately safe default for an open tool.
- **Opting into private repos** (`"include_private": true` in `config.json`) means:
  1. Your token must use the broader **`repo`** scope, **and**
  2. If your Pages site is **public**, your **private repo names and their traffic become publicly visible**. Only do this if you accept that, or keep the repo/Pages private.
- ⚠️ **Publishing to a public Pages site makes your traffic numbers public** — GitHub normally keeps clone/view counts owner-only. If you'd rather keep them private, make your repo private and view the dashboard locally (`npm run serve`), or gate it behind an auth layer (e.g. Cloudflare Access).
- The archiver **only ever reads traffic and commits to `data/`** — it never touches your repos' contents.
- Your token lives only in the **`TRAFFIC_TOKEN`** secret. Never commit it. Local runs read it from a **gitignored `.env`**.

---

## ⚙️ Configuration — `config.json`

Edit `config.json` (no code changes needed). It's read by both the archiver and the dashboard.

| Key | Default | Meaning |
|-----|---------|---------|
| `affiliations` | `["owner","collaborator","organization_member"]` | Which repos to enumerate (via `GET /user/repos`). |
| `include_private` | `false` | Track private repos too. **Requires `repo` scope; see [Privacy](#-privacy--safety).** |
| `include_archived` | `true` | Include archived repos. |
| `include_forks` | `true` | Include forks. |
| `site_title` | `"My GitHub Traffic Dashboard"` | Dashboard heading + browser title. |
| `default_metric` | `"views"` | First metric shown: `views` · `unique_views` · `clones` · `unique_clones`. |
| `default_range_days` | `90` | Date range shown on first load. |

> ⏰ **The cron schedule is not in `config.json`** — GitHub requires it to be literal in the workflow. To change the frequency, edit the `cron:` line in [`.github/workflows/archive-traffic.yml`](.github/workflows/archive-traffic.yml) (default `0 23 * * *`).

---

## 🧠 How it works

Two decoupled GitHub Actions workflows, both committing to your default branch:

```
Archive traffic (daily cron / manual)                    Deploy Pages (on push / manual)
────────────────────────────────────                     ──────────────────────────────
1. read config.json                                       1. checkout
2. GET /user/repos (owner+collab+org, paginated)          2. configure-pages
3. keep: push access + public + (archived/fork)           3. upload whole repo as artifact
4. per repo: GET /traffic/clones + /traffic/views         4. deploy-pages (OIDC)
5. UPSERT by date into data/repos/<owner>__<repo>.json          |
6. rebuild data/index.json + data/aggregate.json          https://<you>.github.io/<repo>/
7. commit + push data/  ---------------------------------> (push triggers Deploy Pages)
```

**The merge rule** (see [`SPEC.md`](SPEC.md) §8) is the heart of correctness: the API's rolling 14-day window **overwrites** same-date values (never adds), and dates older than the window are preserved untouched — so totals accumulate correctly even though windows overlap. **Unique counts are stored per day and never summed across days** (a daily-deduplicated unique can't be added across days); the dashboard shows them as per-day values / daily averages.

### Data format

```jsonc
// data/repos/octocat__hello-world.json
{ "owner": "octocat", "repo": "hello-world", "updated_at": "2026-07-06T23:00:00Z",
  "series": [ { "date": "2026-06-30", "views": 42, "unique_views": 15, "clones": 8, "unique_clones": 5 } ] }
```

`data/index.json` lists every tracked repo (the picker's source); `data/aggregate.json` holds cross-repo daily sums.

---

## 💻 Local development

Requires **Node 20+** (and Python or any static server for previewing).

```bash
# 1. Preview the UI with realistic mock data (no token needed)
npm run mock          # writes sample data into data/
npm run serve         # serves at http://localhost:8000  (python -m http.server)
#    -> open http://localhost:8000/

# 2. Verify the merge logic (SPEC §8) — deterministic, offline
npm test              # node scripts/test-merge.mjs

# 3. Run the real archiver against your own repos
cp .env.example .env  # then edit .env and set GH_TOKEN=<your classic PAT>
npm run archive       # node scripts/archive.mjs
```

> ⚠️ `npm run mock` **overwrites** `data/` with sample data. Run `npm run archive` (or revert `data/`) to restore real data. A static site must be **served over HTTP** — opening `index.html` via `file://` is blocked by the browser's `fetch` policy.

---

## 🧯 Gotchas & FAQ

- **The dashboard is empty / has little data.** History only accrues from your first archiver run; it grows daily. A gap of more than 14 days without running leaves a permanent hole — the daily cron prevents that.
- **`GITHUB_TOKEN` can't read traffic.** The Traffic API needs `Administration: read`, which the workflow `GITHUB_TOKEN` cannot be granted — that's why a PAT (`TRAFFIC_TOKEN`) is required.
- **A repo is missing.** It must be **public** and you must have **push** access. Private repos need `include_private: true` + `repo` scope. SAML/SSO org repos need the token authorized for SSO.
- **A repo got renamed.** Its history lives under the old `owner__repo` filename; the new name starts fresh. You can manually merge the JSON files if you want continuity.
- **My default branch isn't `main`.** Update the branch name in both workflow files.

---

## ✅ Finishing checklist

- [ ] Added the **`TRAFFIC_TOKEN`** secret.
- [ ] **Settings → Pages → Source = “GitHub Actions.”**
- [ ] Ran **“Archive traffic”** once and confirmed **“Deploy Pages”** succeeded.
- [ ] Opened the live site and saw your data.
- [ ] *(Optional)* Updated `LICENSE` with your name and edited `config.json`.

---

## License

[MIT](LICENSE) — free to use, fork, and adapt.

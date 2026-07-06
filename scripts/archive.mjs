#!/usr/bin/env node
// GitHub traffic archiver.
//
// Enumerates every repo the PAT's user can access as owner/collaborator/org-member
// (per config.affiliations), keeps the ones that are pushable + match the include_*
// filters, fetches the 14-day clones/views traffic for each, and UPSERTS it by date
// into data/repos/<owner>__<repo>.json — accumulating history well past GitHub's
// 14-day retention. Then rebuilds data/index.json (the picker manifest) and
// data/aggregate.json (cross-repo daily sums).
//
// The functions above main() are PURE and exported so scripts/test-merge.mjs can
// verify the SPEC §8 merge rule deterministically without any network.
//
// Auth: needs a classic PAT (public_repo scope by default) in env GH_TOKEN.
// The Actions default GITHUB_TOKEN CANNOT read traffic — see README / SPEC §4.3.

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DATA_DIR = join(ROOT, 'data');
const REPOS_DIR = join(DATA_DIR, 'repos');
const CONFIG_PATH = join(ROOT, 'config.json');

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'github-repo-stats-dashboard';
const CONCURRENCY = 6; // well under the <100 concurrent / ~15 req/s secondary limits

// ─────────────────────────────────────────────────────────────────────────────
// PURE, TESTABLE CORE (no I/O, no network) — see scripts/test-merge.mjs
// ─────────────────────────────────────────────────────────────────────────────

/** The four metric keys stored per day, in display order. */
export const METRICS = ['views', 'unique_views', 'clones', 'unique_clones'];

/**
 * SPEC §4.2 keep rule. Uses `permissions.push` (true for Write/Maintain/Admin) —
 * NOT `admin` alone, which would drop Write/Maintain collaborators.
 */
export function keepRepo(repo, config) {
  if (!repo || !repo.permissions || repo.permissions.push !== true) return false;
  if (!config.include_private && repo.private === true) return false;
  if (!config.include_archived && repo.archived === true) return false;
  if (!config.include_forks && repo.fork === true) return false;
  return true;
}

/** "2016-10-10T00:00:00Z" -> "2016-10-10". */
export function dateOf(timestamp) {
  return String(timestamp).slice(0, 10);
}

/** Turn a traffic array ([{timestamp,count,uniques}]) into Map<date,{count,uniques}>. */
function trafficArrayToMap(arr) {
  const m = new Map();
  for (const row of arr || []) {
    m.set(dateOf(row.timestamp), {
      count: Number(row.count) || 0,
      uniques: Number(row.uniques) || 0,
    });
  }
  return m;
}

/**
 * SPEC §8 — the one correctness-critical function.
 *
 * Merge today's 14-day clones/views windows into the existing per-repo series by
 * UPSERTING on date: the API window is authoritative and OVERWRITES any stored
 * value for the same date; dates older than the window are preserved untouched.
 *
 * Because each historical day's count is fixed once the day passes, overwrite ==
 * correct accumulation for totals — overlapping windows never double-count. uniques
 * are stored PER DAY only and are never summed across days.
 *
 * @param existing  prior series: [{date, views, unique_views, clones, unique_clones}]
 * @param clonesArr GitHub /traffic/clones `.clones` array (may be empty)
 * @param viewsArr  GitHub /traffic/views  `.views`  array (may be empty)
 * @returns new series sorted ascending by date
 */
export function mergeSeriesByDate(existing, clonesArr, viewsArr) {
  const byDate = new Map();
  for (const row of existing || []) {
    byDate.set(row.date, {
      date: row.date,
      views: Number(row.views) || 0,
      unique_views: Number(row.unique_views) || 0,
      clones: Number(row.clones) || 0,
      unique_clones: Number(row.unique_clones) || 0,
    });
  }

  const clonesMap = trafficArrayToMap(clonesArr);
  const viewsMap = trafficArrayToMap(viewsArr);

  // Union of all dates present in either window = the authoritative dates to upsert.
  const windowDates = new Set([...clonesMap.keys(), ...viewsMap.keys()]);
  for (const date of windowDates) {
    const c = clonesMap.get(date) || { count: 0, uniques: 0 };
    const v = viewsMap.get(date) || { count: 0, uniques: 0 };
    byDate.set(date, {
      date,
      views: v.count,
      unique_views: v.uniques,
      clones: c.count,
      unique_clones: c.uniques,
    });
  }

  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Extract the rel="next" URL from a GitHub `Link` header, or null. */
export function parseLinkNext(linkHeader) {
  if (!linkHeader) return null;
  // Each part looks like: <https://api.github.com/...&page=2>; rel="next"
  const parts = linkHeader.split(/,\s*(?=<)/);
  for (const part of parts) {
    if (/;\s*rel="next"/.test(part)) {
      const m = part.match(/<([^>]+)>/);
      if (m) return m[1];
    }
  }
  return null;
}

/** Cross-repo daily sums (SPEC §8: sum across repos by date — NOT across days). */
export function buildAggregate(reposData, generatedAt) {
  const byDate = new Map();
  for (const repo of reposData || []) {
    for (const row of repo.series || []) {
      const acc = byDate.get(row.date) || {
        date: row.date,
        views: 0,
        unique_views: 0,
        clones: 0,
        unique_clones: 0,
      };
      for (const k of METRICS) acc[k] += Number(row[k]) || 0;
      byDate.set(row.date, acc);
    }
  }
  const series = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { generated_at: generatedAt, series };
}

/** The picker manifest. `repos` is [{owner, repo, series}]; sorted by id for stable UI color slots. */
export function buildIndex(reposData, generatedAt) {
  const repos = (reposData || [])
    .map((r) => {
      const id = `${r.owner}__${r.repo}`;
      const s = r.series || [];
      return {
        id,
        owner: r.owner,
        repo: r.repo,
        path: `repos/${id}.json`,
        first_date: s.length ? s[0].date : null,
        last_date: s.length ? s[s.length - 1].date : null,
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { generated_at: generatedAt, repos };
}

// ─────────────────────────────────────────────────────────────────────────────
// I/O + NETWORK (only runs from main())
// ─────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal .env loader (no dependency). Does not override already-set vars. */
async function loadDotEnv() {
  const envPath = join(ROOT, '.env');
  if (!existsSync(envPath)) return;
  const text = await readFile(envPath, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

/**
 * fetch a GitHub API URL with auth + rate-limit resilience.
 * Retries transient failures (429, secondary-rate-limit 403, 5xx) honoring
 * Retry-After / x-ratelimit-reset. A permission 403 is NOT retried — it is
 * returned so the caller can skip that repo.
 */
async function ghFetch(url, token, { maxRetries = 5 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': USER_AGENT,
      },
    });

    const remaining = res.headers.get('x-ratelimit-remaining');
    const retryAfter = res.headers.get('retry-after');
    const isRateLimited =
      res.status === 429 ||
      (res.status === 403 && (retryAfter != null || remaining === '0'));

    if ((isRateLimited || res.status >= 500) && attempt < maxRetries) {
      let waitMs;
      if (retryAfter != null) {
        waitMs = (Number(retryAfter) || 1) * 1000;
      } else if (remaining === '0') {
        const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
        waitMs = Math.max(1000, reset - Date.now() + 1000);
      } else {
        waitMs = Math.min(60000, 1000 * 2 ** attempt);
      }
      console.warn(
        `  ⏳ rate/serverlimit (status ${res.status}); waiting ${Math.round(waitMs / 1000)}s then retry…`,
      );
      await sleep(waitMs);
      continue;
    }
    return res;
  }
}

/** Paginate GET /user/repos following Link rel="next". Warns on SSO partial results. */
async function listRepos(token, config) {
  const affiliation = (config.affiliations || ['owner', 'collaborator', 'organization_member']).join(',');
  // NOTE: never combine `type` with affiliation/visibility → 422 (SPEC §4.2).
  let url = `${API}/user/repos?affiliation=${encodeURIComponent(affiliation)}&per_page=100&sort=full_name`;
  const all = [];
  let ssoWarned = false;

  while (url) {
    const res = await ghFetch(url, token);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`GET /user/repos failed: ${res.status} ${res.statusText}\n${body.slice(0, 400)}`);
    }

    const sso = res.headers.get('x-github-sso');
    if (sso && sso.includes('partial-results') && !ssoWarned) {
      ssoWarned = true;
      console.warn(
        `\n⚠️  SSO partial results: ${sso}\n` +
          `   Some SAML/SSO org repos were silently omitted. Authorize your PAT for those\n` +
          `   orgs at: GitHub → Settings → Developer settings → PATs → Configure SSO.\n`,
      );
    }

    const page = await res.json();
    all.push(...page);

    url = parseLinkNext(res.headers.get('link'));
  }
  return all;
}

/** Fetch both traffic windows for one repo. Returns null if traffic is inaccessible (403). */
async function fetchTraffic(owner, repo, token) {
  const clonesRes = await ghFetch(`${API}/repos/${owner}/${repo}/traffic/clones`, token);
  if (clonesRes.status === 403) {
    console.warn(`  ⏭  ${owner}/${repo}: 403 on traffic (push access lost?) — skipping`);
    return null;
  }
  if (!clonesRes.ok) {
    console.warn(`  ⏭  ${owner}/${repo}: clones ${clonesRes.status} ${clonesRes.statusText} — skipping`);
    return null;
  }
  const viewsRes = await ghFetch(`${API}/repos/${owner}/${repo}/traffic/views`, token);
  if (!viewsRes.ok) {
    console.warn(`  ⏭  ${owner}/${repo}: views ${viewsRes.status} ${viewsRes.statusText} — skipping`);
    return null;
  }
  const clones = await clonesRes.json();
  const views = await viewsRes.json();
  return { clones: clones.clones || [], views: views.views || [] };
}

/** Run an async fn over items with bounded concurrency, preserving input order. */
async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function readExistingSeries(id) {
  const p = join(REPOS_DIR, `${id}.json`);
  if (!existsSync(p)) return [];
  try {
    const json = JSON.parse(await readFile(p, 'utf8'));
    return Array.isArray(json.series) ? json.series : [];
  } catch {
    console.warn(`  ⚠️  ${id}.json unreadable — starting fresh`);
    return [];
  }
}

/**
 * Read every per-repo file on disk into [{owner, repo, series}]. The manifests are
 * rebuilt from this so a repo that was skipped this run (transient 403) or dropped
 * out of enumeration still keeps its history and stays visible on the dashboard.
 */
async function readAllRepoFiles() {
  const out = [];
  let files = [];
  try {
    files = await readdir(REPOS_DIR);
  } catch {
    return out;
  }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const json = JSON.parse(await readFile(join(REPOS_DIR, f), 'utf8'));
      if (json && json.owner && json.repo) {
        out.push({ owner: json.owner, repo: json.repo, series: Array.isArray(json.series) ? json.series : [] });
      }
    } catch {
      console.warn(`  ⚠️  ${f} unreadable — excluded from manifest`);
    }
  }
  return out;
}

async function writeJson(path, obj) {
  await writeFile(path, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

async function main() {
  await loadDotEnv();
  const token = process.env.GH_TOKEN;
  if (!token) {
    console.error(
      'ERROR: GH_TOKEN is not set.\n' +
        'Set a classic PAT (public_repo scope) via env GH_TOKEN or a local .env file.\n' +
        'See .env.example. In GitHub Actions this comes from secret TRAFFIC_TOKEN.',
    );
    process.exit(1);
  }

  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  const nowIso = new Date().toISOString();
  await mkdir(REPOS_DIR, { recursive: true });

  console.log(`\n📡 Enumerating repos (affiliations: ${config.affiliations.join(', ')})…`);
  const allRepos = await listRepos(token, config);
  const kept = allRepos.filter((r) => keepRepo(r, config));
  console.log(
    `   found ${allRepos.length} accessible repo(s); ${kept.length} match filters ` +
      `(include_private=${config.include_private}, include_archived=${config.include_archived}, include_forks=${config.include_forks}).`,
  );

  if (kept.length === 0) {
    console.warn('   No repos to archive. Writing empty manifests.');
  }

  console.log(`\n📥 Fetching traffic for ${kept.length} repo(s) (concurrency ${CONCURRENCY})…`);
  let ok = 0;
  let skipped = 0;

  await mapPool(kept, CONCURRENCY, async (r) => {
    const owner = r.owner.login;
    const repo = r.name;
    const id = `${owner}__${repo}`;
    const traffic = await fetchTraffic(owner, repo, token);

    if (traffic === null) {
      skipped++;
      // Leave any prior file untouched so its history survives this run.
      return;
    }

    const existing = await readExistingSeries(id);
    const series = mergeSeriesByDate(existing, traffic.clones, traffic.views);
    await writeJson(join(REPOS_DIR, `${id}.json`), {
      owner,
      repo,
      updated_at: nowIso,
      series,
    });
    ok++;
    const days = traffic.clones.length + traffic.views.length;
    console.log(`  ✅ ${id}: ${series.length} day(s) stored (window had ${days} data point(s))`);
  });

  // Rebuild manifests from ALL repo files on disk so nothing is dropped if a repo
  // was skipped this run but had prior history, or dropped out of enumeration.
  const reposData = await readAllRepoFiles();
  const index = buildIndex(reposData, nowIso);
  const aggregate = buildAggregate(reposData, nowIso);
  await writeJson(join(DATA_DIR, 'index.json'), index);
  await writeJson(join(DATA_DIR, 'aggregate.json'), aggregate);

  console.log(
    `\n🎉 Done. archived=${ok}, skipped=${skipped}, repos in index=${index.repos.length}, ` +
      `aggregate days=${aggregate.series.length}.`,
  );
}

// Only run the pipeline when executed directly (not when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('\n💥 Archiver failed:', err.message || err);
    process.exit(1);
  });
}

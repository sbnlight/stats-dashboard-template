#!/usr/bin/env node
// Generate realistic MOCK traffic data into data/ for local frontend testing —
// no GitHub token needed. Uses the SAME buildIndex/buildAggregate as archive.mjs,
// so the shape is byte-for-byte what the real archiver produces.
//
//   node scripts/gen-mock-data.mjs   (or: npm run mock)
//
// ⚠️  This OVERWRITES data/repos/*.json, data/index.json and data/aggregate.json.
//     Don't run it over real archived data you want to keep.
//
// Covers edge cases on purpose: long/medium/short histories, a 1-day repo, an
// empty (tracked-but-no-traffic) repo, big numbers, gaps (0-activity days), and
// >8 repos (to exercise categorical color reuse + the legend/label fallback).

import { writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildIndex, buildAggregate } from './archive.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DATA_DIR = join(ROOT, 'data');
const REPOS_DIR = join(DATA_DIR, 'repos');

// Deterministic PRNG so mock data is stable between runs (nice for screenshots).
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}
function daysAgoUTC(base, n) {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() - n);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

// Anchor the series to *today* so the frontend's default "last N days" view has data.
const TODAY = new Date();

function makeSeries({ days, baseline, trend, seed, dropRate = 0.1 }) {
  const rand = mulberry32(seed);
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = isoDate(daysAgoUTC(TODAY, i));
    // Randomly omit some 0-activity days, exactly as the GitHub API does.
    if (rand() < dropRate) continue;
    const dow = daysAgoUTC(TODAY, i).getUTCDay();
    const weekend = dow === 0 || dow === 6 ? 0.55 : 1;
    const growth = 1 + trend * ((days - i) / days);
    const noise = 0.6 + 0.8 * rand();
    const views = Math.max(1, Math.round(baseline * growth * weekend * noise));
    const unique_views = Math.max(1, Math.round(views * (0.32 + 0.18 * rand())));
    const clones = Math.round(views * (0.06 + 0.12 * rand()));
    const unique_clones = clones === 0 ? 0 : Math.max(1, Math.round(clones * (0.55 + 0.35 * rand())));
    series.push({ date, views, unique_views, clones, unique_clones });
  }
  return series;
}

const REPO_SPECS = [
  { owner: 'octocat', repo: 'hello-world', days: 130, baseline: 120, trend: 0.6, seed: 1, note: 'healthy, growing' },
  { owner: 'octocat', repo: 'spoon-knife', days: 90, baseline: 55, trend: 0.1, seed: 2, note: 'moderate fork' },
  { owner: 'acme-labs', repo: 'analytics-sdk', days: 210, baseline: 260, trend: 1.4, seed: 3, note: 'high, strong trend' },
  { owner: 'acme-labs', repo: 'legacy-tool', days: 45, baseline: 14, trend: -0.3, seed: 4, note: 'low, archived, declining' },
  { owner: 'big-org', repo: 'monorepo', days: 260, baseline: 820, trend: 0.5, seed: 5, note: 'very high (thousands)' },
  { owner: 'octocat', repo: 'dotfiles', days: 60, baseline: 30, trend: 0.2, seed: 6, note: 'small steady' },
  { owner: 'octocat', repo: 'awesome-list', days: 175, baseline: 140, trend: 0.9, seed: 7, note: 'popular list' },
  { owner: 'acme-labs', repo: 'design-system', days: 120, baseline: 90, trend: 0.4, seed: 8, note: 'medium' },
  // 9th & 10th repos push past the 8 categorical slots → exercises color reuse + labels.
  { owner: 'octocat', repo: 'sandbox', days: 70, baseline: 25, trend: 0.0, seed: 9, note: '9th repo (color reuse)' },
  { owner: 'octocat', repo: 'one-day-repo', days: 1, baseline: 33, trend: 0, seed: 10, dropRate: 0, note: 'EDGE: single day' },
  { owner: 'octocat', repo: 'fresh-empty', days: 0, baseline: 0, trend: 0, seed: 11, note: 'EDGE: tracked, no traffic yet' },
];

async function writeJson(path, obj) {
  await writeFile(path, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

async function main() {
  await mkdir(REPOS_DIR, { recursive: true });

  // Clear old per-repo files so mock data never mixes with a previous run.
  for (const f of await readdir(REPOS_DIR).catch(() => [])) {
    if (f.endsWith('.json')) await rm(join(REPOS_DIR, f));
  }

  const nowIso = TODAY.toISOString();
  const reposData = [];
  for (const spec of REPO_SPECS) {
    const series = spec.days > 0 ? makeSeries(spec) : [];
    const id = `${spec.owner}__${spec.repo}`;
    await writeJson(join(REPOS_DIR, `${id}.json`), {
      owner: spec.owner,
      repo: spec.repo,
      updated_at: nowIso,
      series,
    });
    reposData.push({ owner: spec.owner, repo: spec.repo, series });
    const span = series.length ? `${series[0].date} → ${series[series.length - 1].date}` : '(empty)';
    console.log(`  ✍  ${id.padEnd(28)} ${String(series.length).padStart(3)} day(s)  ${span}  · ${spec.note}`);
  }

  await writeJson(join(DATA_DIR, 'index.json'), buildIndex(reposData, nowIso));
  await writeJson(join(DATA_DIR, 'aggregate.json'), buildAggregate(reposData, nowIso));

  console.log(`\n✅ Mock data written: ${reposData.length} repos → data/repos/, data/index.json, data/aggregate.json`);
  console.log('   Preview locally:  npm run serve   then open http://localhost:8000/');
}

main().catch((err) => {
  console.error('mock generation failed:', err);
  process.exit(1);
});

#!/usr/bin/env node
// Deterministic unit tests for the correctness-critical core of archive.mjs
// (SPEC §8 merge rule + §4.2 keep rule). No network, no fixtures on disk.
//
//   node scripts/test-merge.mjs   (or: npm test)
//
// Proves: overlapping 14-day windows never double-count totals; the window is
// authoritative (upsert-overwrite, not add); dates older than the window are
// preserved; uniques are stored per-day and NEVER summed across days; aggregate
// sums across repos (not across days); index dates + keep rule are correct.

import { keepRepo, mergeSeriesByDate, buildAggregate, buildIndex, parseLinkNext } from './archive.mjs';

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('  ❌ FAIL:', msg);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${msg}\n       got:  ${a}\n       want: ${e}`);
  }
}
function section(name) {
  console.log(`\n▸ ${name}`);
}

// API-shaped traffic rows.
const cl = (date, count, uniques) => ({ timestamp: `${date}T00:00:00Z`, count, uniques });
const row = (date, views, unique_views, clones, unique_clones) => ({
  date,
  views,
  unique_views,
  clones,
  unique_clones,
});

// ── A. mergeSeriesByDate ─────────────────────────────────────────────────────
section('mergeSeriesByDate — SPEC §8 upsert');

// A1: fresh merge maps API count/uniques into the right fields.
{
  const r = mergeSeriesByDate([], [cl('2026-06-30', 8, 5)], [cl('2026-06-30', 42, 15)]);
  eq(r, [row('2026-06-30', 42, 15, 8, 5)], 'A1 fresh merge places views/clones + uniques correctly');
}

// A2: running the SAME window twice is idempotent (no double count).
{
  const clones = [cl('2026-06-30', 8, 5), cl('2026-07-01', 3, 2)];
  const views = [cl('2026-06-30', 42, 15), cl('2026-07-01', 10, 6)];
  const r1 = mergeSeriesByDate([], clones, views);
  const r2 = mergeSeriesByDate(r1, clones, views);
  eq(r2, r1, 'A2 second identical run is a no-op (idempotent — totals not doubled)');
}

// A3: overlapping window overwrites the same date, never adds to it.
{
  const existing = [row('2026-06-30', 42, 15, 8, 5)];
  const r = mergeSeriesByDate(existing, [cl('2026-06-30', 8, 5)], [cl('2026-06-30', 42, 15)]);
  ok(r.length === 1 && r[0].views === 42, 'A3 same-date overlap stays 42 (not 84)');
}

// A4: today's partial day grows between runs → overwrite to the newer value.
{
  const existing = [row('2026-07-06', 10, 4, 2, 1)];
  const r = mergeSeriesByDate(existing, [cl('2026-07-06', 3, 2)], [cl('2026-07-06', 14, 6)]);
  eq(r, [row('2026-07-06', 14, 6, 3, 2)], 'A4 partial day overwritten to newer value');
}

// A5: window roll — a date that fell OUT of the 14-day window is preserved.
{
  const existing = [row('2026-06-20', 100, 40, 30, 12), row('2026-07-05', 5, 3, 1, 1)];
  // New window no longer contains 2026-06-20; it re-reports 07-05 and adds 07-06.
  const r = mergeSeriesByDate(existing, [cl('2026-07-06', 4, 3)], [cl('2026-07-05', 5, 3), cl('2026-07-06', 9, 4)]);
  eq(
    r,
    [row('2026-06-20', 100, 40, 30, 12), row('2026-07-05', 5, 3, 0, 0), row('2026-07-06', 9, 4, 4, 3)],
    'A5 out-of-window date preserved; in-window dates re-upserted; result sorted',
  );
  ok(r[0].date === '2026-06-20', 'A5 older-than-window history is NOT lost');
}

// A6: a date with clones but no views (0-activity views omitted by API) → views 0.
{
  const r = mergeSeriesByDate([], [cl('2026-07-01', 3, 2)], []);
  eq(r, [row('2026-07-01', 0, 0, 3, 2)], 'A6 clones-only date → views 0, clones set');
}

// A7: uniques are PER-DAY, never accumulated across days.
{
  const r = mergeSeriesByDate(
    [],
    [],
    [cl('2026-07-01', 100, 50), cl('2026-07-02', 100, 50), cl('2026-07-03', 100, 50)],
  );
  eq(
    r.map((x) => x.unique_views),
    [50, 50, 50],
    'A7 per-day uniques stay [50,50,50] (never cumulative [50,100,150])',
  );
}

// A8: simulate two consecutive daily runs on realistic overlapping windows.
{
  // Day-1 run: window covers 06-30..07-01.
  const day1 = mergeSeriesByDate([], [cl('2026-06-30', 8, 5), cl('2026-07-01', 3, 2)], [
    cl('2026-06-30', 42, 15),
    cl('2026-07-01', 10, 6),
  ]);
  // Day-2 run: window slides to 06-30..07-02; historical days unchanged, 07-02 new.
  const day2 = mergeSeriesByDate(
    day1,
    [cl('2026-06-30', 8, 5), cl('2026-07-01', 3, 2), cl('2026-07-02', 6, 4)],
    [cl('2026-06-30', 42, 15), cl('2026-07-01', 10, 6), cl('2026-07-02', 20, 9)],
  );
  const jun30 = day2.find((r) => r.date === '2026-06-30');
  ok(jun30.views === 42 && jun30.clones === 8, 'A8 overlapping day stays 42/8 across two runs (no double count)');
  ok(day2.length === 3 && day2[2].date === '2026-07-02', 'A8 new day appended, series length grows by 1');
}

// ── B. buildAggregate ────────────────────────────────────────────────────────
section('buildAggregate — cross-repo sum by date');
{
  const repoA = { owner: 'me', repo: 'a', series: [row('2026-07-01', 10, 5, 2, 1), row('2026-07-02', 20, 8, 3, 2)] };
  const repoB = { owner: 'me', repo: 'b', series: [row('2026-07-02', 7, 4, 1, 1), row('2026-07-03', 3, 2, 0, 0)] };
  const agg = buildAggregate([repoA, repoB], '2026-07-06T23:00:00Z');
  eq(
    agg.series,
    [row('2026-07-01', 10, 5, 2, 1), row('2026-07-02', 27, 12, 4, 3), row('2026-07-03', 3, 2, 0, 0)],
    'B1 cross-repo sum per date (07-02 = A+B); uniques summed across repos, not across days',
  );
  ok(agg.generated_at === '2026-07-06T23:00:00Z', 'B2 generated_at passed through');
}

// ── C. buildIndex ────────────────────────────────────────────────────────────
section('buildIndex — manifest');
{
  const reposData = [
    { owner: 'me', repo: 'b', series: [row('2026-07-02', 7, 4, 1, 1), row('2026-07-03', 3, 2, 0, 0)] },
    { owner: 'me', repo: 'a', series: [row('2026-07-01', 10, 5, 2, 1)] },
    { owner: 'me', repo: 'empty', series: [] },
  ];
  const idx = buildIndex(reposData, '2026-07-06T23:00:00Z');
  eq(
    idx.repos.map((r) => r.id),
    ['me__a', 'me__b', 'me__empty'],
    'C1 repos sorted by id (stable color slots)',
  );
  const a = idx.repos.find((r) => r.id === 'me__a');
  ok(a.first_date === '2026-07-01' && a.last_date === '2026-07-01' && a.path === 'repos/me__a.json', 'C2 dates + path');
  const empty = idx.repos.find((r) => r.id === 'me__empty');
  ok(empty.first_date === null && empty.last_date === null, 'C3 empty series → null first/last date');
}

// ── D. keepRepo ──────────────────────────────────────────────────────────────
section('keepRepo — SPEC §4.2 filter');
{
  const cfg = { include_private: false, include_archived: true, include_forks: true };
  const base = { permissions: { push: true }, private: false, archived: false, fork: false };
  ok(keepRepo(base, cfg) === true, 'D1 pushable public repo kept');
  ok(keepRepo({ ...base, permissions: { push: false } }, cfg) === false, 'D2 non-pushable dropped');
  ok(keepRepo({ ...base, private: true }, cfg) === false, 'D3 private dropped (include_private=false)');
  ok(keepRepo({ ...base, private: true }, { ...cfg, include_private: true }) === true, 'D4 private kept when include_private=true');
  ok(keepRepo({ ...base, archived: true }, cfg) === true, 'D5 archived kept (include_archived=true)');
  ok(keepRepo({ ...base, archived: true }, { ...cfg, include_archived: false }) === false, 'D6 archived dropped when excluded');
  ok(keepRepo({ ...base, fork: true }, cfg) === true, 'D7 fork kept (include_forks=true)');
  ok(keepRepo({ ...base, fork: true }, { ...cfg, include_forks: false }) === false, 'D8 fork dropped when excluded');
  // Write/Maintain collaborator: admin=false but push=true → must be kept (not admin-only).
  ok(keepRepo({ permissions: { admin: false, maintain: false, push: true }, private: false, archived: false, fork: false }, cfg) === true, 'D9 Write collaborator (push, not admin) kept');
  ok(keepRepo({ permissions: { admin: false, push: false, pull: true } }, cfg) === false, 'D10 pull-only dropped');
}

// ── E. parseLinkNext ─────────────────────────────────────────────────────────
section('parseLinkNext — pagination Link header');
{
  ok(parseLinkNext(null) === null, 'E1 null header → null');
  ok(parseLinkNext('<https://api.github.com/user/repos?page=1>; rel="prev"') === null, 'E2 no next → null');
  ok(
    parseLinkNext('<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"') ===
      'https://api.github.com/user/repos?page=2',
    'E3 picks the rel="next" url among several',
  );
  ok(
    parseLinkNext('<https://api.github.com/user/repos?per_page=100&page=3>; rel="next"') ===
      'https://api.github.com/user/repos?per_page=100&page=3',
    'E4 handles query params (&) in the url',
  );
  ok(
    parseLinkNext('<https://api.github.com/x?page=4>; rel="last", <https://api.github.com/x?page=2>; rel="next"') ===
      'https://api.github.com/x?page=2',
    'E5 next not required to be first',
  );
}

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(52)}\n${failed === 0 ? '✅ ALL PASSED' : '❌ FAILURES'}: ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

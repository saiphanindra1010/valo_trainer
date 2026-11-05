'use strict';

/**
 * Render the full analysis bundle without Discord.
 *
 * Produces exactly what the bot produces from the same pipeline: dashboard
 * HTML + PNG, per-match death maps, an aggregate map, and the OKF records.
 *
 * Usage:
 *   node scripts/render.js                       # Wick#aim, 20 matches
 *   node scripts/render.js DEMO#1234 20 --demo
 *   node scripts/render.js Wick#aim 20 --out /tmp/coach
 */

const fs = require('node:fs');
const path = require('node:path');

const { fetchRecentMatches, HenrikError, __resetCachesForTests } = require('../dist/data/henrik');
const { demoFetch } = require('../dist/data/demo');
const { summarize, buildAdvanced } = require('../dist/analytics/lite');
const { buildCoachPlan } = require('../dist/analytics/insights');
const { buildDashboard, scoreFromTeam, winRateLabel } = require('../dist/dashboard/report');
const { renderDashboardHtml } = require('../dist/dashboard/html');
const { renderDashboard } = require('../dist/dashboard/renderer');
const { renderMatchHeatmap, renderDeathsByMap } = require('../dist/map/renderer');
const { okfFromMatch, okfFromSummary, okfFromCoachPlan, okfFromClaim } = require('../dist/okf/emit');

const argv = process.argv.slice(2);
const DEMO = argv.includes('--demo');
const outFlag = argv.indexOf('--out');
const args = argv.filter(
  (arg, index) => !arg.startsWith('--') && (outFlag === -1 || index !== outFlag + 1)
);
const riotId = args[0] || process.env.VERIFY_RIOT_ID || 'Wick#aim';
const count = Math.max(1, Math.min(100, Number.parseInt(args[1] || '20', 10) || 20));
const MAX_HEATMAPS = 5;

function slug(value) {
  return String(value).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'player';
}

function writePng(dir, name, buffer) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, buffer);
  return file;
}

async function main() {
  const [name, tag] = riotId.split('#');
  if (!DEMO && (!name || !tag)) throw new Error(`expected Name#TAG, got "${riotId}"`);

  __resetCachesForTests();
  const res = DEMO
    ? demoFetch('DEMO#1234', count)
    : await fetchRecentMatches(name, tag, count, { detailLimit: count });
  const summary = summarize(res.matches);
  const advanced = buildAdvanced(res.matches);
  const plan = buildCoachPlan(summary, advanced);
  const report = buildDashboard(res, summary, advanced, plan);

  const outDir = path.resolve(outFlag !== -1 ? argv[outFlag + 1] : path.join('renders', slug(res.riotId)));
  fs.mkdirSync(outDir, { recursive: true });

  const base = slug(res.riotId);
  const htmlFile = path.join(outDir, `${base}.html`);
  fs.writeFileSync(htmlFile, await renderDashboardHtml(res, report));
  const pngFile = writePng(outDir, `${base}.png`, await renderDashboard(res, report));

  const detailed = res.matches.filter((match) => (match.detail?.deaths.length ?? 0) > 0);
  const heatmapFiles = [];
  for (let i = 0; i < Math.min(detailed.length, MAX_HEATMAPS); i++) {
    const match = detailed[i];
    const buffer = await renderMatchHeatmap(match);
    if (!buffer) continue;
    const id = match.id.replace(/[^a-z0-9]/gi, '').slice(-8) || 'match';
    const name = `deathmap-${slug(match.map)}-${String(i + 1).padStart(2, '0')}-${id}.png`;
    heatmapFiles.push(writePng(outDir, name, buffer));
  }

  const deathsByMap = new Map();
  for (const match of detailed) {
    deathsByMap.set(match.map, (deathsByMap.get(match.map) ?? 0) + (match.detail?.deaths.length ?? 0));
  }
  const topMap = [...deathsByMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (topMap) {
    const mapMatches = detailed.filter((match) => match.map === topMap[0]);
    const buffer = await renderDeathsByMap(topMap[0], mapMatches);
    if (buffer) {
      heatmapFiles.push(writePng(outDir, `deathzones-${slug(topMap[0])}.png`, buffer));
    }
  }

  const records = [
    ...res.matches.map((match) => okfFromMatch(match, res)),
    okfFromSummary(res, summary, advanced),
    okfFromCoachPlan(res, plan),
    ...plan.insights.map((insight) => okfFromClaim(res, insight))
  ];
  const okfFile = path.join(outDir, `${base}.okf.json`);
  fs.writeFileSync(okfFile, JSON.stringify(records, null, 2));

  console.log(`Rendered ${res.riotId}${res.isDemo ? ' (synthetic demo)' : ` (${res.affinity ?? '?'})`}`);
  console.log(
    `${summary.wins}W-${summary.losses}L${summary.draws ? `-${summary.draws}D` : ''} · ` +
      `${winRateLabel(summary)} · K/D ${summary.kd} · ${res.detailMatches}/${res.detailRequested} detailed`
  );
  console.log('');
  console.log(`Dashboard HTML  ${htmlFile}`);
  console.log(`Dashboard PNG   ${pngFile}`);
  for (const file of heatmapFiles) console.log(`Death map       ${file}`);
  console.log(`OKF records     ${okfFile}`);
  if (detailed.length > MAX_HEATMAPS) {
    console.log(`(${detailed.length - MAX_HEATMAPS} detailed matches beyond the first ${MAX_HEATMAPS} were not rendered)`);
  }

  const scores = res.matches
    .slice(0, 5)
    .map((match) => scoreFromTeam(match.team, match.roundScores) ?? '—')
    .join(' · ');
  console.log(`Score sample    ${scores}`);
}

main().catch((error) => {
  if (error instanceof HenrikError) {
    console.error(`[render] ${error.code}: ${error.message}`);
    process.exitCode = error.code === 'rate_limit' ? 2 : 1;
    return;
  }
  console.error('[render] unexpected failure', error);
  process.exitCode = 1;
});

'use strict';

/**
 * Live verification harness.
 *
 * Pulls a real sample through the exact production pipeline, then checks the
 * invariants that matter for accuracy: standard modes only, official death and
 * win totals, draws preserved, sides accounted for, no self-kills, no invented
 * headshot-death flags, and full v4 detail coverage.
 *
 * Usage:
 *   node scripts/verify-live.js                 # Wick#aim, 20 matches
 *   node scripts/verify-live.js Name#TAG 20
 *   node scripts/verify-live.js --demo          # offline synthetic sample
 */

const { fetchRecentMatches, HenrikError, __resetCachesForTests } = require('../dist/data/henrik');
const { demoFetch } = require('../dist/data/demo');
const { summarize, buildAdvanced } = require('../dist/analytics/lite');
const { buildCoachPlan } = require('../dist/analytics/insights');
const { buildDashboard, scoreFromTeam, winRateLabel } = require('../dist/dashboard/report');

const DEMO = process.argv.includes('--demo');
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const riotId = args[0] || process.env.VERIFY_RIOT_ID || 'Wick#aim';
const count = Math.max(1, Math.min(100, Number.parseInt(args[1] || '20', 10) || 20));
const GENERIC_CALLOUTS = new Set(['Site', 'Main', 'Window', 'Link', 'Garden', 'Spawn']);

function fail(failures, message) {
  failures.push(message);
}

function officialWins(match) {
  if (!match.roundScores) return null;
  return match.team === 'red' ? match.roundScores.red : match.roundScores.blue;
}

function validateMatch(match, failures, warnings) {
  const label = `${match.map} ${match.agent} ${match.id.slice(0, 8)}`;
  if (match.queueClass !== 'standard') fail(failures, `${label}: non-standard queue (${match.queueClass})`);
  if (match.won === true && match.outcome !== 'win') fail(failures, `${label}: won=true but outcome=${match.outcome}`);
  if (match.won === false && match.outcome !== 'loss') fail(failures, `${label}: won=false but outcome=${match.outcome}`);
  if (match.won === null && match.outcome !== 'draw' && match.outcome !== 'unknown') {
    fail(failures, `${label}: won=null but outcome=${match.outcome}`);
  }
  if (match.roundScores) {
    if (match.roundScores.red === match.roundScores.blue && match.outcome !== 'draw') {
      fail(failures, `${label}: tied score ${match.roundScores.red}-${match.roundScores.blue} is not a draw`);
    }
    if (match.rounds !== match.roundScores.red + match.roundScores.blue) {
      fail(failures, `${label}: rounds=${match.rounds} but score=${match.roundScores.red}-${match.roundScores.blue}`);
    }
  }
  if (!match.detail) return;

  const detail = match.detail;
  const expectedWins = officialWins(match);
  const selfDeaths = detail.selfDeaths?.length ?? 0;
  if (detail.deaths.length + selfDeaths !== detail.myStats.deaths) {
    fail(
      failures,
      `${label}: ${detail.deaths.length} enemy + ${selfDeaths} self parsed deaths vs ${detail.myStats.deaths} official`
    );
  }
  if ((detail.selfDeaths ?? []).some((death) => death.killerPuuid !== detail.puuid)) {
    fail(failures, `${label}: self-death log contains a death not caused by the player`);
  }
  if (detail.rounds.length !== match.rounds) {
    fail(failures, `${label}: ${detail.rounds.length} parsed rounds vs ${match.rounds} official`);
  }
  if (expectedWins !== null && detail.rounds.filter((round) => round.won).length !== expectedWins) {
    fail(failures, `${label}: parsed wins do not match official ${expectedWins}`);
  }
  if (detail.tradedDeaths + detail.untradedDeaths !== detail.myStats.deaths) {
    fail(failures, `${label}: trade totals do not add up to official deaths`);
  }
  // Team trade/support context must reconcile with the kill feed, not be a guess.
  if (detail.teamTrades) {
    if (detail.teamTrades.tradedDeaths + detail.teamTrades.untradedDeaths !== detail.teamTrades.deaths) {
      fail(failures, `${label}: team trade totals do not add up`);
    }
    if (detail.teamTrades.teammateTradedDeaths > detail.teamTrades.teammateDeaths) {
      fail(failures, `${label}: teammate trades exceed teammate deaths`);
    }
  }
  if (detail.teamSupport) {
    if (detail.teamSupport.supportedDeathsTraded + detail.teamSupport.supportedDeathsUntraded !== detail.teamSupport.deathsWithSupport) {
      fail(failures, `${label}: supported-death trade totals do not add up`);
    }
    if (detail.teamSupport.playerNearbyTrades > detail.teamSupport.playerNearbyDeaths) {
      fail(failures, `${label}: nearby teammate trades exceed nearby deaths`);
    }
  }
  if (detail.deaths.some((death) => death.nearestTeammate && !(death.nearestTeammate.distance >= 0))) {
    fail(failures, `${label}: invalid nearest-teammate distance`);
  }
  if (detail.rounds.filter((round) => round.teamFirstBlood).length !== detail.teamFirstBloods) {
    fail(failures, `${label}: round team-first-blood flags do not sum to the total`);
  }
  if (detail.rounds.filter((round) => round.teamFirstDeath).length !== detail.teamFirstDeaths) {
    fail(failures, `${label}: round team-first-death flags do not sum to the total`);
  }
  if (detail.rounds.some((round) => round.plantTimeMs !== null && round.plantTimeMs !== undefined && !(round.plantTimeMs >= 0))) {
    fail(failures, `${label}: invalid plant time`);
  }
  if (detail.lobby) {
    for (const pct of [detail.lobby.kdPercentile, detail.lobby.acsPercentile]) {
      if (pct !== null && (pct < 0 || pct > 100)) fail(failures, `${label}: lobby percentile out of range`);
    }
  }
  if (detail.deaths.some((death) => death.killerPuuid === detail.puuid)) {
    fail(failures, `${label}: self-kill survived into the death log`);
  }
  if (detail.deaths.some((death) => death.headshot !== undefined)) {
    fail(failures, `${label}: invented per-death headshot field`);
  }
  if (detail.rounds.some((round) => String(round.result ?? '').toLowerCase() === 'surrendered')) {
    fail(failures, `${label}: surrender placeholder survived parsing`);
  }
  const sideRounds = detail.sideSplit.attack.wins + detail.sideSplit.attack.losses + detail.sideSplit.defense.wins + detail.sideSplit.defense.losses;
  if (sideRounds > detail.rounds.length) {
    fail(failures, `${label}: side split has more rounds than the match`);
  }
  const unknownSides = detail.rounds.filter((round) => round.side === 'unknown').length;
  if (unknownSides > 0) {
    warnings.push(`${label}: ${unknownSides}/${detail.rounds.length} rounds have no provable side`);
  }
  if (detail.clutches !== detail.rounds.filter((round) => round.clutch).length) {
    fail(failures, `${label}: clutch total disagrees with rounds`);
  }
  if (detail.aces !== detail.rounds.filter((round) => round.ace).length) {
    fail(failures, `${label}: ace total disagrees with rounds`);
  }
  if (detail.deaths.some((death) => death.callout && GENERIC_CALLOUTS.has(death.callout))) {
    fail(failures, `${label}: bare generic callout label`);
  }
  if (detail.rounds.some((round) => !Number.isFinite(round.round))) {
    fail(failures, `${label}: non-numeric round id`);
  }
}

function printSummary(res, summary, advanced, failures, warnings) {
  console.log('COACH POOL · LIVE VERIFICATION');
  console.log('');
  console.log(`Player:          ${res.riotId}${res.isDemo ? ' (synthetic demo)' : ` (${res.affinity ?? '?'})`}`);
  console.log(`Requested:       ${res.requested} standard matches`);
  console.log(`Loaded:          ${res.matches.length} standard matches`);
  console.log(`Detail coverage: ${res.detailMatches}/${res.detailRequested}`);
  console.log(`Record:          ${summary.wins}W-${summary.losses}L-${summary.draws}D${summary.unknowns ? `-${summary.unknowns}?` : ''}`);
  console.log(`Win rate:        ${winRateLabel(summary)}${summary.winRate === null ? '' : ' (draws excluded)'}`);
  console.log(`K/D/A:           ${summary.kills}/${summary.deaths}/${summary.assists} · K/D ${summary.kd}`);
  console.log(`ACS:             ${summary.avgCombatScore === null ? '—' : summary.avgCombatScore}`);
  if (advanced) {
    console.log(
      `Detail sample:   ${advanced.detailGames} games · ${advanced.detailRounds} rounds · ${advanced.detailDeaths} deaths · ` +
        `${advanced.opening.firstBloods} FB / ${advanced.opening.firstDeaths} FD`
    );
    console.log(
      `Round shape:     ADR ${advanced.adr ?? '—'} · KAST ${advanced.kastPct ?? '—'}% · survival ${
        advanced.survivalPct ?? '—'
      }% · traded ${advanced.trades.tradedPct ?? '—'}%`
    );
    console.log(
      `Sides:           attack ${advanced.sides.attack.wins}-${advanced.sides.attack.losses} · defense ${
        advanced.sides.defense.wins
      }-${advanced.sides.defense.losses}`
    );
    console.log(`Derived wins:    ${advanced.clutches} clutch rounds · ${advanced.aces} aces`);
    console.log(
      `Team ctx:      ${advanced.team.tradedDeaths}/${advanced.team.tradeDeaths} team deaths traded (${advanced.team.tradedPct ?? '—'}%) · supported ${
        advanced.team.supportedDeathsTraded
      }/${advanced.team.deathsWithSupport} (${advanced.team.supportedDeathTradePct ?? '—'}%) · isolated ${advanced.team.isolatedDeaths} (${advanced.team.isolatedPct ?? '—'}%)`
    );
    console.log(
      `Callouts:        ${
        advanced.callouts
          .slice(0, 5)
          .map((callout) => `${callout.callout} ${callout.deaths}`)
          .join(' · ') || 'none'
      }`
    );
  } else {
    console.log('Detail sample:   unavailable');
  }
  console.log('');
  console.log('MATCHES');
  for (const match of res.matches) {
    const score = scoreFromTeam(match.team, match.roundScores) ?? `${match.rounds ?? '?'}r`;
    const detail = match.detail
      ? `${match.detail.deaths.length + (match.detail.selfDeaths?.length ?? 0)} deaths (${match.detail.deaths.length} enemy${
          match.detail.selfDeaths?.length ? ` + ${match.detail.selfDeaths.length} self` : ''
        }) · ${match.detail.rounds.length} rounds`
      : 'summary only';
    console.log(
      `  ${match.outcome.toUpperCase().padEnd(7)} ${match.map.padEnd(9)} ${match.agent.padEnd(9)} ` +
        `${match.kills}/${match.deaths}/${match.assists} · ${score} · ${detail}`
    );
  }
  console.log('');

  if (warnings.length) {
    console.log('WARNINGS');
    for (const warning of warnings) console.log(`  - ${warning}`);
    console.log('');
  }
  if (failures.length) {
    console.log(`FAILED: ${failures.length} invariant${failures.length === 1 ? '' : 's'}`);
    for (const failure of failures) console.log(`  - ${failure}`);
  } else {
    console.log('PASS: all deterministic invariants hold.');
  }
  return failures.length === 0;
}

async function main() {
  __resetCachesForTests();
  const [name, tag] = riotId.split('#');
  if (!DEMO && (!name || !tag)) {
    console.error(`[verify] expected Name#TAG, got "${riotId}"`);
    process.exitCode = 1;
    return;
  }
  let res;
  try {
    res = DEMO ? demoFetch('DEMO#1234', count) : await fetchRecentMatches(name, tag, count, { detailLimit: count });
  } catch (error) {
    if (error instanceof HenrikError) {
      console.error(`[verify] ${error.code}: ${error.message}`);
      process.exitCode = error.code === 'rate_limit' ? 2 : 1;
      return;
    }
    throw error;
  }

  const summary = summarize(res.matches);
  const advanced = buildAdvanced(res.matches);
  const plan = buildCoachPlan(summary, advanced);
  const report = buildDashboard(res, summary, advanced, plan);
  const failures = [];
  const warnings = [];

  if (!res.isDemo && res.requested !== count) fail(failures, `provider returned requested=${res.requested}, wanted ${count}`);
  if (res.matches.length !== count) fail(failures, `loaded ${res.matches.length} standard matches, wanted ${count}`);
  if (res.detailMatches !== res.detailRequested) {
    fail(failures, `detail coverage ${res.detailMatches}/${res.detailRequested}; expected full coverage`);
  }
  if (res.matches.length !== summary.games) fail(failures, 'summary games do not match loaded matches');
  if (new Set(res.matches.map((match) => match.id)).size !== res.matches.length) fail(failures, 'duplicate match ids');
  for (const match of res.matches) validateMatch(match, failures, warnings);
  if (summary.winRate !== null && summary.winRate !== Math.round((summary.wins / (summary.wins + summary.losses)) * 100)) {
    fail(failures, 'win rate is not wins/(wins+losses)');
  }
  if (summary.winRate === null && summary.wins + summary.losses > 0) fail(failures, 'decided games but null win rate');
  if (report.maps.some((map) => map.wr === null && map.wins + map.losses > 0)) {
    fail(failures, 'map win rate null despite decided games');
  }
  if (report.agents.some((agent) => agent.wr === null && agent.wins + agent.losses > 0)) {
    fail(failures, 'agent win rate null despite decided games');
  }

  const ok = printSummary(res, summary, advanced, failures, warnings);
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[verify] unexpected failure', error);
  process.exitCode = 1;
});

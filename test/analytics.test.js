'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { summarize, buildAdvanced } = require('../dist/analytics/lite');
const { buildInsights, buildCoachPlan } = require('../dist/analytics/insights');
const { buildDashboard, winRateLabel, scoreFromTeam } = require('../dist/dashboard/report');
const { buildAiContext } = require('../dist/ai/gemini');
const { winRateLine, recordLine, summaryEmbed } = require('../dist/discord/formatter');
const { okfFromSummary } = require('../dist/okf/emit');
const { parseV4Match, TokenBucket } = require('../dist/data/henrik');
const F = require('./helpers');

function allDrawMatches(count = 3) {
  return Array.from({ length: count }, (_, i) =>
    F.liteMatch({
      id: `draw-${i + 1}`,
      map: 'Ascent',
      agent: 'Omen',
      kills: 15,
      deaths: 15,
      assists: 5,
      score: 4500,
      rounds: 28,
      won: null,
      outcome: 'draw',
      startedAt: `2026-01-0${i + 1}T00:00:00.000Z`,
      roundScores: { red: 14, blue: 14 }
    })
  );
}

function drawDetail() {
  const raw = F.matchFixture('v4-draw.json');
  const stored = F.storedFromV4(raw);
  const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta('Ascent'));
  return F.liteMatch({
    id: stored.id,
    map: stored.map,
    agent: stored.agent,
    kills: stored.kills,
    deaths: stored.deaths,
    assists: stored.assists,
    score: stored.score,
    rounds: stored.rounds,
    won: null,
    outcome: 'draw',
    roundScores: stored.roundScores,
    team: stored.team,
    detail,
    deathsDetail: detail.deaths
  });
}

test('coach plan never shows two spacing/trade insights in one card', () => {
  const match = drawDetail();
  const summary = summarize([match, drawDetail(), drawDetail()]);
  const advanced = buildAdvanced([match]);
  assert.ok(advanced);
  // Force every trade-family trigger plus an economy trigger at once.
  advanced.trades.deaths = 40;
  advanced.trades.tradedDeaths = 4;
  advanced.trades.untradedDeaths = 36;
  advanced.trades.tradedPct = 10;
  advanced.team.deathsWithSupport = 60;
  advanced.team.supportedDeathsTraded = 10;
  advanced.team.supportedDeathsUntraded = 50;
  advanced.team.supportedDeathTradePct = 17;
  advanced.opening.firstBloods = 2;
  advanced.opening.firstDeaths = 18;
  advanced.opening.duels = 20;
  advanced.opening.winRate = 10;
  advanced.economy.full = { rounds: 20, wins: 4, losses: 16, wr: 20 };
  advanced.economy.ecoForce = { rounds: 12, wins: 7, losses: 5, wr: 58 };

  const plan = buildCoachPlan(summary, advanced);
  assert.ok(plan.primary);
  const spacing = new Set(['entry', 'trade', 'team', 'timing']);
  const shown = [plan.primary.category, ...plan.nextChecks.map((i) => i.category)];
  const spacingShown = shown.filter((c) => spacing.has(c));
  assert.equal(spacingShown.length, 1, `expected exactly one spacing insight on the card, got: ${shown.join(', ')}`);
  assert.ok(
    plan.primary.category === 'economy' || plan.nextChecks.some((i) => i.category === 'economy'),
    'economy should surface on the card as a different-family insight'
  );
});

test('advanced aggregates carry resets, lobby percentiles, casts and examples', () => {
  const match = drawDetail();
  const advanced = buildAdvanced([match]);
  assert.ok(advanced);
  const rounds = match.detail.rounds;
  assert.equal(advanced.resetDeaths, rounds.filter((r) => r.myKills > 0 && r.myDeaths > 0).length);
  assert.equal(advanced.lateDeaths, match.detail.deaths.filter((d) => d.timeInRoundMs > 60000).length);
  assert.ok(advanced.lobbyKdPercentile !== null && advanced.lobbyKdPercentile >= 0 && advanced.lobbyKdPercentile <= 100);
  assert.ok(advanced.castsPerRound !== null && advanced.castsPerRound > 0);
  assert.ok(advanced.damagePerKill !== null && advanced.damagePerKill > 0);
  assert.ok(advanced.deathExamples.length > 0);
  assert.equal(advanced.deathExamples[0].map, 'Ascent');
  for (const r of rounds) {
    assert.equal(typeof r.teamFirstBlood, 'boolean');
    assert.ok(r.plantTimeMs === null || r.plantTimeMs >= 0);
  }
  assert.equal(
    rounds.filter((r) => r.teamFirstBlood).length,
    match.detail.teamFirstBloods,
    'round team-first-blood flags must sum to the match total'
  );
});

test('win rate excludes draws instead of counting them as losses', () => {
  const matches = [
    F.liteMatch({ id: 'w', outcome: 'win', won: true, startedAt: '2026-01-03T00:00:00.000Z' }),
    F.liteMatch({ id: 'l', outcome: 'loss', won: false, startedAt: '2026-01-02T00:00:00.000Z' }),
    F.liteMatch({ id: 'd', outcome: 'draw', won: null, startedAt: '2026-01-01T00:00:00.000Z' })
  ];
  const summary = summarize(matches);
  assert.equal(summary.games, 3);
  assert.equal(summary.wins, 1);
  assert.equal(summary.losses, 1);
  assert.equal(summary.draws, 1);
  assert.equal(summary.unknowns, 0);
  assert.equal(summary.winRate, 50);
  assert.equal(summary.maps[0].wr, 50);
  assert.equal(summary.agents[0].wr, 50);
  assert.equal(summary.streak, 'WLD', 'newest-first: win, loss, draw');
  assert.equal(recordLine(summary), '1W-1L-1D');
});

test('zero decided games produce a null win rate and honest labels', () => {
  const matches = allDrawMatches(3);
  const summary = summarize(matches);
  assert.equal(summary.winRate, null);
  assert.equal(summary.maps[0].wr, null);
  assert.equal(summary.agents[0].wr, null);
  assert.equal(winRateLabel(summary), 'no decided games');
  assert.equal(winRateLine(summary), 'no decided games');

  const insights = buildInsights(summary, null);
  assert.ok(insights.length >= 1);
  for (const insight of insights) {
    const text = [
      insight.title,
      insight.claim,
      ...insight.evidence,
      insight.inference,
      insight.drill,
      insight.metric
    ].join(' ');
    assert.ok(!/null%/i.test(text), `null% leaked into: ${text}`);
    assert.ok(!/NaN/.test(text), `NaN leaked into: ${text}`);
    assert.ok(!/undefined/.test(text), `undefined leaked into: ${text}`);
  }
  const combined = insights
    .map((i) =>
      [i.title, i.claim, ...i.evidence, i.inference, i.drill, i.metric].join(' ')
    )
    .join(' ');
  assert.match(combined, /no decided games/i);
});

test('all-draw dashboard does not crash or invent a map leak', () => {
  const matches = allDrawMatches(3);
  const summary = summarize(matches);
  const plan = buildCoachPlan(summary, null);
  const res = F.fetchResult(matches);
  const report = buildDashboard(res, summary, null, plan);

  assert.equal(report.summary.winRate, null);
  assert.equal(report.maps.length, 1);
  assert.equal(report.maps[0].wr, null);
  assert.ok(!/leak/i.test(report.maps[0].tip), report.maps[0].tip);
  assert.equal(report.matchRows.length, 3);
  assert.equal(report.matchRows[0].outcome, 'draw');
  assert.equal(report.matchRows[0].team, 'blue');
  assert.equal(scoreFromTeam(report.matchRows[0].team, report.matchRows[0].roundScores), '14-14');
});

test('score perspective puts the player team first', () => {
  assert.equal(scoreFromTeam('blue', { red: 13, blue: 10 }), '10-13');
  assert.equal(scoreFromTeam('red', { red: 13, blue: 10 }), '13-10');
  assert.equal(scoreFromTeam('unknown', { red: 13, blue: 10 }), '13-10');
  assert.equal(scoreFromTeam(undefined, { red: 13, blue: 10 }), '13-10');
  assert.equal(scoreFromTeam('blue', null), null);
});

test('AI context carries null win rate as plain language, never null%', () => {
  const matches = allDrawMatches(3);
  const summary = summarize(matches);
  const plan = buildCoachPlan(summary, null);
  const context = buildAiContext('what am i doing wrong?', F.fetchResult(matches), summary, null, plan);
  assert.match(context, /no decided games/i);
  assert.ok(!/null%/i.test(context));
  assert.ok(!/NaN/.test(context));
  assert.match(context, /like a person in chat/i);
  assert.ok(!/Label inference/i.test(context), 'chat replies must not use robotic report labels');
});

test('AI prompt sounds human and never invents match counts', () => {
  const { SYSTEM_PROMPT } = require('../dist/ai/prompt');
  assert.match(SYSTEM_PROMPT, /like a chat reply/i);
  assert.ok(!SYSTEM_PROMPT.includes('write "Inference:"'), 'prompt must not force report-style labels');
  assert.ok(!/3-game/i.test(SYSTEM_PROMPT), 'prompt must not plant a sample size the model can echo');
  assert.match(SYSTEM_PROMPT, /mention no match counts/i);
  const noSample = buildAiContext('hello', null, null, null, null);
  assert.match(noSample, /mention any match counts/i);
});

test('Discord summary renders draws without null placeholders', () => {
  const matches = allDrawMatches(3);
  const summary = summarize(matches);
  const embed = summaryEmbed(F.fetchResult(matches), summary, null);
  assert.match(embed.data.description, /no decided games/);
  const maps = embed.data.fields.find((field) => field.name === 'Maps');
  const agents = embed.data.fields.find((field) => field.name === 'Agents');
  assert.ok(maps && agents);
  assert.ok(!/null%/i.test(maps.value));
  assert.ok(!/null%/i.test(agents.value));
  assert.ok(!/NaN/.test(maps.value + agents.value));
});

test('advanced stats from a real draw fixture match the parsed rounds', () => {
  const match = drawDetail();
  const advanced = buildAdvanced([match]);
  assert.ok(advanced);
  assert.equal(advanced.detailGames, 1);
  assert.equal(advanced.detailRounds, 28);
  assert.equal(advanced.detailDeaths, 16);
  assert.equal(advanced.opening.firstBloods, 0);
  assert.equal(advanced.opening.firstDeaths, 3);
  assert.equal(advanced.opening.winRate, 0);
  assert.equal(advanced.clutches, 0);
  assert.equal(advanced.roundsWon, 14);
  assert.equal(advanced.roundsLost, 14);
  assert.equal(advanced.sides.attack.wins, 6);
  assert.equal(advanced.sides.attack.losses, 8);
  assert.equal(advanced.sides.defense.wins, 8);
  assert.equal(advanced.sides.defense.losses, 6);
  assert.equal(advanced.trades.deaths, 16);
  assert.equal(advanced.trades.tradedDeaths + advanced.trades.untradedDeaths, 16);
  assert.equal(typeof advanced.hsHitRate, 'number');
  assert.ok(advanced.hsHitRate >= 0 && advanced.hsHitRate <= 100);
  assert.ok(advanced.adr > 0);
});

test('OKF keeps null win rate as data instead of coercing it', () => {
  const matches = allDrawMatches(3);
  const summary = summarize(matches);
  const record = okfFromSummary(F.fetchResult(matches), summary, null);
  assert.equal(record.data.summary.winRate, null);
  assert.equal(record.data.summary.draws, 3);
});

test('provider rate headers clamp the bucket and reserve in-flight calls', async () => {
  const bucket = new TokenBucket(26, 26);
  await bucket.take();
  assert.equal(bucket.tokens, 25);
  bucket.observe(5, 60);
  assert.equal(bucket.tokens, 4, 'remaining=5 minus one in-flight call');
  bucket.release();
  assert.equal(bucket.tokens, 4);

  const second = new TokenBucket(26, 26);
  await second.take();
  await second.take();
  assert.equal(second.tokens, 24);
  second.observe(30, 60);
  assert.equal(second.tokens, 24, 'a header cannot create tokens');
  second.release();
  second.release();

  const blocked = new TokenBucket(26, 26);
  blocked.observe(0, 2);
  assert.equal(blocked.tokens, 0);
  assert.ok(blocked.blockedUntil > Date.now());
  blocked.observe(null, null);
  assert.equal(blocked.tokens, 0);
});

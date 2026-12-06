'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseOutcome, parseStoredMatch, parseV4Match } = require('../dist/data/henrik');
const { summarize } = require('../dist/analytics/lite');
const { queueClass } = require('../dist/data/modes');
const F = require('./helpers');

test('parseOutcome: draws are null, never losses', () => {
  assert.deepEqual(parseOutcome('blue', { red: 14, blue: 14 }), {
    won: null,
    rounds: 28,
    red: 14,
    blue: 14
  });
  assert.deepEqual(parseOutcome('red', { red: 13, blue: 10 }), {
    won: true,
    rounds: 23,
    red: 13,
    blue: 10
  });
  assert.deepEqual(parseOutcome('blue', { red: 13, blue: 10 }), {
    won: false,
    rounds: 23,
    red: 13,
    blue: 10
  });
  // Some rows use per-side objects and set has_won=false on both sides of a
  // draw. The tied round score must win over that flag.
  assert.deepEqual(
    parseOutcome('blue', {
      red: { rounds_won: 14, rounds_lost: 14, has_won: false },
      blue: { rounds_won: 14, rounds_lost: 14, has_won: false }
    }),
    { won: null, rounds: 28 }
  );
  assert.deepEqual(
    parseOutcome('red', {
      red: { rounds_won: 13, rounds_lost: 10 },
      blue: { rounds_won: 10, rounds_lost: 13 }
    }),
    { won: true, rounds: 23 }
  );
  assert.deepEqual(parseOutcome('blue', {}), { won: null });
});

test('stored draw: outcome, score and win rate stay a draw', () => {
  const row = F.loadFixture('stored-draw.json').data[0];
  const match = parseStoredMatch(row);
  assert.ok(match);
  assert.equal(match.outcome, 'draw');
  assert.equal(match.won, null);
  assert.deepEqual(match.roundScores, { red: 14, blue: 14 });
  assert.equal(match.rounds, 28);
  assert.equal(match.team, 'blue');
  assert.equal(match.agent, 'Omen');

  const summary = summarize([match]);
  assert.equal(summary.games, 1);
  assert.equal(summary.draws, 1);
  assert.equal(summary.wins, 0);
  assert.equal(summary.losses, 0);
  assert.equal(summary.winRate, null);
  assert.equal(summary.maps[0].wr, null);
  assert.equal(summary.agents[0].wr, null);
});

test('stored rows are filtered by queue, not by a team guess', () => {
  assert.equal(queueClass('Competitive'), 'standard');
  assert.equal(queueClass('Unrated'), 'standard');
  assert.equal(queueClass('Deathmatch'), 'deathmatch');
  assert.equal(queueClass('Swiftplay'), 'swiftplay');
  assert.equal(queueClass('Custom'), 'other');
  assert.equal(queueClass('Spike Rush'), 'other');

  const rows = F.loadFixture('stored-matches.json').data;
  const deathmatch = rows.find((row) => row.meta?.mode === 'Deathmatch');
  const match = parseStoredMatch(deathmatch);
  assert.ok(match);
  assert.equal(match.queueClass, 'deathmatch');
});

test('v4 draw fixture: 28 rounds, 14 wins, no invented result', () => {
  const raw = F.matchFixture('v4-draw.json');
  const stored = F.storedFromV4(raw);
  const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta('Ascent'));

  assert.equal(detail.rounds.length, 28);
  assert.equal(detail.rounds.filter((r) => r.won).length, 14);
  assert.equal(detail.rounds.filter((r) => !r.won).length, 14);
  assert.deepEqual(detail.teamScore, { red: 14, blue: 14 });
  assert.equal(detail.team, 'blue');
  assert.equal(detail.myStats.kills, 22);
  assert.equal(detail.myStats.deaths, 16);
  assert.equal(detail.myStats.assists, 6);
  assert.equal(detail.myStats.combatScore, 6561);
  assert.equal(detail.deaths.length, 16);
  assert.equal(detail.clutches, 0);
  assert.equal(detail.aces, 0);

  // The raw kill feed includes one environmental/self row. Official deaths are
  // 16, so the parser must drop the extra row instead of over-counting.
  assert.equal(raw.kills.filter((k) => k.victim?.puuid === F.WICK).length, 17);

  // Additive sides: 6-8 on attack, 8-6 on defense.
  assert.deepEqual(detail.sideSplit, {
    attack: { wins: 6, losses: 8 },
    defense: { wins: 8, losses: 6 }
  });
  assert.equal(
    detail.sideSplit.attack.wins + detail.sideSplit.attack.losses,
    14
  );
  assert.equal(
    detail.sideSplit.defense.wins + detail.sideSplit.defense.losses,
    14
  );

  // v4 does not expose per-death headshots. The parser must not synthesize one.
  assert.ok(detail.deaths.every((death) => death.headshot === undefined));
  // Combined callout labels, not bare "Site"/"Main".
  const labels = new Set(detail.deaths.map((death) => death.callout).filter(Boolean));
  assert.ok(labels.has('B Main'));
  assert.ok(labels.has('Mid Link'));
  assert.ok(labels.has('A Window'));
  assert.ok(!labels.has('Site'));
  assert.ok(!labels.has('Main'));
});

test('v4 surrender fixture: placeholder rounds with stats are excluded', () => {
  const raw = F.matchFixture('v4-surrender.json');
  const stored = F.storedFromV4(raw);
  const placeholders = raw.rounds.filter((round) => round.result === 'Surrendered');
  assert.equal(raw.rounds.length, 16);
  assert.equal(placeholders.length, 3);
  assert.ok(placeholders.every((round) => Array.isArray(round.stats) && round.stats.length === 10));

  const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta('Lotus'));
  assert.equal(detail.rounds.length, 13);
  assert.equal(detail.rounds.filter((round) => round.won).length, 3);
  assert.equal(detail.deaths.length, 11);
  assert.equal(detail.myStats.deaths, 11);
  assert.deepEqual(detail.teamScore, { red: 3, blue: 10 });
  assert.ok(detail.rounds.every((round) => round.result !== 'Surrendered'));
  assert.equal(
    detail.sideSplit.attack.wins + detail.sideSplit.attack.losses + detail.sideSplit.defense.wins + detail.sideSplit.defense.losses,
    13
  );
  assert.equal(detail.clutches, 0);
});

test('official aggregates are canonical and per-round K/D/A reconciles', () => {
  const cases = [
    ['v4-draw.json', 'Ascent', 4386],
    ['v4-surrender.json', 'Lotus', 1867],
    ['v4-selfkill-9deaths.json', 'Ascent', 4969],
    ['v4-selfkill-18deaths.json', 'Sunset', 3998]
  ];

  for (const [fixture, map, officialDamage] of cases) {
    const raw = F.matchFixture(fixture);
    const stored = F.storedFromV4(raw);
    const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta(map));
    const official = raw.players.find((player) => player.puuid === F.WICK).stats;

    assert.equal(detail.myStats.kills, official.kills, `${fixture} official kills`);
    assert.equal(detail.myStats.deaths, official.deaths, `${fixture} official deaths`);
    assert.equal(detail.myStats.assists, official.assists, `${fixture} official assists`);
    assert.equal(detail.myStats.damageDealt, officialDamage, `${fixture} official damage`);
    assert.equal(
      detail.rounds.reduce((sum, round) => sum + round.myKills, 0),
      official.kills,
      `${fixture} round kills`
    );
    assert.equal(
      detail.rounds.reduce((sum, round) => sum + round.myDeaths, 0),
      official.deaths,
      `${fixture} round deaths`
    );
    assert.equal(
      detail.rounds.reduce((sum, round) => sum + round.myAssists, 0),
      official.assists,
      `${fixture} round assists`
    );
  }
});

test('official damage excludes self-damage, while assists on self-kills stay official', () => {
  const draw = F.matchFixture('v4-draw.json');
  const allEventDamage = draw.rounds.reduce((sum, round) => {
    const mine = (round.stats ?? []).find((row) => row.player?.puuid === F.WICK);
    return sum + (mine?.damage_events ?? []).reduce((inner, event) => inner + Number(event.damage ?? 0), 0);
  }, 0);
  assert.equal(allEventDamage, 5385, 'fixture contains 999 self-damage plus 20 self-damage');
  const drawDetail = parseV4Match(draw, F.storedFromV4(draw), F.WICK, F.mapMeta('Ascent'));
  assert.equal(drawDetail.myStats.damageDealt, 4386, 'official damage is used');

  const nine = F.matchFixture('v4-selfkill-9deaths.json');
  const nineDetail = parseV4Match(nine, F.storedFromV4(nine), F.WICK, F.mapMeta('Ascent'));
  assert.equal(nineDetail.myStats.assists, 4);
  assert.equal(
    nineDetail.rounds.filter((round) => round.myAssists > 0).reduce((sum, round) => sum + round.myAssists, 0),
    4,
    'assist on a self-kill is counted because official v4 counts it'
  );
});

test('v4 self-kill fixtures match official death totals', () => {
  const cases = [
    { fixture: 'v4-selfkill-9deaths.json', map: 'Ascent', deaths: 9, clutchRound: 6, clutchCount: 1 },
    { fixture: 'v4-selfkill-18deaths.json', map: 'Sunset', deaths: 18, clutchRound: 12, clutchCount: 1 }
  ];

  for (const entry of cases) {
    const raw = F.matchFixture(entry.fixture);
    const stored = F.storedFromV4(raw);
    const feedDeaths = raw.kills.filter((kill) => kill.victim?.puuid === F.WICK).length;
    const selfKills = raw.kills.filter(
      (kill) => kill.killer?.puuid === F.WICK && kill.victim?.puuid === F.WICK
    );

    assert.equal(feedDeaths, entry.deaths + 1, `${entry.fixture} should contain one filtered row`);
    assert.equal(selfKills.length, 1, `${entry.fixture} should expose the self-kill row`);

    const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta(entry.map));
    assert.equal(detail.deaths.length, entry.deaths);
    assert.equal(detail.myStats.deaths, entry.deaths);
    assert.ok(detail.deaths.every((death) => death.killerPuuid !== F.WICK));
    assert.equal(detail.rounds.filter((round) => round.won).length, 13);
    assert.equal(detail.rounds.length, 22);
    assert.deepEqual(
      detail.rounds.filter((round) => round.clutch).map((round) => round.round),
      [entry.clutchRound]
    );
    assert.equal(detail.clutches, entry.clutchCount);
  }
});

test('every parsed fixture satisfies death and win invariants', () => {
  const cases = [
    ['v4-draw.json', 'Ascent'],
    ['v4-surrender.json', 'Lotus'],
    ['v4-selfkill-9deaths.json', 'Ascent'],
    ['v4-selfkill-18deaths.json', 'Sunset']
  ];

  for (const [fixture, map] of cases) {
    const raw = F.matchFixture(fixture);
    const stored = F.storedFromV4(raw);
    const detail = parseV4Match(raw, stored, F.WICK, F.mapMeta(map));
    const officialWins =
      detail.team === 'red' ? detail.teamScore.red : detail.teamScore.blue;
    assert.equal(detail.deaths.length + detail.selfDeaths.length, detail.myStats.deaths, `${fixture} death invariant`);
    assert.equal(detail.rounds.filter((round) => round.won).length, officialWins, `${fixture} win invariant`);
    assert.equal(detail.myStats.deaths, detail.tradedDeaths + detail.untradedDeaths, `${fixture} trade invariant`);
    assert.equal(detail.teamTrades.tradedDeaths + detail.teamTrades.untradedDeaths, detail.teamTrades.deaths, `${fixture} team trade invariant`);
    assert.equal(
      detail.teamSupport.supportedDeathsTraded + detail.teamSupport.supportedDeathsUntraded,
      detail.teamSupport.deathsWithSupport,
      `${fixture} supported-death invariant`
    );
    assert.ok(detail.teammates.length >= 4, `${fixture} should expose teammate context`);
    assert.ok(detail.deaths.every((death) => death.teammatesAlive === undefined || (death.teammatesAlive >= 0 && death.teammatesInSupportRange >= 0)));
  }
});

test('counted self deaths reconcile instead of silently dropping official deaths', () => {
  // Clone the draw fixture and bump Wick's official deaths by one while
  // keeping his counted self row. This mirrors the live Abyss match where
  // Riot counted a self/environment death (16 enemy + 1 self = 17).
  const raw = JSON.parse(JSON.stringify(F.matchFixture('v4-draw.json')));
  const me = raw.players.find((p) => p.puuid === F.WICK);
  const original = me.stats.deaths;
  me.stats.deaths = original + 1;
  // Move Wick's self row earlier in the round so Riot's counted-death rule
  // (before the round is decided) applies, matching the live Abyss case.
  const selfRow = raw.kills.find((k) => k.killer?.puuid === F.WICK && k.victim?.puuid === F.WICK);
  assert.ok(selfRow, 'fixture should contain the self row');
  selfRow.time_in_round_in_ms = 30000;
  const detail = parseV4Match(raw, F.storedFromV4(raw), F.WICK, F.mapMeta('Ascent'));
  assert.equal(detail.myStats.deaths, original + 1);
  assert.equal(detail.deaths.length + detail.selfDeaths.length, original + 1);
  assert.equal(detail.selfDeaths.length, 1);
  assert.equal(detail.selfDeaths[0].killerPuuid, F.WICK);
  assert.equal(detail.rounds.reduce((sum, r) => sum + r.myDeaths, 0), original + 1);
  assert.equal(detail.tradedDeaths + detail.untradedDeaths, original + 1);
});

test('remake-sized standard rows are flagged, not counted', () => {
  const row = {
    meta: {
      id: 'remake-fixture',
      mode: 'Competitive',
      map: { name: 'Ascent' },
      started_at: '2026-01-01T00:00:00.000Z'
    },
    stats: { puuid: F.WICK, team: 'Blue', character: { name: 'Omen' }, kills: 2, deaths: 2, assists: 0, score: 200 },
    teams: { red: 2, blue: 1 }
  };
  const match = parseStoredMatch(row);
  assert.ok(match);
  assert.equal(match.isRemake, true);
  assert.equal(match.outcome, 'loss');
});

test('empty stored rows are rejected', () => {
  assert.equal(
    parseStoredMatch({
      meta: { id: 'empty-row', mode: 'Competitive' },
      stats: { kills: 0, deaths: 0, assists: 0 },
      teams: {}
    }),
    null
  );
});

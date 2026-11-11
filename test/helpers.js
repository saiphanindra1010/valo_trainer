'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FIXTURES = path.join(__dirname, 'fixtures');
const WICK = '939a6ad3-69ed-54ed-91f4-f0aeacca1280';

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

function matchFixture(name) {
  return loadFixture(name).data;
}

function mapMeta(name) {
  const maps = loadFixture('valorant-maps.json').data;
  const map = maps.find((m) => String(m.displayName).toLowerCase() === String(name).toLowerCase());
  if (!map) throw new Error(`No map fixture for ${name}`);
  return {
    uuid: String(map.uuid ?? ''),
    displayName: String(map.displayName ?? ''),
    splash: String(map.splash ?? ''),
    displayIcon: String(map.displayIcon ?? ''),
    listViewIcon: String(map.listViewIcon ?? ''),
    xMultiplier: Number(map.xMultiplier),
    yMultiplier: Number(map.yMultiplier),
    xScalarToAdd: Number(map.xScalarToAdd),
    yScalarToAdd: Number(map.yScalarToAdd),
    callouts: Array.isArray(map.callouts)
      ? map.callouts.map((c) => ({
          regionName: String(c.regionName ?? ''),
          superRegionName: String(c.superRegionName ?? ''),
          location: { x: Number(c.location.x), y: Number(c.location.y) }
        }))
      : []
  };
}

/**
 * Build the stored-matches row that the real pipeline would pair with a v4
 * payload. Values come only from the payload, so the parser tests do not
 * duplicate hand-written expectations.
 */
function storedFromV4(raw, puuid = WICK) {
  const me = raw.players.find((p) => p.puuid === puuid);
  if (!me) throw new Error(`Player ${puuid} not in fixture`);
  const team = String(me.team_id ?? '').toLowerCase();
  const scores = {};
  for (const entry of raw.teams ?? []) scores[String(entry.team_id).toLowerCase()] = entry.rounds.won;
  const red = Number(scores.red);
  const blue = Number(scores.blue);
  const mine = team === 'red' ? red : blue;
  const theirs = team === 'red' ? blue : red;
  const won = mine === theirs ? null : mine > theirs;
  return {
    id: raw.metadata.match_id,
    map: raw.metadata.map.name,
    agent: me.agent.name,
    mode: raw.metadata.queue?.name ?? 'Competitive',
    queueClass: 'standard',
    kills: me.stats.kills,
    deaths: me.stats.deaths,
    assists: me.stats.assists,
    score: me.stats.score,
    rounds: red + blue,
    won,
    outcome: won === null ? 'draw' : won ? 'win' : 'loss',
    startedAt: raw.metadata.started_at ?? '',
    puuid,
    team: team === 'red' || team === 'blue' ? team : 'unknown',
    roundScores: { red, blue },
    tier: me.tier?.id ?? null,
    rank: me.tier?.name ?? null,
    isRemake: false,
    detail: null,
    deathsDetail: []
  };
}

let nextId = 1;

function liteMatch(overrides = {}) {
  const id = overrides.id ?? `match-${nextId++}`;
  return {
    id,
    map: 'Ascent',
    agent: 'Omen',
    mode: 'Competitive',
    queueClass: 'standard',
    kills: 10,
    deaths: 10,
    assists: 5,
    score: 3000,
    rounds: 20,
    won: true,
    outcome: 'win',
    startedAt: '2026-01-01T00:00:00.000Z',
    team: 'blue',
    roundScores: { red: 10, blue: 13 },
    detail: null,
    deathsDetail: [],
    ...overrides
  };
}

function fetchResult(matches, overrides = {}) {
  return {
    riotId: 'Wick#aim',
    affinity: 'ap',
    matches,
    isDemo: false,
    requested: matches.length,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    excluded: [],
    detailMatches: matches.filter((m) => !!m.detail).length,
    detailRequested: matches.filter((m) => !!m.detail).length,
    ...overrides
  };
}

module.exports = {
  FIXTURES,
  WICK,
  loadFixture,
  matchFixture,
  mapMeta,
  storedFromV4,
  liteMatch,
  fetchResult
};

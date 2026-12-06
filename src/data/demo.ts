import {
  BuyType,
  DeathDetail,
  FetchResult,
  LiteMatch,
  MatchDetail,
  MatchOutcome,
  RoundDetail,
  Side
} from './types';

interface DemoPoint {
  callout: string;
  x: number;
  y: number;
}

interface DemoMap {
  map: string;
  points: DemoPoint[];
}

/**
 * Real valorant-api callout centres. Demo games use these world coordinates so
 * the same verified minimap transform and callout lookup are exercised offline.
 */
const DEMO_MAPS: DemoMap[] = [
  {
    map: 'Ascent',
    points: [
      { callout: 'A Main', x: 5321.6206, y: -4710.1274 },
      { callout: 'A Site', x: 6153.585, y: -6626.2114 },
      { callout: 'A Tree', x: 3980.9062, y: -5938.758 },
      { callout: 'Mid Catwalk', x: 2315.7944, y: -4127.2554 },
      { callout: 'Mid Market', x: 1089.1044, y: -7363.1914 },
      { callout: 'B Main', x: -1983.6713, y: -5840.8125 },
      { callout: 'B Site', x: -2344.065, y: -7548.511 },
      { callout: 'Mid Courtyard', x: 1222.7029, y: -4586.6 }
    ]
  },
  {
    map: 'Haven',
    points: [
      { callout: 'A Long', x: 6209.695, y: -6901.142 },
      { callout: 'A Site', x: 6309.3076, y: -9225.703 },
      { callout: 'A Link', x: 4244.4214, y: -10715.68 },
      { callout: 'Mid Window', x: 1950.2218, y: -5567.912 },
      { callout: 'C Garage', x: 180.07678, y: -7999.5845 },
      { callout: 'B Site', x: 1884.706, y: -9231.335 },
      { callout: 'C Long', x: -3356.814, y: -5990.872 },
      { callout: 'C Site', x: -2378.1328, y: -9010.557 }
    ]
  },
  {
    map: 'Lotus',
    points: [
      { callout: 'A Main', x: 5288.3022, y: 4159.762 },
      { callout: 'A Site', x: 7735.5396, y: 5557.309 },
      { callout: 'A Tree', x: 6149.525, y: 5557.309 },
      { callout: 'B Main', x: 4876.832, y: -47.87195 },
      { callout: 'B Site', x: 6368.0327, y: 668.18317 },
      { callout: 'C Main', x: 5311.2646, y: -3148.162 },
      { callout: 'C Site', x: 6676.6636, y: -4265.876 },
      { callout: 'A Link', x: 6011.0664, y: 2087.6528 }
    ]
  },
  {
    map: 'Bind',
    points: [
      { callout: 'A Short', x: 7983.3467, y: 803.96063 },
      { callout: 'A Site', x: 10747.902, y: 2664.4436 },
      { callout: 'A Bath', x: 9106.541, y: 4449.6587 },
      { callout: 'B Long', x: 7666.669, y: -6512.8022 },
      { callout: 'B Site', x: 11108.108, y: -4831.4585 },
      { callout: 'B Window', x: 8826.788, y: -4309.4116 },
      { callout: 'B Fountain', x: 5737.1484, y: -5390.446 },
      { callout: 'A Cubby', x: 8605.168, y: 174.89832 }
    ]
  },
  {
    map: 'Split',
    points: [
      { callout: 'A Main', x: 6279.9795, y: -4492.833 },
      { callout: 'A Site', x: 6588.6597, y: -6761.131 },
      { callout: 'A Rafters', x: 5434.726, y: -6258.442 },
      { callout: 'Mid Vent', x: 3155.1648, y: -5338.5215 },
      { callout: 'Mid Mail', x: 1155.3333, y: -4808.6436 },
      { callout: 'B Garage', x: -2190.7827, y: -3848.0293 },
      { callout: 'B Site', x: -2167.2456, y: -6264.7715 },
      { callout: 'B Alley', x: -1158.0048, y: -8066.301 }
    ]
  }
];

const AGENTS = ['Jett', 'Reyna', 'Omen', 'Sova', 'Raze', 'Killjoy', 'Phoenix', 'Sage', 'Fade', 'Chamber'];

const AGENT_ROLES: Record<string, string> = {
  Jett: 'Duelist',
  Reyna: 'Duelist',
  Omen: 'Controller',
  Sova: 'Initiator',
  Raze: 'Duelist',
  Killjoy: 'Sentinel',
  Phoenix: 'Duelist',
  Sage: 'Sentinel',
  Fade: 'Initiator',
  Chamber: 'Sentinel'
};
const BUY_PLAN: Exclude<BuyType, 'unknown'>[] = ['full', 'full', 'full', 'force', 'full', 'eco', 'full', 'full'];
const KILL_WEAPONS = ['Vandal', 'Phantom', 'Operator', 'Sheriff', 'Classic'];
const DEATH_WEAPONS = ['Vandal', 'Phantom', 'Operator', 'Sheriff', 'Classic', 'Spectre', 'Judge'];
const ROUND_SCORES: Array<[number, number]> = [
  [13, 10],
  [13, 11],
  [13, 7],
  [13, 3],
  [10, 13],
  [11, 13],
  [7, 13],
  [3, 13],
  [14, 14],
  [13, 9],
  [9, 13]
];

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, values: T[]): T {
  return values[Math.floor(rand() * values.length)];
}

function shuffle<T>(rand: () => number, values: T[]): T[] {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function outcomeFor(won: number, lost: number): { won: boolean | null; outcome: MatchOutcome } {
  if (won === lost) return { won: null, outcome: 'draw' };
  return won > lost ? { won: true, outcome: 'win' } : { won: false, outcome: 'loss' };
}

function loadoutFor(type: Exclude<BuyType, 'unknown'>): number {
  if (type === 'pistol') return 800;
  if (type === 'eco') return 1200;
  if (type === 'force') return 2400;
  return 3900;
}

function buildDemoDetail(
  matchId: string,
  puuid: string,
  map: DemoMap,
  agent: string,
  roundsWon: number,
  roundsLost: number,
  team: 'red' | 'blue',
  rand: () => number
): MatchDetail {
  const totalRounds = roundsWon + roundsLost;
  const firstSide: Side = rand() < 0.5 ? 'attack' : 'defense';
  const roundWins = shuffle(rand, [
    ...Array.from({ length: roundsWon }, () => true),
    ...Array.from({ length: roundsLost }, () => false)
  ]);
  const rounds: RoundDetail[] = [];
  const deaths: DeathDetail[] = [];
  const sideSplit = {
    attack: { wins: 0, losses: 0 },
    defense: { wins: 0, losses: 0 }
  };
  const buyStats: MatchDetail['buyStats'] = {
    pistol: { rounds: 0, wins: 0 },
    eco: { rounds: 0, wins: 0 },
    force: { rounds: 0, wins: 0 },
    full: { rounds: 0, wins: 0 }
  };
  const multikills = { double: 0, triple: 0, quad: 0, ace: 0 };
  const killWeaponCounts = new Map<string, number>();
  let firstBloods = 0;
  let firstDeaths = 0;
  let teamFirstBloods = 0;
  let teamFirstDeaths = 0;
  let tradeKills = 0;
  let tradedDeaths = 0;
  let untradedDeaths = 0;
  let teammateDeaths = 0;
  let teammateTradedDeaths = 0;
  let deathsWithSupport = 0;
  let supportedDeathsTraded = 0;
  let supportedDeathsUntraded = 0;
  let playerNearbyDeaths = 0;
  let playerNearbyTrades = 0;
  let isolatedDeaths = 0;
  let plants = 0;
  let defuses = 0;
  let clutches = 0;
  let aces = 0;
  let killsTotal = 0;
  let deathsTotal = 0;
  let assistsTotal = 0;
  let damageTotal = 0;

  for (let r = 0; r < totalRounds; r++) {
    const won = roundWins[r];
    const side: Side = r < 12 ? firstSide : firstSide === 'attack' ? 'defense' : 'attack';
    const buyType: Exclude<BuyType, 'unknown'> =
      r === 0 || r === 12 ? 'pistol' : pick(rand, BUY_PLAN);
    const teamLoadout = loadoutFor(buyType);
    const myLoadout = teamLoadout - Math.floor(rand() * 250);
    const enemyLoadout = Math.max(0, teamLoadout + Math.round((rand() - 0.5) * 500));
    buyStats[buyType].rounds += 1;
    if (won) buyStats[buyType].wins += 1;
    if (side === 'attack') {
      if (won) sideSplit.attack.wins += 1;
      else sideSplit.attack.losses += 1;
    } else if (side === 'defense') {
      if (won) sideSplit.defense.wins += 1;
      else sideSplit.defense.losses += 1;
    }

    const myKills = rand() < 0.32 ? 0 : rand() < 0.72 ? 1 : rand() < 0.9 ? 2 : rand() < 0.97 ? 3 : 4;
    const myDeaths = rand() < 0.72 ? 1 : 0;
    const myAssists = rand() < 0.35 ? 0 : rand() < 0.75 ? 1 : 2;
    const firstBlood = myKills > 0 && rand() < 0.16;
    const firstDeath = myDeaths === 1 && !firstBlood && rand() < 0.18;
    const deathTraded = myDeaths === 1 && rand() < 0.45;
    // Derived without consuming rand() so the deterministic demo stream (and
    // the exact death markers the tests pin) stays stable.
    const teamFirstBlood = firstBlood || (myKills > 0 && myDeaths === 0);
    const teamFirstDeath = firstDeath || (myDeaths === 1 && myKills === 0);
    if (teamFirstBlood) teamFirstBloods += 1;
    if (teamFirstDeath) teamFirstDeaths += 1;
    if (myDeaths === 1) {
      const support = deathTraded || rand() < 0.35;
      if (support) {
        deathsWithSupport += 1;
        if (deathTraded) supportedDeathsTraded += 1;
        else supportedDeathsUntraded += 1;
      } else {
        isolatedDeaths += 1;
      }
    }
    if (rand() < 0.55) {
      teammateDeaths += 1;
      const mateTraded = rand() < 0.45;
      if (mateTraded) teammateTradedDeaths += 1;
      const support = mateTraded || rand() < 0.35;
      if (support) {
        deathsWithSupport += 1;
        if (mateTraded) supportedDeathsTraded += 1;
        else supportedDeathsUntraded += 1;
      }
      if (rand() < 0.55) {
        playerNearbyDeaths += 1;
        if (rand() < 0.4) playerNearbyTrades += 1;
      }
    }
    killsTotal += myKills;
    deathsTotal += myDeaths;
    assistsTotal += myAssists;
    if (myKills >= 2) {
      if (myKills === 2) multikills.double += 1;
      else if (myKills === 3) multikills.triple += 1;
      else if (myKills === 4) multikills.quad += 1;
      else multikills.ace += 1;
    }
    if (firstBlood) firstBloods += 1;
    if (firstDeath) firstDeaths += 1;
    if (myDeaths === 1) {
      if (deathTraded) tradedDeaths += 1;
      else untradedDeaths += 1;
    }
    if (won && myKills > 0 && rand() < 0.08) tradeKills += 1;
    const plant = won && rand() < 0.07;
    const defuse = won && side === 'defense' && rand() < 0.06;
    const clutch = won && myKills >= 2 && rand() < 0.05;
    const ace = myKills >= 5;
    if (plant) plants += 1;
    if (defuse) defuses += 1;
    if (clutch) clutches += 1;
    if (ace) aces += 1;

    for (let k = 0; k < myKills; k++) {
      const weapon = pick(rand, KILL_WEAPONS);
      killWeaponCounts.set(weapon, (killWeaponCounts.get(weapon) ?? 0) + 1);
    }
    const damage = myKills * (120 + Math.floor(rand() * 80)) + (rand() < 0.4 ? 40 : 0);
    damageTotal += damage;

    if (myDeaths === 1) {
      const point = pick(rand, map.points);
      const weapon = pick(rand, DEATH_WEAPONS);
      const timeInRoundMs = Math.round((firstDeath ? 8 + rand() * 25 : 18 + rand() * 60) * 1000);
      deaths.push({
        x: point.x + (rand() - 0.5) * 260,
        y: point.y + (rand() - 0.5) * 260,
        timeInRoundMs,
        round: r,
        callout: point.callout,
        calloutDistance: Math.round(rand() * 700),
        viewRadians: rand() * Math.PI * 2,
        weapon,
        weaponId: null,
        reason: weapon,
        killerName: 'DemoOpponent#0001',
        killerPuuid: 'demo-opponent',
        killerAgent: pick(rand, AGENTS),
        killerTeam: team === 'red' ? 'blue' : 'red',
        assistants: rand() < 0.2 ? 1 : 0,
        afterPlant: plant && timeInRoundMs > 40000
      });
    }

    const demoPlantSite = plant ? pick(rand, ['A', 'B', 'C']) : null;
    rounds.push({
      round: r,
      won,
      side,
      buyType,
      teamLoadout,
      enemyLoadout,
      myLoadout,
      myKills,
      myDeaths,
      myAssists,
      myDamageToPlayers: damage,
      firstBlood,
      firstDeath,
      teamFirstBlood,
      teamFirstDeath,
      deathTraded,
      kast: myKills > 0 || myAssists > 0 || myDeaths === 0 || deathTraded,
      plant,
      plantSite: demoPlantSite,
      planted: plant,
      roundPlantSite: demoPlantSite,
      plantTimeMs: plant ? 40000 : null,
      defuse,
      clutch,
      ace,
      result: 'Elimination',
      ceremony: clutch ? 'CeremonyClutch' : ace ? 'CeremonyAce' : 'CeremonyDefault'
    });
  }

  const hits = Math.max(killsTotal, Math.round(killsTotal * (2.4 + rand() * 1.4)));
  const headshotHits = Math.min(hits, Math.round(hits * (0.16 + rand() * 0.09)));
  const bodyshotHits = Math.min(hits - headshotHits, Math.round(hits * 0.72));
  const legshotHits = Math.max(0, hits - headshotHits - bodyshotHits);

  const red = team === 'red' ? roundsWon : roundsLost;
  const blue = team === 'red' ? roundsLost : roundsWon;
  const teamDeaths = deathsTotal + teammateDeaths;
  const teamTraded = tradedDeaths + teammateTradedDeaths;
  const mateNames = ['Nova', 'Echo', 'Rift', 'Glow'];
  const mateBaseDeaths = Math.floor(teammateDeaths / mateNames.length);
  const mateBaseSupport = Math.floor(deathsWithSupport / mateNames.length);
  const teammates = mateNames.map((name, index) => ({
    puuid: `demo-mate-${index + 1}`,
    name,
    agent: pick(rand, AGENTS),
    kills: Math.floor(rand() * 18),
    deaths: mateBaseDeaths + (index === 0 ? teammateDeaths % mateNames.length : 0),
    assists: Math.floor(rand() * 12),
    deathsWithSupport: mateBaseSupport + (index === 0 ? deathsWithSupport % mateNames.length : 0),
    supportedDeathsTraded: Math.floor(rand() * Math.max(1, supportedDeathsTraded)),
    deathsNearPlayer: Math.floor(playerNearbyDeaths / mateNames.length),
    playerTrades: Math.floor(playerNearbyTrades / mateNames.length)
  }));

  return {
    matchId,
    puuid,
    team,
    agent,
    agentRole: AGENT_ROLES[agent] ?? null,
    rank: 'Platinum 2',
    rounds,
    sideSplit,
    firstBloods,
    firstDeaths,
    teamFirstBloods,
    teamFirstDeaths,
    teamTrades: {
      deaths: teamDeaths,
      tradedDeaths: teamTraded,
      untradedDeaths: teamDeaths - teamTraded,
      tradeKills: tradeKills + teammateTradedDeaths,
      teammateDeaths,
      teammateTradedDeaths
    },
    teamSupport: {
      deathsWithSupport,
      supportedDeathsTraded,
      supportedDeathsUntraded,
      playerNearbyDeaths,
      playerNearbyTrades,
      isolatedDeaths
    },
    teammates,
    tradeKills,
    tradedDeaths,
    untradedDeaths,
    multikills,
    plants,
    defuses,
    clutches,
    aces,
    deaths,
    selfDeaths: [],
    killWeapons: [...killWeaponCounts.entries()]
      .map(([weapon, kills]) => ({ weapon, kills }))
      .sort((a, b) => b.kills - a.kills || a.weapon.localeCompare(b.weapon)),
    myStats: {
      kills: killsTotal,
      deaths: deathsTotal,
      assists: assistsTotal,
      combatScore: Math.round(damageTotal * 1.25 + killsTotal * 25 + assistsTotal * 10),
      damageDealt: damageTotal,
      damageReceived: Math.round(damageTotal * (0.85 + rand() * 0.3)),
      headshotHits,
      bodyshotHits,
      legshotHits,
      abilityCasts: 12 + Math.floor(rand() * 18)
    },
    economy: {
      spent: Math.round(rounds.reduce((a, rr) => a + (rr.myLoadout ?? 0), 0) * 0.8),
      loadoutAvg: Math.round(rounds.reduce((a, rr) => a + (rr.myLoadout ?? 0), 0) / Math.max(1, rounds.length))
    },
    buyStats,
    teamScore: { red, blue },
    lobby: {
      kdPercentile: Math.max(5, Math.min(95, Math.round((deathsTotal > 0 ? killsTotal / deathsTotal : 1) * 45))),
      acsPercentile: Math.max(5, Math.min(95, Math.round((deathsTotal > 0 ? killsTotal / deathsTotal : 1) * 40 + 10)))
    },
    partySize: 1 + (roundsWon % 2)
  };
}

export function isDemoId(name: string, tag: string): boolean {
  return name.toUpperCase() === 'DEMO';
}

export function generateDemoMatches(riotId: string, count = 20): LiteMatch[] {
  const rand = mulberry32(hashString(riotId));
  const matches: LiteMatch[] = [];
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const map = pick(rand, DEMO_MAPS);
    const agent = pick(rand, AGENTS);
    const [a, b] = pick(rand, ROUND_SCORES);
    const team: 'red' | 'blue' = rand() < 0.5 ? 'red' : 'blue';
    const myRounds = team === 'red' ? a : b;
    const oppRounds = team === 'red' ? b : a;
    const { won, outcome } = outcomeFor(myRounds, oppRounds);
    const id = `demo-${hashString(riotId)}-${i}`;
    const puuid = `demo-puuid-${hashString(riotId)}`;
    const detail = buildDemoDetail(id, puuid, map, agent, myRounds, oppRounds, team, rand);
    if (detail.deaths.length !== detail.myStats.deaths) {
      throw new Error('demo detail invariant failed: death list does not match death count');
    }
    matches.push({
      id,
      map: map.map,
      agent,
      mode: 'Competitive',
      queueClass: 'standard',
      kills: detail.myStats.kills,
      deaths: detail.myStats.deaths,
      assists: detail.myStats.assists,
      score: detail.myStats.combatScore,
      rounds: detail.rounds.length,
      won,
      outcome,
      startedAt: new Date(now - (i + 1) * 36e5 * 7).toISOString(),
      puuid,
      team,
      roundScores: detail.teamScore ?? undefined,
      tier: 16,
      rank: 'Platinum 2',
      isRemake: false,
      detail,
      deathsDetail: detail.deaths
    });
  }
  return matches;
}

export function demoFetch(riotId: string, count = 20): FetchResult {
  const matches = generateDemoMatches(riotId, count);
  return {
    riotId,
    affinity: null,
    matches,
    isDemo: true,
    requested: count,
    fetchedAt: new Date().toISOString(),
    excluded: [],
    detailMatches: matches.length,
    detailRequested: matches.length,
    note: 'Synthetic demo data: deterministic, standard modes only, with full round/death detail.'
  };
}

import { AgentRecord, LiteMatch, MapRecord, PlayerSummary } from '../data/types';
import { AdvancedStats, BuyStats, SideStats, TeammateAggregate, emptyBuy, emptySide, emptyTeamContext } from './types';

const RIFLE_WEAPONS = new Set(['vandal', 'phantom', 'bulldog', 'guardian']);
const PISTOL_WEAPONS = new Set(['classic', 'ghost', 'sheriff', 'shorty', 'frenzy']);
const KNOWN_GUNS = new Set([
  'spectre',
  'stinger',
  'judge',
  'bucky',
  'ares',
  'odin',
  'marshal',
  'outlaw'
]);

function safeNumber(n: unknown): number {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

function pct(wins: number, losses: number): number | null {
  const games = wins + losses;
  return games > 0 ? Math.round((wins / games) * 100) : null;
}

function rankOf(summaryMatches: LiteMatch[]): string | null {
  // Rank is a point-in-time field, so read it from the newest game, not from
  // whatever order the provider happened to return.
  const withRank = [...summaryMatches]
    .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0) || b.id.localeCompare(a.id))
    .find((m) => !!m.rank);
  return withRank?.rank ?? null;
}

export function summarize(matches: LiteMatch[]): PlayerSummary {
  const games = matches.length;
  const wins = matches.filter((m) => m.outcome === 'win').length;
  const losses = matches.filter((m) => m.outcome === 'loss').length;
  const draws = matches.filter((m) => m.outcome === 'draw').length;
  const unknowns = matches.filter((m) => m.outcome === 'unknown').length;
  const kills = matches.reduce((a, m) => a + safeNumber(m.kills), 0);
  const deaths = matches.reduce((a, m) => a + safeNumber(m.deaths), 0);
  const assists = matches.reduce((a, m) => a + safeNumber(m.assists), 0);

  const mapAgg = new Map<string, { games: number; wins: number; losses: number; draws: number }>();
  const agentAgg = new Map<
    string,
    { games: number; wins: number; losses: number; draws: number; kills: number; deaths: number }
  >();
  for (const m of matches) {
    const mr = mapAgg.get(m.map) ?? { games: 0, wins: 0, losses: 0, draws: 0 };
    mr.games += 1;
    if (m.outcome === 'win') mr.wins += 1;
    else if (m.outcome === 'loss') mr.losses += 1;
    else if (m.outcome === 'draw') mr.draws += 1;
    mapAgg.set(m.map, mr);

    const ar =
      agentAgg.get(m.agent) ??
      { games: 0, wins: 0, losses: 0, draws: 0, kills: 0, deaths: 0 };
    ar.games += 1;
    ar.kills += safeNumber(m.kills);
    ar.deaths += safeNumber(m.deaths);
    if (m.outcome === 'win') ar.wins += 1;
    else if (m.outcome === 'loss') ar.losses += 1;
    else if (m.outcome === 'draw') ar.draws += 1;
    agentAgg.set(m.agent, ar);
  }

  const scored = matches.filter((m) => safeNumber(m.score) > 0 && safeNumber(m.rounds) > 0);
  const totalScore = scored.reduce((a, m) => a + safeNumber(m.score), 0);
  const totalRounds = scored.reduce((a, m) => a + safeNumber(m.rounds), 0);
  const avgCombatScore = totalRounds > 0 ? Math.round(totalScore / totalRounds) : null;

  const sorted = [...matches].sort((a, b) => {
    const at = Date.parse(a.startedAt) || 0;
    const bt = Date.parse(b.startedAt) || 0;
    return bt - at || b.id.localeCompare(a.id);
  });

  const wonMatches = matches.filter((m) => m.outcome === 'win');
  const lostMatches = matches.filter((m) => m.outcome === 'loss');
  const kWins = wonMatches.reduce((a, m) => a + safeNumber(m.kills), 0);
  const dWins = wonMatches.reduce((a, m) => a + safeNumber(m.deaths), 0);
  const kLoss = lostMatches.reduce((a, m) => a + safeNumber(m.kills), 0);
  const dLoss = lostMatches.reduce((a, m) => a + safeNumber(m.deaths), 0);
  const kdWins = dWins > 0 ? Number((kWins / dWins).toFixed(2)) : wonMatches.length ? Number(kWins.toFixed(2)) : null;
  const kdLosses =
    dLoss > 0 ? Number((kLoss / dLoss).toFixed(2)) : lostMatches.length ? Number(kLoss.toFixed(2)) : null;

  const detailed = matches.filter((m) => (m.deathsDetail?.length ?? 0) > 0);
  const allDeaths = detailed.flatMap((m) => m.deathsDetail ?? []);
  const times = allDeaths.map((d) => safeNumber(d.timeInRoundMs)).filter((t) => t > 0);
  const avgDeathSec = times.length
    ? Math.round(times.reduce((a, b) => a + b, 0) / times.length / 1000)
    : null;
  const earlyDeathPct = times.length
    ? Math.round((times.filter((t) => t < 30000).length / times.length) * 100)
    : null;

  const closeLosses = lostMatches.filter((m) => safeNumber(m.rounds) >= 24).length;
  const stompLosses = lostMatches.filter((m) => safeNumber(m.rounds) > 0 && safeNumber(m.rounds) <= 16).length;
  const closeWins = wonMatches.filter((m) => safeNumber(m.rounds) >= 24).length;
  const stompWins = wonMatches.filter((m) => safeNumber(m.rounds) > 0 && safeNumber(m.rounds) <= 16).length;

  const maps: MapRecord[] = [...mapAgg.entries()]
    .map(([map, r]) => ({
      map,
      ...r,
      wr: pct(r.wins, r.losses)
    }))
    .sort((a, b) => b.games - a.games || b.wins - a.wins || a.map.localeCompare(b.map));

  const agents: AgentRecord[] = [...agentAgg.entries()]
    .map(([agent, r]) => ({
      agent,
      ...r,
      kd: r.deaths > 0 ? Number((r.kills / r.deaths).toFixed(2)) : r.kills,
      wr: pct(r.wins, r.losses)
    }))
    .sort((a, b) => b.games - a.games || b.wins - a.wins || a.agent.localeCompare(b.agent));

  return {
    games,
    wins,
    losses,
    draws,
    unknowns,
    kills,
    deaths,
    assists,
    kd: deaths > 0 ? Number((kills / deaths).toFixed(2)) : Number(kills.toFixed(2)),
    kda: deaths > 0 ? Number(((kills + assists) / deaths).toFixed(2)) : Number((kills + assists).toFixed(2)),
    avgCombatScore,
    maps,
    agents,
    lastMatch: sorted[0] ?? null,
    winRate: pct(wins, losses),
    kdWins,
    kdLosses,
    avgKills: games ? Number((kills / games).toFixed(1)) : 0,
    avgDeaths: games ? Number((deaths / games).toFixed(1)) : 0,
    avgAssists: games ? Number((assists / games).toFixed(1)) : 0,
    timing: {
      avgDeathSec,
      earlyDeathPct,
      sampleDeaths: allDeaths.length,
      sampleGames: detailed.length
    },
    streak: sorted
      .slice(0, 5)
      .map((m) => (m.outcome === 'win' ? 'W' : m.outcome === 'loss' ? 'L' : m.outcome === 'draw' ? 'D' : '?'))
      .join(''),
    closeLosses,
    stompLosses,
    closeWins,
    stompWins,
    rank: rankOf(matches)
  };
}

function addBuy(target: BuyStats, rounds: number, wins: number): void {
  target.rounds += rounds;
  target.wins += wins;
  target.losses += rounds - wins;
  target.wr = target.rounds ? Math.round((target.wins / target.rounds) * 100) : null;
}

function sideFromStats(wins: number, losses: number): SideStats {
  const rounds = wins + losses;
  return { wins, losses, rounds, wr: rounds ? Math.round((wins / rounds) * 100) : null };
}

function emptyAdvanced(): AdvancedStats {
  return {
    detailGames: 0,
    detailRounds: 0,
    detailDeaths: 0,
    adr: null,
    hsHitRate: null,
    headshotHits: 0,
    totalHits: 0,
    kastPct: null,
    survivalPct: null,
    opening: { firstBloods: 0, firstDeaths: 0, duels: 0, winRate: null, perRound: null },
    trades: { kills: 0, deaths: 0, tradedDeaths: 0, untradedDeaths: 0, tradedPct: null },
    team: emptyTeamContext(),
    sides: { attack: emptySide(), defense: emptySide() },
    economy: {
      pistol: emptyBuy(),
      eco: emptyBuy(),
      force: emptyBuy(),
      full: emptyBuy(),
      ecoForce: emptyBuy(),
      myAvgLoadout: null
    },
    multikills: { double: 0, triple: 0, quad: 0, ace: 0 },
    plants: 0,
    defuses: 0,
    clutches: 0,
    aces: 0,
    labeledDeaths: 0,
    callouts: [],
    firstDeathCallouts: [],
    killedByWeapons: [],
    killWeapons: [],
    roundsWon: 0,
    roundsLost: 0,
    abilityCasts: 0,
    castsPerRound: null,
    damagePerKill: null,
    damageRatio: null,
    resetDeaths: 0,
    resetDeathPct: null,
    lateDeaths: 0,
    lateDeathPct: null,
    firstBloodRoundWinPct: null,
    firstDeathRoundWinPct: null,
    aheadDeaths: 0,
    aheadDeathWinPct: null,
    postPlantDeaths: 0,
    lobbyKdPercentile: null,
    lobbyAcsPercentile: null,
    weaponClasses: { rifle: 0, operator: 0, pistol: 0, ability: 0, other: 0 },
    deathExamples: [],
    role: null,
    trend: { newerKd: null, olderKd: null, delta: null },
    premadeGames: 0,
    premadePct: null
  };
}

export function buildAdvanced(matches: LiteMatch[]): AdvancedStats | null {
  const detailed = matches.filter((m) => !!m.detail);
  if (detailed.length === 0) return null;
  const out = emptyAdvanced();
  out.detailGames = detailed.length;

  let damageDealt = 0;
  let damageRounds = 0;
  let headshotHits = 0;
  let totalHits = 0;
  let kastRounds = 0;
  let survivalRounds = 0;
  let loadoutSum = 0;
  let loadoutCount = 0;
  let teamLoadoutSum = 0;
  let teamLoadoutCount = 0;
  let opponentLoadoutSum = 0;
  let opponentLoadoutCount = 0;
  let weaponKills = 0;
  let playerEnemyDeaths = 0;
  const calloutCounts = new Map<string, number>();
  const firstDeathCalloutCounts = new Map<string, number>();
  const killedByCounts = new Map<string, number>();
  const killWeaponCounts = new Map<string, number>();
  const mateAgg = new Map<string, TeammateAggregate>();
  let damageReceived = 0;
  let detailKills = 0;
  let fbRounds = 0;
  let fbWins = 0;
  let fdRounds = 0;
  let fdWins = 0;
  let aheadDeaths = 0;
  let aheadWins = 0;
  let lobbyKdSum = 0;
  let lobbyKdCount = 0;
  let lobbyAcsSum = 0;
  let lobbyAcsCount = 0;
  const roleCounts = new Map<string, number>();
  const sortedDetailed = [...detailed].sort(
    (x, y) => Date.parse(y.startedAt) - Date.parse(x.startedAt) || y.id.localeCompare(x.id)
  );

  for (const match of detailed) {
    const d = match.detail!;
    const rounds = d.rounds.length;
    out.detailRounds += rounds;
    out.detailDeaths += d.deaths.length + d.selfDeaths.length;
    playerEnemyDeaths += d.deaths.length;
    out.opening.firstBloods += d.firstBloods;
    out.opening.firstDeaths += d.firstDeaths;
    out.team.openingFirstBloods += d.teamFirstBloods;
    out.team.openingFirstDeaths += d.teamFirstDeaths;
    out.trades.kills += d.tradeKills;
    out.trades.tradedDeaths += d.tradedDeaths;
    out.trades.untradedDeaths += d.untradedDeaths;
    out.team.tradeDeaths += d.teamTrades.deaths;
    out.team.tradedDeaths += d.teamTrades.tradedDeaths;
    out.team.untradedDeaths += d.teamTrades.untradedDeaths;
    out.team.teammateDeaths += d.teamTrades.teammateDeaths;
    out.team.teammateTradedDeaths += d.teamTrades.teammateTradedDeaths;
    out.team.tradeKills += d.teamTrades.tradeKills;
    out.team.deathsWithSupport += d.teamSupport.deathsWithSupport;
    out.team.supportedDeathsTraded += d.teamSupport.supportedDeathsTraded;
    out.team.supportedDeathsUntraded += d.teamSupport.supportedDeathsUntraded;
    out.team.playerNearbyDeaths += d.teamSupport.playerNearbyDeaths;
    out.team.playerNearbyTrades += d.teamSupport.playerNearbyTrades;
    out.team.isolatedDeaths += d.teamSupport.isolatedDeaths;
    for (const mate of d.teammates) {
      const agg =
        mateAgg.get(mate.puuid) ??
        ({
          puuid: mate.puuid,
          name: mate.name,
          agent: mate.agent,
          games: 0,
          kills: 0,
          deaths: 0,
          assists: 0,
          deathsWithSupport: 0,
          supportedDeathsTraded: 0,
          deathsNearPlayer: 0,
          playerTrades: 0
        } satisfies TeammateAggregate);
      agg.games += 1;
      agg.kills += mate.kills;
      agg.deaths += mate.deaths;
      agg.assists += mate.assists;
      agg.deathsWithSupport += mate.deathsWithSupport;
      agg.supportedDeathsTraded += mate.supportedDeathsTraded;
      agg.deathsNearPlayer += mate.deathsNearPlayer;
      agg.playerTrades += mate.playerTrades;
      agg.name = mate.name;
      agg.agent = mate.agent;
      mateAgg.set(mate.puuid, agg);
    }
    out.plants += d.plants;
    if (d.partySize > 1) out.premadeGames += 1;
    out.defuses += d.defuses;
    out.clutches += d.clutches;
    out.aces += d.aces;
    out.multikills.double += d.multikills.double;
    out.multikills.triple += d.multikills.triple;
    out.multikills.quad += d.multikills.quad;
    out.multikills.ace += d.multikills.ace;
    out.sides.attack.wins += d.sideSplit.attack.wins;
    out.sides.attack.losses += d.sideSplit.attack.losses;
    out.sides.defense.wins += d.sideSplit.defense.wins;
    out.sides.defense.losses += d.sideSplit.defense.losses;
    out.roundsWon += d.rounds.filter((r) => r.won).length;
    out.roundsLost += d.rounds.filter((r) => !r.won).length;

    headshotHits += d.myStats.headshotHits;
    totalHits += d.myStats.headshotHits + d.myStats.bodyshotHits + d.myStats.legshotHits;
    damageDealt += d.myStats.damageDealt;
    damageReceived += d.myStats.damageReceived;
    detailKills += d.myStats.kills;
    out.abilityCasts += d.myStats.abilityCasts;
    if (d.agentRole) roleCounts.set(d.agentRole, (roleCounts.get(d.agentRole) ?? 0) + 1);
    if (d.lobby.kdPercentile !== null) {
      lobbyKdSum += d.lobby.kdPercentile;
      lobbyKdCount += 1;
    }
    if (d.lobby.acsPercentile !== null) {
      lobbyAcsSum += d.lobby.acsPercentile;
      lobbyAcsCount += 1;
    }
    out.resetDeaths += d.rounds.filter((r) => r.myKills > 0 && r.myDeaths > 0).length;
    for (const r of d.rounds) {
      if (r.teamFirstBlood) {
        fbRounds += 1;
        if (r.won) fbWins += 1;
      }
      if (r.teamFirstDeath) {
        fdRounds += 1;
        if (r.won) fdWins += 1;
      }
    }
    const wonByRound = new Map(d.rounds.map((r) => [r.round, r.won]));
    for (const death of d.deaths) {
      if (
        death.teammatesAlive !== undefined &&
        death.enemiesAlive !== undefined &&
        death.teammatesAlive > death.enemiesAlive
      ) {
        aheadDeaths += 1;
        if (wonByRound.get(death.round)) aheadWins += 1;
      }
    }
    if (out.deathExamples.length < 6) {
      for (const death of d.deaths.slice(0, 2)) {
        if (out.deathExamples.length >= 6) break;
        out.deathExamples.push({
          map: match.map,
          round: death.round,
          sec: Math.round(death.timeInRoundMs / 1000),
          callout: death.callout ?? null
        });
      }
    }
    damageRounds += rounds;
    kastRounds += d.rounds.filter((r) => r.kast).length;
    survivalRounds += d.rounds.filter((r) => r.myDeaths === 0).length;
    for (const type of ['pistol', 'eco', 'force', 'full'] as const) {
      addBuy(out.economy[type], d.buyStats[type].rounds, d.buyStats[type].wins);
    }
    for (const r of d.rounds) {
      if (r.myLoadout !== null && Number.isFinite(r.myLoadout)) {
        loadoutSum += r.myLoadout;
        loadoutCount += 1;
      }
      if (r.enemyLoadout !== null && Number.isFinite(r.enemyLoadout)) {
        opponentLoadoutSum += r.enemyLoadout;
        opponentLoadoutCount += 1;
      }
      if (r.teamLoadout !== null && Number.isFinite(r.teamLoadout)) {
        teamLoadoutSum += r.teamLoadout;
        teamLoadoutCount += 1;
      }
    }
    const firstDeathRounds = new Set(d.rounds.filter((r) => r.firstDeath).map((r) => r.round));
    for (const death of d.deaths) {
      const callout = death.callout?.trim();
      if (callout) {
        calloutCounts.set(callout, (calloutCounts.get(callout) ?? 0) + 1);
        out.labeledDeaths += 1;
        if (firstDeathRounds.has(death.round)) {
          firstDeathCalloutCounts.set(callout, (firstDeathCalloutCounts.get(callout) ?? 0) + 1);
        }
      }
      const weapon = (death.weapon ?? 'Unknown').trim() || 'Unknown';
      killedByCounts.set(weapon, (killedByCounts.get(weapon) ?? 0) + 1);
      if (death.timeInRoundMs > 60000) out.lateDeaths += 1;
      if (death.afterPlant) out.postPlantDeaths += 1;
    }
    for (const kill of d.killWeapons) {
      const weapon = (kill.weapon ?? 'Unknown').trim() || 'Unknown';
      killWeaponCounts.set(weapon, (killWeaponCounts.get(weapon) ?? 0) + kill.kills);
      weaponKills += kill.kills;
    }
  }

  out.headshotHits = headshotHits;
  out.totalHits = totalHits;
  out.hsHitRate = totalHits > 0 ? Math.round((headshotHits / totalHits) * 100) : null;
  out.kastPct = out.detailRounds ? Math.round((kastRounds / out.detailRounds) * 100) : null;
  out.survivalPct = out.detailRounds ? Math.round((survivalRounds / out.detailRounds) * 100) : null;
  out.sides.attack = sideFromStats(out.sides.attack.wins, out.sides.attack.losses);
  out.sides.defense = sideFromStats(out.sides.defense.wins, out.sides.defense.losses);
  out.economy.ecoForce = emptyBuy();
  for (const type of ['eco', 'force'] as const) {
    addBuy(out.economy.ecoForce, out.economy[type].rounds, out.economy[type].wins);
  }
  out.economy.myAvgLoadout = loadoutCount ? Math.round(loadoutSum / loadoutCount) : null;

  out.adr = damageRounds > 0 ? Math.round(damageDealt / damageRounds) : null;
  out.opening.duels = out.opening.firstBloods + out.opening.firstDeaths;
  out.opening.winRate = out.opening.duels
    ? Math.round((out.opening.firstBloods / out.opening.duels) * 100)
    : null;
  out.opening.perRound = out.detailRounds
    ? Number((out.opening.firstBloods / out.detailRounds).toFixed(2))
    : null;
  out.trades.deaths = out.trades.tradedDeaths + out.trades.untradedDeaths;
  out.trades.tradedPct = out.trades.deaths
    ? Math.round((out.trades.tradedDeaths / out.trades.deaths) * 100)
    : null;
  out.team.tradedPct = out.team.tradeDeaths
    ? Math.round((out.team.tradedDeaths / out.team.tradeDeaths) * 100)
    : null;
  out.team.teammateTradedPct = out.team.teammateDeaths
    ? Math.round((out.team.teammateTradedDeaths / out.team.teammateDeaths) * 100)
    : null;
  const teamOpenings = out.team.openingFirstBloods + out.team.openingFirstDeaths;
  out.team.openingWinRate = teamOpenings
    ? Math.round((out.team.openingFirstBloods / teamOpenings) * 100)
    : null;
  out.team.avgLoadout = teamLoadoutCount ? Math.round(teamLoadoutSum / teamLoadoutCount) : null;
  out.team.opponentAvgLoadout = opponentLoadoutCount
    ? Math.round(opponentLoadoutSum / opponentLoadoutCount)
    : null;
  out.team.supportedDeathTradePct = out.team.deathsWithSupport
    ? Math.round((out.team.supportedDeathsTraded / out.team.deathsWithSupport) * 100)
    : null;
  out.team.playerNearbyTradePct = out.team.playerNearbyDeaths
    ? Math.round((out.team.playerNearbyTrades / out.team.playerNearbyDeaths) * 100)
    : null;
  out.team.isolatedPct = playerEnemyDeaths
    ? Math.round((out.team.isolatedDeaths / playerEnemyDeaths) * 100)
    : null;
  out.team.mates = [...mateAgg.values()].sort(
    (a, b) => b.games - a.games || b.kills - a.kills || a.name.localeCompare(b.name)
  );

  out.castsPerRound = out.detailRounds ? Number((out.abilityCasts / out.detailRounds).toFixed(2)) : null;
  out.premadePct = out.detailGames ? Math.round((out.premadeGames / out.detailGames) * 100) : null;
  out.damagePerKill = detailKills > 0 ? Math.round(damageDealt / detailKills) : null;
  out.damageRatio = damageReceived > 0 ? Number((damageDealt / damageReceived).toFixed(2)) : null;
  out.resetDeathPct = playerEnemyDeaths ? Math.round((out.resetDeaths / playerEnemyDeaths) * 100) : null;
  out.lateDeathPct = playerEnemyDeaths ? Math.round((out.lateDeaths / playerEnemyDeaths) * 100) : null;
  out.firstBloodRoundWinPct = fbRounds ? Math.round((fbWins / fbRounds) * 100) : null;
  out.firstDeathRoundWinPct = fdRounds ? Math.round((fdWins / fdRounds) * 100) : null;
  out.aheadDeaths = aheadDeaths;
  out.aheadDeathWinPct = aheadDeaths ? Math.round((aheadWins / aheadDeaths) * 100) : null;
  out.lobbyKdPercentile = lobbyKdCount ? Math.round(lobbyKdSum / lobbyKdCount) : null;
  out.lobbyAcsPercentile = lobbyAcsCount ? Math.round(lobbyAcsSum / lobbyAcsCount) : null;
  out.role = [...roleCounts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null;
  for (const [weapon, kills] of killWeaponCounts) {
    const w = weapon.toLowerCase();
    if (w === 'operator') out.weaponClasses.operator += kills;
    else if (RIFLE_WEAPONS.has(w)) out.weaponClasses.rifle += kills;
    else if (PISTOL_WEAPONS.has(w)) out.weaponClasses.pistol += kills;
    else if (w === 'unknown' || w === 'null') out.weaponClasses.other += kills;
    else if (KNOWN_GUNS.has(w)) out.weaponClasses.other += kills;
    else out.weaponClasses.ability += kills;
  }
  if (sortedDetailed.length >= 4) {
    const half = Math.floor(sortedDetailed.length / 2);
    const kdOf = (list: typeof sortedDetailed): number | null => {
      const k = list.reduce((sum, m) => sum + (m.detail?.myStats.kills ?? 0), 0);
      const d = list.reduce((sum, m) => sum + (m.detail?.myStats.deaths ?? 0), 0);
      return d > 0 ? Number((k / d).toFixed(2)) : null;
    };
    const newerKd = kdOf(sortedDetailed.slice(0, half));
    const olderKd = kdOf(sortedDetailed.slice(half));
    out.trend = {
      newerKd,
      olderKd,
      delta: newerKd !== null && olderKd !== null ? Number((newerKd - olderKd).toFixed(2)) : null
    };
  }

  const totalDeaths = out.detailDeaths || 1;
  const labeledDeaths = out.labeledDeaths || 1;
  out.callouts = [...calloutCounts.entries()]
    .map(([callout, deaths]) => ({
      callout,
      deaths,
      pct: Math.round((deaths / labeledDeaths) * 100)
    }))
    .sort((a, b) => b.deaths - a.deaths || a.callout.localeCompare(b.callout))
    .slice(0, 10);
  out.firstDeathCallouts = [...firstDeathCalloutCounts.entries()]
    .map(([callout, deaths]) => ({ callout, deaths }))
    .sort((a, b) => b.deaths - a.deaths || a.callout.localeCompare(b.callout))
    .slice(0, 5);
  out.killedByWeapons = [...killedByCounts.entries()]
    .map(([weapon, deaths]) => ({ weapon, deaths, pct: Math.round((deaths / totalDeaths) * 100) }))
    .sort((a, b) => b.deaths - a.deaths || a.weapon.localeCompare(b.weapon))
    .slice(0, 8);
  out.killWeapons = [...killWeaponCounts.entries()]
    .map(([weapon, kills]) => ({
      weapon,
      kills,
      pct: weaponKills ? Math.round((kills / weaponKills) * 100) : 0
    }))
    .sort((a, b) => b.kills - a.kills || a.weapon.localeCompare(b.weapon))
    .slice(0, 8);
  return out;
}

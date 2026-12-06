import { AgentRecord, FetchResult, LiteMatch, MapRecord, PlayerSummary } from '../data/types';
import { AdvancedStats, CoachPlan, Insight } from '../analytics/types';
import { config } from '../config';

export interface MapReport extends MapRecord {
  detailGames: number;
  avgDeathSec: number | null;
  earlyDeathPct: number | null;
  topCallout: string | null;
  topCalloutDeaths: number;
  topWeapon: string | null;
  topWeaponDeaths: number;
  tip: string;
}

export interface MatchRow {
  id: string;
  map: string;
  agent: string;
  mode: string;
  outcome: LiteMatch['outcome'];
  won: boolean | null;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  rounds: number | null;
  acs: number | null;
  startedAt: string;
  rank: string | null;
  team: LiteMatch['team'];
  roundScores: { red: number; blue: number } | null;
  hasDetail: boolean;
  detailDeaths: number;
  firstBloods: number | null;
  firstDeaths: number | null;
  tradedDeaths: number | null;
  untradedDeaths: number | null;
  kastPct: number | null;
  adr: number | null;
}

export interface DashboardReport {
  riotId: string;
  affinity: string | null;
  isDemo: boolean;
  generatedAt: string;
  fetchedAt: string;
  requested: number;
  games: number;
  summary: PlayerSummary;
  advanced: AdvancedStats | null;
  plan: CoachPlan;
  maps: MapReport[];
  agents: AgentRecord[];
  matchRows: MatchRow[];
  timing: { avgDeathSec: number | null; earlyDeathPct: number | null; sampleDeaths: number; sampleGames: number };
  killedByWeapons: AdvancedStats['killedByWeapons'];
  killWeapons: AdvancedStats['killWeapons'];
  callouts: AdvancedStats['callouts'];
  firstDeathCallouts: AdvancedStats['firstDeathCallouts'];
  team: AdvancedStats['team'] | null;
  supportRadius: number;
  tradeWindowMs: number;
  insights: Insight[];
  primary: Insight | null;
  nextChecks: Insight[];
  notes: string[];
}

export function buildMapReports(res: FetchResult, summary: PlayerSummary): MapReport[] {
  return summary.maps.map((m) => {
    const mapMatches = res.matches.filter((x) => x.map === m.map);
    const deaths = mapMatches.flatMap((x) => x.detail?.deaths ?? []);
    const times = deaths.map((d) => d.timeInRoundMs).filter((t) => t > 0);
    const avgDeathSec = times.length
      ? Math.round(times.reduce((a, b) => a + b, 0) / times.length / 1000)
      : null;
    const earlyDeathPct = times.length
      ? Math.round((times.filter((t) => t < 30000).length / times.length) * 100)
      : null;
    const callouts = new Map<string, number>();
    for (const d of deaths) {
      if (d.callout) callouts.set(d.callout, (callouts.get(d.callout) ?? 0) + 1);
    }
    const topCallout = [...callouts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? null;
    const weapons = new Map<string, number>();
    for (const d of deaths) {
      const w = (d.weapon ?? 'Unknown').trim() || 'Unknown';
      weapons.set(w, (weapons.get(w) ?? 0) + 1);
    }
    const topWeapon = [...weapons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? null;
    const detailGames = mapMatches.filter((x) => !!x.detail).length;
    let tip = 'Keep the sample growing before changing your map pool.';
    if (m.games >= 4 && m.wr !== null && m.wr <= 33) {
      tip = 'This is a leak in the sample. Use two default setups and review your first death after each game.';
    } else if (earlyDeathPct !== null && earlyDeathPct >= 45 && detailGames > 0) {
      tip = 'Early deaths are high here. Delay first contact by 5 seconds or take it with utility.';
    } else if (topCallout && topCallout[1] >= 3 && topCallout[1] / Math.max(1, deaths.length) >= 0.35) {
      tip = `${topCallout[0]} is your most common death area. Change the first angle you hold or peek.`;
    } else if (m.games >= 3 && m.wr !== null && m.wr >= 60) {
      tip = 'This map is working in the sample. Keep the same setups and entry timing.';
    }
    return {
      ...m,
      detailGames,
      avgDeathSec,
      earlyDeathPct,
      topCallout: topCallout?.[0] ?? null,
      topCalloutDeaths: topCallout?.[1] ?? 0,
      topWeapon: topWeapon?.[0] ?? null,
      topWeaponDeaths: topWeapon?.[1] ?? 0,
      tip
    };
  });
}

function rowFor(m: LiteMatch): MatchRow {
  const rounds = m.rounds && m.rounds > 0 ? m.rounds : null;
  const d = m.detail;
  const kastRounds = d ? d.rounds.filter((r) => r.kast).length : 0;
  return {
    id: m.id,
    map: m.map,
    agent: m.agent,
    mode: m.mode,
    outcome: m.outcome,
    won: m.won,
    kills: m.kills,
    deaths: m.deaths,
    assists: m.assists,
    score: m.score,
    rounds,
    acs: rounds && m.score > 0 ? Math.round(m.score / rounds) : null,
    startedAt: m.startedAt,
    rank: m.rank ?? null,
    team: m.team ?? 'unknown',
    roundScores: m.roundScores ?? null,
    hasDetail: !!d,
    detailDeaths: d ? d.deaths.length + d.selfDeaths.length : 0,
    firstBloods: d?.firstBloods ?? null,
    firstDeaths: d?.firstDeaths ?? null,
    tradedDeaths: d?.tradedDeaths ?? null,
    untradedDeaths: d?.untradedDeaths ?? null,
    kastPct: d && d.rounds.length ? Math.round((kastRounds / d.rounds.length) * 100) : null,
    adr: d && d.rounds.length ? Math.round(d.myStats.damageDealt / d.rounds.length) : null
  };
}

export function buildDashboard(
  res: FetchResult,
  summary: PlayerSummary,
  advanced: AdvancedStats | null,
  plan: CoachPlan
): DashboardReport {
  const maps = buildMapReports(res, summary);
  const matchRows = [...res.matches]
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id))
    .map(rowFor);
  const notes: string[] = [];
  if (res.isDemo) {
    notes.push('Synthetic demo data. Every number is generated deterministically, not pulled from Riot.');
  }
  if (res.excluded.length) {
    notes.push(
      `Excluded from all metrics: ${res.excluded
        .map((e) => `${e.count} ${e.mode}${e.reason === 'remake' ? ' (remake)' : ''}`)
        .join(', ')}.`
    );
  }
  if (res.detailMatches < res.detailRequested) {
    notes.push(
      `Deep round data available for ${res.detailMatches}/${res.detailRequested} recent matches; summary stats still cover all ${summary.games} standard games.`
    );
  }
  if (summary.draws > 0) {
    notes.push(`${summary.draws} draw${summary.draws === 1 ? '' : 's'} counted as draws and excluded from win rate.`);
  }
  if (summary.unknowns > 0) {
    notes.push(`${summary.unknowns} match result${summary.unknowns === 1 ? '' : 's'} could not be determined and are excluded from win rate.`);
  }
  if (summary.games < 10) {
    notes.push(`Small sample: ${summary.games} standard game${summary.games === 1 ? '' : 's'}. Treat map and agent splits as provisional.`);
  }
  const sampleMonths = [...new Set(res.matches.map((m) => (m.startedAt ?? '').slice(0, 7)).filter(Boolean))].sort();
  if (sampleMonths.length > 1) {
    notes.push(
      `Sample spans ${sampleMonths.length} months (${sampleMonths.join(', ')}). Map pools, agents, and metas may differ across patches in that window.`
    );
  }
  if (res.note) notes.push(res.note);

  return {
    riotId: res.riotId,
    affinity: res.affinity,
    isDemo: res.isDemo,
    generatedAt: new Date().toISOString(),
    fetchedAt: res.fetchedAt,
    requested: res.requested,
    games: summary.games,
    summary,
    advanced,
    plan,
    maps,
    agents: summary.agents,
    matchRows,
    timing: summary.timing,
    killedByWeapons: advanced?.killedByWeapons ?? [],
    killWeapons: advanced?.killWeapons ?? [],
    callouts: advanced?.callouts ?? [],
    firstDeathCallouts: advanced?.firstDeathCallouts ?? [],
    team: advanced?.team ?? null,
    supportRadius: config.supportRadius,
    tradeWindowMs: config.tradeWindowMs,
    insights: plan.insights,
    primary: plan.primary,
    nextChecks: plan.nextChecks,
    notes
  };
}

export function recordLabel(s: PlayerSummary): string {
  return `${s.wins}W-${s.losses}L${s.draws ? `-${s.draws}D` : ''}${s.unknowns ? `-${s.unknowns}?` : ''}`;
}

export function winRateLabel(s: PlayerSummary): string {
  return s.winRate === null ? 'no decided games' : `${s.winRate}%`;
}

/**
 * Score from the player's perspective. Stored matches label teams as red/blue;
 * showing raw red-blue on a Blue-side game looks inverted.
 */
export function scoreFromTeam(
  team: string | null | undefined,
  roundScores: { red: number; blue: number } | null | undefined
): string | null {
  if (!roundScores) return null;
  const { red, blue } = roundScores;
  if (team === 'blue') return `${blue}-${red}`;
  if (team === 'red') return `${red}-${blue}`;
  return `${red}-${blue}`;
}

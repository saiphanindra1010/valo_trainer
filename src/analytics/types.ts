import { BuyType, PlayerSummary } from '../data/types';

export interface SideStats {
  wins: number;
  losses: number;
  rounds: number;
  wr: number | null;
}

export interface OpeningStats {
  firstBloods: number;
  firstDeaths: number;
  duels: number;
  /** firstBloods / duels. Null when there were no opening duels. */
  winRate: number | null;
  perRound: number | null;
}

export interface TradeStats {
  kills: number;
  deaths: number;
  tradedDeaths: number;
  untradedDeaths: number;
  /** tradedDeaths / deaths. */
  tradedPct: number | null;
}

export interface BuyStats {
  rounds: number;
  wins: number;
  losses: number;
  wr: number | null;
}

export interface TeammateAggregate {
  puuid: string;
  name: string;
  agent: string;
  games: number;
  kills: number;
  deaths: number;
  assists: number;
  deathsWithSupport: number;
  supportedDeathsTraded: number;
  deathsNearPlayer: number;
  playerTrades: number;
}

export interface TeamContextStats {
  /** Team deaths in the kill feed, including the player. */
  tradeDeaths: number;
  tradedDeaths: number;
  untradedDeaths: number;
  tradedPct: number | null;
  /** Teammate-only deaths; used to separate a team leak from player spacing. */
  teammateDeaths: number;
  teammateTradedDeaths: number;
  teammateTradedPct: number | null;
  tradeKills: number;
  openingFirstBloods: number;
  openingFirstDeaths: number;
  openingWinRate: number | null;
  avgLoadout: number | null;
  opponentAvgLoadout: number | null;
  /** Deaths where a living teammate was within support radius at the kill snapshot. */
  deathsWithSupport: number;
  supportedDeathsTraded: number;
  supportedDeathsUntraded: number;
  supportedDeathTradePct: number | null;
  /** Teammate deaths where the player was alive and within support radius. */
  playerNearbyDeaths: number;
  playerNearbyTrades: number;
  playerNearbyTradePct: number | null;
  /** Player deaths with no living teammate within support radius. */
  isolatedDeaths: number;
  isolatedPct: number | null;
  mates: TeammateAggregate[];
}

export interface AdvancedStats {
  detailGames: number;
  detailRounds: number;
  detailDeaths: number;
  adr: number | null;
  hsHitRate: number | null;
  headshotHits: number;
  totalHits: number;
  kastPct: number | null;
  survivalPct: number | null;
  opening: OpeningStats;
  trades: TradeStats;
  team: TeamContextStats;
  sides: { attack: SideStats; defense: SideStats };
  economy: {
    pistol: BuyStats;
    eco: BuyStats;
    force: BuyStats;
    full: BuyStats;
    ecoForce: BuyStats;
    myAvgLoadout: number | null;
  };
  multikills: { double: number; triple: number; quad: number; ace: number };
  plants: number;
  defuses: number;
  clutches: number;
  aces: number;
  /** Deaths with a nearest-callout label. Denominator for callout percentages. */
  labeledDeaths: number;
  callouts: { callout: string; deaths: number; pct: number }[];
  firstDeathCallouts: { callout: string; deaths: number }[];
  /** Weapons that killed you. */
  killedByWeapons: { weapon: string; deaths: number; pct: number }[];
  /** Weapons you got kills with. */
  killWeapons: { weapon: string; kills: number; pct: number }[];
  roundsWon: number;
  roundsLost: number;
  /** Aggregate ability casts (provider exposes per-match totals, not per-round timing). */
  abilityCasts: number;
  castsPerRound: number | null;
  /** Damage dealt / damage received across detailed matches. */
  damagePerKill: number | null;
  damageRatio: number | null;
  /** Rounds where the player got a kill and then died in the same round. */
  resetDeaths: number;
  resetDeathPct: number | null;
  /** Enemy deaths after 60s in the round. */
  lateDeaths: number;
  lateDeathPct: number | null;
  /** Round win rate when your team got first blood / had the first death. */
  firstBloodRoundWinPct: number | null;
  firstDeathRoundWinPct: number | null;
  /** Deaths while your team was numerically ahead, and rounds won in those cases. */
  aheadDeaths: number;
  aheadDeathWinPct: number | null;
  /** Enemy deaths after the spike was planted. */
  postPlantDeaths: number;
  /** Mean lobby percentile (0-100) for K/D and ACS across detailed matches. */
  lobbyKdPercentile: number | null;
  lobbyAcsPercentile: number | null;
  /** Kill shares by weapon class (classified from v4 weapon names). */
  weaponClasses: { rifle: number; operator: number; pistol: number; ability: number; other: number };
  /** Concrete death examples (map/round/time) so claims can be VOD-checked. */
  deathExamples: { map: string; round: number; sec: number; callout: string | null }[];
  /** Most common agent role in the detailed sample. */
  role: string | null;
  /** Form trend: K/D in the newest half vs older half of detailed matches. */
  trend: { newerKd: number | null; olderKd: number | null; delta: number | null };
  /** Detailed matches where the player queued in a party of 2+. */
  premadeGames: number;
  premadePct: number | null;
}

export type InsightCategory =
  | 'economy'
  | 'side'
  | 'entry'
  | 'trade'
  | 'team'
  | 'map'
  | 'agent'
  | 'timing'
  | 'positioning'
  | 'survivability'
  | 'aim'
  | 'strength'
  | 'sample';

export type Confidence = 'LOW' | 'MEDIUM' | 'HIGH';

export interface Insight {
  id: string;
  category: InsightCategory;
  /** Short label for dashboards. */
  title: string;
  /** Observed fact, written in second person, with exact numbers. */
  claim: string;
  /** Exact observed evidence. Every line should be checkable against the data. */
  evidence: string[];
  /** Clearly labelled reading of the data. Never presented as fact. */
  inference: string;
  /** A concrete thing to do for the next 2-3 games. */
  drill: string;
  /** A measurable success condition. */
  metric: string;
  confidence: Confidence;
  /** e.g. "10 detailed matches, 214 rounds, 128 deaths" */
  sample: string;
  /** Internal ranking score; not shown to users. */
  score: number;
}

export interface CoachPlan {
  summary: PlayerSummary;
  advanced: AdvancedStats | null;
  insights: Insight[];
  primary: Insight | null;
  nextChecks: Insight[];
}

export interface BuyAggregate extends BuyStats {
  type: BuyType;
}

export function emptyBuy(): BuyStats {
  return { rounds: 0, wins: 0, losses: 0, wr: null };
}

export function emptySide(): SideStats {
  return { wins: 0, losses: 0, rounds: 0, wr: null };
}

export function emptyTeamContext(): TeamContextStats {
  return {
    tradeDeaths: 0,
    tradedDeaths: 0,
    untradedDeaths: 0,
    tradedPct: null,
    teammateDeaths: 0,
    teammateTradedDeaths: 0,
    teammateTradedPct: null,
    tradeKills: 0,
    openingFirstBloods: 0,
    openingFirstDeaths: 0,
    openingWinRate: null,
    avgLoadout: null,
    opponentAvgLoadout: null,
    deathsWithSupport: 0,
    supportedDeathsTraded: 0,
    supportedDeathsUntraded: 0,
    supportedDeathTradePct: null,
    playerNearbyDeaths: 0,
    playerNearbyTrades: 0,
    playerNearbyTradePct: null,
    isolatedDeaths: 0,
    isolatedPct: null,
    mates: []
  };
}

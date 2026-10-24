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
}

export type InsightCategory =
  | 'economy'
  | 'side'
  | 'entry'
  | 'trade'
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

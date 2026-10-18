import type { AdvancedStats, CoachPlan, Insight } from '../analytics/types';
import type { FetchResult, LiteMatch, MatchDetail, PlayerSummary } from '../data/types';

/**
 * OKF — Open Knowledge Format (vendor-neutral envelope).
 * Every record is self-describing, portable and checkable against its source.
 */
export type OkfType = 'match' | 'player_summary' | 'coach_plan' | 'claim' | 'media' | 'provenance';

export interface OkfProvenance {
  source: string; // e.g. "henrik:ap", "demo:synthetic", "analytics:lite"
  url?: string;
  fetchedAt: string;
  affinity?: string | null;
}

export interface OkfEvidence {
  ref: string;
  note?: string;
}

export interface OkfRecord<T = unknown> {
  id: string;
  type: OkfType;
  createdAt: string;
  provenance: OkfProvenance;
  /** 0..1. Observed facts are 1; deterministic aggregates are 1; inferences are lower. */
  confidence: number;
  data: T;
  evidence?: OkfEvidence[];
  tags?: string[];
}

export interface OkfMatchData {
  riotId: string;
  matchId: string;
  map: string;
  agent: string;
  mode: string;
  queueClass: LiteMatch['queueClass'];
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  rounds?: number;
  won: boolean | null;
  outcome: LiteMatch['outcome'];
  roundScores?: { red: number; blue: number };
  rank?: string | null;
  isRemake?: boolean;
  startedAt: string;
  detail?: MatchDetail | null;
}

export interface OkfPlayerSummaryData {
  riotId: string;
  affinity: string | null;
  isDemo: boolean;
  summary: PlayerSummary;
  advanced: AdvancedStats | null;
  requested: number;
  fetchedAt: string;
  excluded: FetchResult['excluded'];
  detailMatches: number;
  detailRequested: number;
  note?: string;
}

export interface OkfCoachPlanData {
  riotId: string;
  plan: CoachPlan;
}

export interface OkfClaimData {
  riotId: string;
  category: Insight['category'];
  title: string;
  claim: string;
  kind: 'observed' | 'inference';
  confidence: number;
  confidenceLabel: Insight['confidence'];
  evidence: string[];
  inference: string;
  drill: string;
  metric: string;
  sample: string;
}

export interface OkfMediaData {
  riotId: string;
  url: string;
  mood: 'hype' | 'roast' | 'whiff';
  alt?: string;
}

export function okfId(prefix: string, key: string): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  const hex = (h >>> 0).toString(16).padStart(8, '0');
  return `okf:${prefix}:${hex}`;
}

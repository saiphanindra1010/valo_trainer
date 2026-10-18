import {
  OkfClaimData,
  OkfCoachPlanData,
  OkfMatchData,
  OkfMediaData,
  OkfPlayerSummaryData,
  OkfRecord,
  okfId
} from './types';
import type { AdvancedStats, CoachPlan, Insight } from '../analytics/types';
import type { FetchResult, LiteMatch, PlayerSummary } from '../data/types';

function nowIso(): string {
  return new Date().toISOString();
}

function confidenceValue(label: Insight['confidence']): number {
  return label === 'HIGH' ? 0.9 : label === 'MEDIUM' ? 0.65 : 0.4;
}

function provenance(res: FetchResult, source?: string) {
  const networkUrl = res.isDemo
    ? undefined
    : `https://api.henrikdev.xyz/valorant/v1/stored-matches/${res.affinity ?? 'ap'}/${encodeURIComponent(
        res.riotId.split('#')[0] ?? res.riotId
      )}/${encodeURIComponent(res.riotId.split('#')[1] ?? '')}`;
  return {
    source: source ?? (res.isDemo ? 'demo:synthetic' : `henrik:${res.affinity ?? 'ap'}`),
    url: networkUrl,
    fetchedAt: res.fetchedAt || nowIso(),
    affinity: res.affinity
  };
}

export function okfFromMatch(m: LiteMatch, res: FetchResult): OkfRecord<OkfMatchData> {
  return {
    id: okfId('match', m.id),
    type: 'match',
    createdAt: nowIso(),
    provenance: provenance(res),
    confidence: 1,
    data: {
      riotId: res.riotId,
      matchId: m.id,
      map: m.map,
      agent: m.agent,
      mode: m.mode,
      queueClass: m.queueClass,
      kills: m.kills,
      deaths: m.deaths,
      assists: m.assists,
      score: m.score,
      rounds: m.rounds,
      won: m.won,
      outcome: m.outcome,
      roundScores: m.roundScores,
      rank: m.rank,
      isRemake: m.isRemake,
      startedAt: m.startedAt,
      detail: m.detail ?? null
    },
    tags: ['valorant', res.affinity ?? 'demo', m.map, m.mode, m.outcome]
  };
}

export function okfFromSummary(
  res: FetchResult,
  summary: PlayerSummary,
  advanced: AdvancedStats | null
): OkfRecord<OkfPlayerSummaryData> {
  return {
    id: okfId(
      'player_summary',
      `${res.riotId}:${summary.games}:${summary.wins}:${summary.losses}:${summary.draws}:${summary.kills}:${summary.deaths}`
    ),
    type: 'player_summary',
    createdAt: nowIso(),
    provenance: provenance(res, res.isDemo ? 'demo:synthetic' : 'analytics:lite'),
    confidence: 1,
    data: {
      riotId: res.riotId,
      affinity: res.affinity,
      isDemo: res.isDemo,
      requested: res.requested,
      fetchedAt: res.fetchedAt,
      excluded: res.excluded,
      detailMatches: res.detailMatches,
      detailRequested: res.detailRequested,
      note: res.note,
      summary,
      advanced
    },
    evidence: res.matches.map((m) => ({ ref: okfId('match', m.id), note: `${m.map} ${m.agent} ${m.outcome}` })),
    tags: ['valorant', 'player_summary', res.affinity ?? 'demo']
  };
}

export function okfFromCoachPlan(res: FetchResult, plan: CoachPlan): OkfRecord<OkfCoachPlanData> {
  return {
    id: okfId('coach_plan', `${res.riotId}:${plan.summary.games}:${plan.primary?.id ?? 'none'}`),
    type: 'coach_plan',
    createdAt: nowIso(),
    provenance: provenance(res, 'analytics:insights'),
    confidence: plan.primary ? confidenceValue(plan.primary.confidence) : 0.5,
    data: { riotId: res.riotId, plan },
    tags: ['valorant', 'coach_plan', plan.primary?.category ?? 'sample']
  };
}

export function okfFromClaim(res: FetchResult, insight: Insight): OkfRecord<OkfClaimData> {
  return {
    id: okfId('claim', `${res.riotId}:${insight.id}:${insight.claim}`),
    type: 'claim',
    createdAt: nowIso(),
    provenance: provenance(res, 'analytics:insights'),
    confidence: confidenceValue(insight.confidence),
    data: {
      riotId: res.riotId,
      category: insight.category,
      title: insight.title,
      claim: insight.claim,
      kind: 'inference',
      confidence: confidenceValue(insight.confidence),
      confidenceLabel: insight.confidence,
      evidence: insight.evidence,
      inference: insight.inference,
      drill: insight.drill,
      metric: insight.metric,
      sample: insight.sample
    },
    evidence: insight.evidence.map((e) => ({ ref: okfId('player_summary', res.riotId), note: e })),
    tags: ['valorant', 'claim', insight.confidence.toLowerCase(), insight.category]
  };
}

export function okfFromMedia(res: FetchResult, url: string, mood: 'hype' | 'roast' | 'whiff'): OkfRecord<OkfMediaData> {
  return {
    id: okfId('media', `${res.riotId}:${url}`),
    type: 'media',
    createdAt: nowIso(),
    provenance: provenance(res, 'assets:deadpoolGifs'),
    confidence: 1,
    data: { riotId: res.riotId, url, mood },
    tags: ['valorant', 'media', mood]
  };
}

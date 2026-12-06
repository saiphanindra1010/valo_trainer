import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';
import { SYSTEM_PROMPT } from './prompt';
import type { AdvancedStats, CoachPlan, Insight } from '../analytics/types';
import type { FetchResult, LiteMatch, PlayerSummary } from '../data/types';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

function pct(value: number | null | undefined): string {
  return value === null || value === undefined ? 'n/a' : `${value}%`;
}

function num(value: number | null | undefined): string {
  return value === null || value === undefined ? 'n/a' : String(value);
}

function outcome(m: LiteMatch): string {
  return m.outcome === 'win' ? 'W' : m.outcome === 'loss' ? 'L' : m.outcome === 'draw' ? 'D' : '?';
}

function mapSplit(s: PlayerSummary): string {
  return (
    s.maps
      .map(
        (m) =>
          `${m.map} ${m.wins}W-${m.losses}L${m.draws ? `-${m.draws}D` : ''} (${pct(m.wr)} WR, ${m.games}G)`
      )
      .join('; ') || 'n/a'
  );
}

function agentSplit(s: PlayerSummary): string {
  return (
    s.agents
      .map(
        (a) =>
          `${a.agent} ${a.wins}W-${a.losses}L${a.draws ? `-${a.draws}D` : ''} (${pct(a.wr)} WR, K/D ${a.kd}, ${a.games}G)`
      )
      .join('; ') || 'n/a'
  );
}

function insightBlock(insight: Insight, label: string): string {
  return [
    `${label}: ${insight.title} [${insight.confidence}]`,
    `Observed: ${insight.claim}`,
    `Evidence: ${insight.evidence.join(' | ')}`,
    `Inference: ${insight.inference}`,
    `Drill: ${insight.drill}`,
    `Metric: ${insight.metric}`,
    `Sample: ${insight.sample}`
  ].join('\n');
}

function advancedBlock(a: AdvancedStats): string {
  return [
    `Deep sample: ${a.detailGames} matches, ${a.detailRounds} rounds, ${a.detailDeaths} deaths.`,
    `ADR ${num(a.adr)} (damage per round, includes utility). HS hit rate ${pct(a.hsHitRate)} (${a.headshotHits} headshot hits of ${a.totalHits} total hits; this is hit distribution, not per-death headshots).`,
    `KAST ${pct(a.kastPct)}. Survival ${pct(a.survivalPct)}.`,
    `Opening duels: ${a.opening.firstBloods} first bloods, ${a.opening.firstDeaths} first deaths, ${a.opening.duels} duels, ${pct(
      a.opening.winRate
    )} opening win rate, ${num(a.opening.perRound)} first bloods per round.`,
    `Trades: ${a.trades.tradedDeaths} traded deaths, ${a.trades.untradedDeaths} untraded deaths, ${pct(
      a.trades.tradedPct
    )} traded; ${a.trades.kills} trade kills.`,
    `Team context: ${a.team.tradedDeaths}/${a.team.tradeDeaths} team deaths traded (${pct(
      a.team.tradedPct
    )}); teammate-only ${a.team.teammateTradedDeaths}/${a.team.teammateDeaths} (${pct(
      a.team.teammateTradedPct
    )}). ${a.team.deathsWithSupport} team deaths had a living teammate within support range; ${a.team.supportedDeathsTraded} were traded and ${a.team.supportedDeathsUntraded} were not (${pct(
      a.team.supportedDeathTradePct
    )}). You were within support range for ${a.team.playerNearbyDeaths} teammate deaths and traded ${a.team.playerNearbyTrades} (${pct(
      a.team.playerNearbyTradePct
    )}). ${a.team.isolatedDeaths} of your enemy deaths were isolated (${pct(
      a.team.isolatedPct
    )}). Team openings ${a.team.openingFirstBloods}-${a.team.openingFirstDeaths} (${pct(
      a.team.openingWinRate
    )}). Average team loadout ${num(a.team.avgLoadout)} vs opponent ${num(a.team.opponentAvgLoadout)}.`,
    `Teammates: ${
      a.team.mates
        .map(
          (m) =>
            `${m.name} (${m.agent}) ${m.kills}/${m.deaths}/${m.assists} across ${m.games}G; supported deaths ${m.deathsWithSupport}, traded ${m.supportedDeathsTraded}; your proximity ${m.deathsNearPlayer} deaths, you traded ${m.playerTrades}`
        )
        .join('; ') || 'n/a'
    }. Positions are kill-feed snapshots only, not continuous tracking.`,
    `Role and form: main role ${a.role ?? 'unknown'}. Lobby-relative percentiles (100 = best in lobby): K/D ${num(a.lobbyKdPercentile)}, ACS ${num(a.lobbyAcsPercentile)}. Form trend: newer-half K/D ${num(a.trend.newerKd)} vs older-half ${num(a.trend.olderKd)}.`,
    `Aim and reset shape: damage per kill ${num(a.damagePerKill)}, damage dealt/received ${num(a.damageRatio)}. Kill shares by weapon class: rifle ${a.weaponClasses.rifle}, Operator ${a.weaponClasses.operator}, pistol ${a.weaponClasses.pistol}, ability ${a.weaponClasses.ability}, other ${a.weaponClasses.other}. Rounds where you got a kill then died the same round: ${a.resetDeaths} (${pct(a.resetDeathPct)} of enemy deaths). Deaths after 60s: ${a.lateDeaths} (${pct(a.lateDeathPct)}); after the spike was planted: ${a.postPlantDeaths}.`,
    `Round conversion: team first-blood rounds won ${pct(a.firstBloodRoundWinPct)}; team first-death rounds won ${pct(a.firstDeathRoundWinPct)}. Deaths while your team was numerically ahead: ${a.aheadDeaths}, rounds won then ${pct(a.aheadDeathWinPct)}.`,
    `Ability use (aggregate only, provider gives no per-round timing): ${a.abilityCasts} casts, ${num(a.castsPerRound)} per detailed round.`,
    `Death examples for VOD references: ${a.deathExamples.map((e) => `${e.map} round ${e.round} at ${e.sec}s`).join('; ') || 'n/a'}.`,
    `Attack side ${a.sides.attack.wins}-${a.sides.attack.losses} (${pct(a.sides.attack.wr)}). Defense side ${
      a.sides.defense.wins
    }-${a.sides.defense.losses} (${pct(a.sides.defense.wr)}).`,
    `Economy: pistol ${a.economy.pistol.wins}-${a.economy.pistol.rounds - a.economy.pistol.wins} (${pct(
      a.economy.pistol.wr
    )}); eco ${a.economy.eco.wins}-${a.economy.eco.rounds - a.economy.eco.wins} (${pct(
      a.economy.eco.wr
    )}); force ${a.economy.force.wins}-${a.economy.force.rounds - a.economy.force.wins} (${pct(
      a.economy.force.wr
    )}); full ${a.economy.full.wins}-${a.economy.full.rounds - a.economy.full.wins} (${pct(
      a.economy.full.wr
    )}); eco+force ${a.economy.ecoForce.wins}-${a.economy.ecoForce.rounds - a.economy.ecoForce.wins} (${pct(
      a.economy.ecoForce.wr
    )}). Average loadout ${num(a.economy.myAvgLoadout)}.`,
    `Multikills: ${a.multikills.double} double, ${a.multikills.triple} triple, ${a.multikills.quad} quad, ${a.multikills.ace} ace. Plants ${a.plants}, defuses ${a.defuses}, clutch wins ${a.clutches} (derived 1vX), aces ${a.aces} (5+ kill rounds).`,
    `Deaths by callout: ${
      a.callouts.map((c) => `${c.callout} ${c.deaths} (${c.pct}% of ${a.labeledDeaths} labeled deaths)`).join('; ') || 'n/a'
    }.`,
    `Weapons that killed you: ${a.killedByWeapons.map((w) => `${w.weapon} ${w.deaths} (${w.pct}%)`).join('; ') || 'n/a'}.`,
    `Your kill weapons: ${a.killWeapons.map((w) => `${w.weapon} ${w.kills} (${w.pct}%)`).join('; ') || 'n/a'}.`
  ].join('\n');
}

export function buildAiContext(
  input: string,
  res: FetchResult | null,
  summary: PlayerSummary | null,
  advanced: AdvancedStats | null,
  plan: CoachPlan | null
): string {
  if (!res || !summary) {
    return [
      'NO PLAYER SAMPLE LOADED.',
      `User said: "${input}"`,
      'Answer general Valorant questions normally and casually, like a person in chat. Do not mention any match counts or personal stats at all, because no sample is loaded. Do not ask for a Riot ID unless the user wants personal analysis. Never invent personal stats.'
    ].join('\n');
  }

  const wr = summary.winRate;
  const recent = res.matches
    .slice(0, 10)
    .map(
      (m, i) =>
        `${i + 1}. ${outcome(m)} ${m.map} / ${m.agent} / ${m.kills}-${m.deaths}-${m.assists} / ${
          m.rounds ?? '?'
        } rounds / score ${m.score}${m.detail ? ` / detail deaths ${m.detail.deaths.length}` : ''} / ${
          m.startedAt ? m.startedAt.slice(0, 10) : 'date unknown'
        }`
    )
    .join('\n');

  const deathExamples = res.matches
    .filter((m) => (m.detail?.deaths.length ?? 0) > 0)
    .slice(0, 3)
    .map((m) => {
      const deaths = (m.detail?.deaths ?? [])
        .slice(0, 6)
        .map(
          (d) =>
            `${d.weapon ?? 'unknown'} at ${d.callout ?? 'unlabeled'} round ${d.round} at ${Math.round(
              d.timeInRoundMs / 1000
            )}s; nearest teammate ${d.nearestTeammate ? `${d.nearestTeammate.name} ${d.nearestTeammate.distance}u` : 'none in feed'}, support-range teammates ${d.teammatesInSupportRange ?? '?'}, ${
              d.teammatesAlive ?? '?'
            } teammates alive${d.unavengedWithSupport ? ', untraded with support nearby' : ''}`
        )
        .join(' | ');
      return `${m.map} ${m.agent}: ${deaths}`;
    })
    .join('\n');

  const primary = plan?.primary ? insightBlock(plan.primary, 'PRECOMPUTED PRIMARY INSIGHT') : 'PRECOMPUTED PRIMARY INSIGHT: none.';
  const next = plan?.nextChecks?.length
    ? plan.nextChecks.map((i, idx) => insightBlock(i, `SECONDARY CHECK ${idx + 1}`)).join('\n\n')
    : 'SECONDARY CHECKS: none.';

  return [
    'DETERMINISTIC CONTEXT. Every number below is already computed. Do not recalculate or invent.',
    `Player: ${res.riotId}${res.isDemo ? ' (synthetic demo)' : ` (${res.affinity ?? '?'})`}`,
    `Sample: ${summary.games} standard games, ${summary.wins}W-${summary.losses}L-${summary.draws}D${
      summary.unknowns ? `-${summary.unknowns}?` : ''
    }, ${wr === null ? 'no decided games' : `${wr}% win rate`} (draws excluded), ${summary.kills}K/${
      summary.deaths
    }D/${summary.assists}A, K/D ${summary.kd}, KDA ${summary.kda}.`,
    `K/D in wins ${num(summary.kdWins)}, K/D in losses ${num(summary.kdLosses)}. ACS ${num(summary.avgCombatScore)}. Avg kills/deaths/assists ${summary.avgKills}/${summary.avgDeaths}/${summary.avgAssists}.`,
    `Streak: ${summary.streak}. Close losses (24+ rounds): ${summary.closeLosses}. Stomp losses (16 or fewer rounds): ${summary.stompLosses}. Close wins: ${summary.closeWins}. Stomp wins: ${summary.stompWins}. Rank: ${summary.rank ?? 'unknown'}.`,
    `Timing: average death ${num(summary.timing.avgDeathSec)}s, deaths before 30s ${pct(summary.timing.earlyDeathPct)} across ${summary.timing.sampleDeaths} timed deaths in ${summary.timing.sampleGames} matches.`,
    `Maps: ${mapSplit(summary)}.`,
    `Agents: ${agentSplit(summary)}.`,
    `Data coverage: detail for ${res.detailMatches}/${res.detailRequested} recent matches; ${res.requested} requested. Excluded: ${
      res.excluded.map((e) => `${e.count} ${e.mode}${e.reason === 'remake' ? ' (remake)' : ''}`).join(', ') || 'none'
    }.`,
    advanced ? advancedBlock(advanced) : 'Deep round-level stats: unavailable.',
    primary,
    next,
    'RECENT MATCHES (newest first):',
    recent || 'n/a',
    'DEATH EXAMPLES (exact v4, no headshot-death field):',
    deathExamples || 'n/a',
    `User said: "${input}"`,
    'Answer like a person in chat, not a report: 2-5 short casual sentences, exact numbers from this context woven in naturally, your honest read on why the pattern is happening (you vs the team vs the map), and one concrete thing to try next. No labels, no lists, no headers, no filler openers. Only mention match counts exactly as stated above.'
  ].join('\n');
}

const MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'] as const;

export async function generateNlpReply(
  input: string,
  res: FetchResult | null,
  summary: PlayerSummary | null,
  advanced: AdvancedStats | null,
  plan: CoachPlan | null,
  history: ChatTurn[] = []
): Promise<string | null> {
  if (!config.geminiApiKey) return null;

  const context = buildAiContext(input, res, summary, advanced, plan);
  const contents: { role: string; parts: { text: string }[] }[] = [];
  for (const turn of history.slice(-6)) {
    contents.push({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] });
  }
  contents.push({ role: 'user', parts: [{ text: context }] });

  for (const modelName of MODELS) {
    try {
      const genAI = new GoogleGenerativeAI(config.geminiApiKey);
      const model = genAI.getGenerativeModel({ model: modelName });
      const result = await model.generateContent({
        contents,
        systemInstruction: SYSTEM_PROMPT,
        generationConfig: { temperature: 0.75, topP: 0.9, topK: 40, maxOutputTokens: 850 }
      });
      const text = result.response.text()?.trim();
      if (text) return text.slice(0, 1900);
    } catch (err: any) {
      const message = String(err?.message ?? err);
      if (message.includes('429') || message.includes('503') || message.includes('not found') || message.includes('404')) {
        console.warn(`[gemini] ${modelName} unavailable (${message.slice(0, 120)}), trying next model`);
        continue;
      }
      console.error('[gemini] error:', message.slice(0, 300));
      return null;
    }
  }
  return null;
}

import { LiteMatch, PlayerSummary } from '../data/types';
import { AdvancedStats, CoachPlan, Confidence, Insight } from './types';

function pct(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}

function wrText(value: number | null): string {
  return value === null ? 'no decided games' : `${value}%`;
}

function pctText(value: number | null): string {
  return value === null ? 'not enough data' : `${value}%`;
}

function record(s: PlayerSummary): string {
  return `${s.wins}W-${s.losses}L${s.draws ? `-${s.draws}D` : ''}${s.unknowns ? ` (${s.unknowns} unknown)` : ''}`;
}

function sampleFor(s: PlayerSummary, a: AdvancedStats | null): string {
  if (!a) return `${s.games} standard matches`;
  return `${a.detailGames} detailed matches, ${a.detailRounds} rounds, ${a.detailDeaths} deaths`;
}

function detailSample(s: PlayerSummary, a: AdvancedStats | null): string {
  return a ? `${a.detailRounds} detailed rounds` : `${s.games} matches`;
}

function confidenceFor(sample: number, effect: number, strongSample: number, strongEffect: number): Confidence {
  if (sample >= strongSample && effect >= strongEffect) return 'HIGH';
  if (sample >= Math.max(5, Math.floor(strongSample * 0.6)) && effect >= Math.max(8, Math.floor(strongEffect * 0.6))) {
    return 'MEDIUM';
  }
  return 'LOW';
}

function buyLine(rounds: number, wins: number, wr: number | null, label: string): string {
  return `${label} ${wins}-${rounds - wins}${wr !== null ? ` (${wr}%)` : ''} over ${rounds} rounds`;
}

function baseInsight(
  input: Omit<Insight, 'sample'> & { sample: string }
): Insight {
  return input;
}

export function buildInsights(summary: PlayerSummary, advanced: AdvancedStats | null): Insight[] {
  const insights: Insight[] = [];
  const s = summary;
  const a = advanced;
  const sample = sampleFor(s, a);
  const dsample = detailSample(s, a);
  const overallWr = s.winRate;
  const overallDelta = overallWr === null ? 0 : overallWr - 50;

  if (s.games < 3) return [];

  // 1) Opening duels: the cleanest read on whether first contact is helping.
  if (a && a.opening.duels >= 8 && a.opening.winRate !== null) {
    const { firstBloods, firstDeaths, duels, winRate } = a.opening;
    if (winRate <= 42 || firstDeaths - firstBloods >= 3) {
      const confidence = confidenceFor(duels, 50 - winRate, 20, 20);
      const teamOpenings = a.team.openingFirstBloods + a.team.openingFirstDeaths;
      const teamShare = a.team.openingFirstDeaths > 0 ? pct(firstDeaths, a.team.openingFirstDeaths) : null;
      const teamLeaking = a.team.openingWinRate !== null && a.team.openingWinRate <= 45;
      const role = a.role;
      const supportRole = role === 'Sentinel' || role === 'Controller';
      insights.push(
        baseInsight({
          id: 'entry',
          category: 'entry',
          title: 'Fix first contact',
          claim: `You are losing the opening duel: ${firstBloods} first bloods to ${firstDeaths} first deaths (${winRate}% over ${duels} openings). Your team is ${a.team.openingFirstBloods}-${a.team.openingFirstDeaths} on openings (${wrText(a.team.openingWinRate)}).`,
          evidence: [
            `${firstBloods} first bloods / ${firstDeaths} first deaths in ${dsample}`,
            `Team first bloods / first deaths: ${a.team.openingFirstBloods} / ${a.team.openingFirstDeaths} over ${teamOpenings} team openings`,
            teamShare !== null ? `You took ${teamShare}% of your team's first deaths` : 'Team opening share tracked',
            a.trades.kills ? `${a.trades.kills} trade kills` : `${a.trades.tradedDeaths} of your deaths were traded`,
            ...(a.firstBloodRoundWinPct !== null
              ? [`Rounds your team got first blood: ${a.firstBloodRoundWinPct}% won`]
              : [])
          ],
          inference: teamLeaking
            ? 'First-contact structure is leaking for the team, not just for you. Your openings and your team openings are both under water, so fix the group entry timing before changing individual aim routine.'
            : supportRole
              ? `As a ${role.toLowerCase()}, first contact usually should not fall to you by default, so read this with that in mind: when you are taking the first duel, your setup or your teammate's contact timing is probably off, rather than your aim being the problem.`
              : 'This is an entry pattern, not proof that your aim is bad. Your first contact is either being lost or not being traded, while the team opening record is closer to even.',
          drill: supportRole
            ? 'Next 3 games: do not be the first player into contact unless your utility is already down and a teammate is swinging with you. Play the second angle, call the enemy\'s last position, and trade your entry instead of duelling first.'
            : 'Next 3 games: take first contact only with a flash, drone or a teammate within trade distance. If you are not the entry, hold the second angle and trade instead of peeking first. On attack, send utility first and enter as a pair.',
          metric: 'Win 50% of your next 10 opening duels, or cut first deaths by 30%.',
          confidence,
          sample,
          score: 32 + (50 - winRate) * 0.7 + Math.min(duels, 20) * 0.3
        })
      );
    }
  }

  // 2) Team trades: separate "your spacing" from "nobody is trading".
  if (a && a.team.deathsWithSupport >= 12 && a.team.supportedDeathTradePct !== null) {
    const supported = a.team.deathsWithSupport;
    const untradedSupport = a.team.supportedDeathsUntraded;
    if (a.team.supportedDeathTradePct <= 45 && untradedSupport >= 6) {
      const teamPct = a.team.supportedDeathTradePct;
      const confidence = confidenceFor(supported, 50 - teamPct, 25, 20);
      const nearbyLine =
        a.team.playerNearbyDeaths > 0
          ? `${a.team.playerNearbyTrades} of ${a.team.playerNearbyDeaths} teammate deaths near you were traded by you (${pctText(
              a.team.playerNearbyTradePct
            )})`
          : 'No teammate death had you within support range';
      insights.push(
        baseInsight({
          id: 'team-trade',
          category: 'team',
          title: 'Tighten team trades',
          claim: `Your team traded only ${a.team.supportedDeathsTraded} of ${supported} deaths where another teammate was alive within support range (${teamPct}%).`,
          evidence: [
            `${untradedSupport} supported deaths went untraded`,
            `Team-wide trade rate: ${a.team.tradedDeaths}/${a.team.tradeDeaths} (${pctText(a.team.tradedPct)})`,
            `Teammate-only trade rate: ${a.team.teammateTradedDeaths}/${a.team.teammateDeaths} (${pctText(
              a.team.teammateTradedPct
            )})`,
            nearbyLine,
            `Team openings: ${a.team.openingFirstBloods}-${a.team.openingFirstDeaths} (${wrText(
              a.team.openingWinRate
            )})`,
            ...(a.premadeGames >= Math.max(1, Math.floor(a.detailGames / 2))
              ? [
                  `Premade context: you queued with at least one other player in ${a.premadeGames} of ${a.detailGames} detailed games (${pctText(
                    a.premadePct
                  )}), so part of this pattern is shared queue behaviour, not solo spacing`
                ]
              : [])
          ],
          inference:
            'The team is often close enough to trade but does not convert it. That points to spacing, comms and swing timing as a group problem, not a single player rushing.',
          drill:
            'Next 3 games: when a teammate takes contact, the nearest player calls "trade" and swings within 5 seconds instead of holding the same angle. Play one swing apart, not stacked on the same corner. After a teammate dies, the second player takes the killer\'s last known position immediately.',
          metric: 'Trade at least 55% of supported deaths over the next 15 team deaths.',
          confidence,
          sample,
          score: 30 + (55 - teamPct) * 0.55 + Math.min(supported, 25) * 0.3
        })
      );
    }
  }

  // 3) Untraded deaths: evidence of isolated fights, not a vague "positioning" claim.
  if (a && a.trades.deaths >= 10 && a.trades.tradedPct !== null) {
    const untraded = a.trades.deaths - a.trades.tradedDeaths;
    const untradedPct = 100 - a.trades.tradedPct;
    if (untradedPct >= 55) {
      const confidence = confidenceFor(a.trades.deaths, untradedPct - 45, 25, 20);
      const teamTradeLow = a.team.tradedPct !== null && a.team.tradedPct <= 45;
      const supportUntraded = a.team.supportedDeathsUntraded;
      insights.push(
        baseInsight({
          id: 'trade',
          category: 'trade',
          title: 'Play for the trade',
          claim: `${untraded} of your ${a.trades.deaths} recorded deaths went untraded (${untradedPct}%). Your team's overall trade rate is ${pctText(
            a.team.tradedPct
          )} (${a.team.tradedDeaths}/${a.team.tradeDeaths}).`,
          evidence: [
            `${a.trades.tradedDeaths} deaths traded, ${untraded} untraded`,
            `${a.trades.kills} trade kills for you`,
            `${a.team.deathsWithSupport} team deaths had a teammate in support range; ${supportUntraded} of those went untraded`,
            `${dsample}, ${a.detailDeaths} deaths with v4 detail`
          ],
          inference: teamTradeLow
            ? 'Your team is also slow to trade, so this is not only your positioning. Treat it as a group spacing problem: you and your teammates are not close enough to punish the same fight.'
            : 'You are often dying in fights your team cannot immediately punish. That is a spacing and timing problem more than an aim problem.',
          drill:
            'Next 3 games: play within five seconds of a teammate. When they take contact, swing with them. Do not hold a solo lane or dry-peek a second angle after a kill. If you are the second player, pre-aim the killer\'s last position and swing immediately after your teammate dies.',
          metric: 'Get untraded deaths below 55% over your next 10 deaths.',
          confidence,
          sample,
          score: 28 + (untradedPct - 45) * 0.6 + Math.min(a.trades.deaths, 30) * 0.25
        })
      );
    }
  }

  // 4) Economy conversion. Round-level data, so this is strong evidence when it triggers.
  if (a && a.economy.full.rounds >= 8 && a.economy.ecoForce.rounds >= 5) {
    const full = a.economy.full;
    const eco = a.economy.ecoForce;
    if (full.wr !== null && eco.wr !== null && (full.wr <= 42 || eco.wr - full.wr >= 15)) {
      const delta = eco.wr - full.wr;
      const confidence = confidenceFor(full.rounds + eco.rounds, Math.max(50 - full.wr, delta), 30, 20);
      insights.push(
        baseInsight({
          id: 'economy',
          category: 'economy',
          title: 'Convert full buys',
          claim: `Full buys: ${full.wr}% (${full.wins}-${full.rounds - full.wins}). Eco/force: ${eco.wr}% (${eco.wins}-${eco.rounds - eco.wins}).`,
          evidence: [
            buyLine(full.rounds, full.wins, full.wr, 'Full buy'),
            buyLine(eco.rounds, eco.wins, eco.wr, 'Eco/force'),
            a.economy.myAvgLoadout !== null ? `Your average loadout value: ${a.economy.myAvgLoadout}` : 'Loadout values parsed from v4'
          ],
          inference:
            delta > 0
              ? 'Your cheap rounds are converting better than your full buys. Inference: the leak is execution and utility usage on full buys, not money.'
              : 'Your full-buy conversion is the leak. Inference: you are losing rounds where you have the economic advantage.',
          drill:
            'Next 3 games: on full buys, group 4 or more and hit one site with at least two pieces of utility. No staggered solo entries. On saves, stay grouped and force one close-range fight instead of trickling in.',
          metric: 'Win at least 50% of your next 10 full-buy rounds.',
          confidence,
          sample,
          score: 31 + Math.max(0, 50 - full.wr) + Math.max(0, delta) * 0.5
        })
      );
    }
  }

  // 3a2) Eco/force rounds leaking even when full buys are fine. This is the
  // opposite pattern to the block above and needs its own trigger, otherwise
  // a player can bleed rounds on cheap buys while looking "fine" overall.
  if (
    a &&
    !insights.some((i) => i.category === 'economy') &&
    a.economy.ecoForce.rounds >= 8 &&
    a.economy.ecoForce.wr !== null &&
    a.economy.ecoForce.wr <= 38 &&
    a.economy.full.wr !== null &&
    a.economy.full.wr > a.economy.ecoForce.wr
  ) {
    const eco = a.economy.ecoForce;
    const ecoWr = eco.wr ?? 0;
    insights.push(
      baseInsight({
        id: 'economy-eco',
        category: 'economy',
        title: 'Fix eco and force rounds',
        claim: `Eco/force rounds: ${eco.wins}-${eco.rounds - eco.wins} (${ecoWr}%) over ${eco.rounds} rounds, against ${a.economy.full.wr}% on full buys.`,
        evidence: [
          buyLine(eco.rounds, eco.wins, eco.wr, 'Eco/force'),
          buyLine(a.economy.full.rounds, a.economy.full.wins, a.economy.full.wr, 'Full buy'),
          a.economy.myAvgLoadout !== null ? `Your average loadout value: ${a.economy.myAvgLoadout}` : 'Loadout values parsed from v4'
        ],
        inference:
          'Your full buys convert but your cheap rounds do not. That usually means eco rounds are being treated as throwaway rounds instead of one grouped, close-range fight, so the enemy banks ults and rifles for free.',
        drill:
          'Next 3 games: on ecos, buy as a team plan, not five separate saves. Pick one close-range fight together (shotguns/Stingers in a choke), or fully save with intent and play for exits as a group. On forces, agree the one site and the utility combo before the round starts.',
        metric: 'Win at least 40% of your next 10 eco/force rounds.',
        confidence: confidenceFor(eco.rounds, 50 - ecoWr, 25, 15),
        sample,
        score: 30 + (45 - ecoWr) * 0.7 + Math.min(eco.rounds, 25) * 0.3
      })
    );
  }

  // 3b) Pistol rounds are their own economy problem.
  if (a && a.economy.pistol.rounds >= 4 && a.economy.pistol.wr !== null && a.economy.pistol.wr <= 25) {
    const p = a.economy.pistol;
    const pWr = p.wr ?? 0;
    insights.push(
      baseInsight({
        id: 'pistol',
        category: 'economy',
        title: 'Win the pistol',
        claim: `Pistol rounds: ${p.wins}-${p.rounds - p.wins} (${pWr}%) over ${p.rounds} rounds.`,
        evidence: [
          buyLine(p.rounds, p.wins, p.wr, 'Pistol'),
          `Overall record ${record(s)} (${wrText(overallWr)} WR, draws excluded)`,
          a.economy.myAvgLoadout !== null ? `Average loadout value ${a.economy.myAvgLoadout}` : 'v4 economy parsed'
        ],
        inference:
          'Pistol rounds are close to coin flips in general, but 25% or lower is a repeatable execution leak in this sample.',
        drill:
          'Next 3 games: run one 5-stack pistol plan. Buy armor and utility, take one site together, and make the first fight a 2v1 instead of five separate duels.',
        metric: 'Win at least 2 of your next 4 pistol rounds.',
        confidence: confidenceFor(p.rounds, 30 - pWr, 8, 15),
        sample,
        score: 27 + (30 - pWr)
      })
    );
  }

  // 4) Side leak. Only call it when both sides have a real sample.
  if (a && a.sides.attack.rounds >= 8 && a.sides.defense.rounds >= 8) {
    const atk = a.sides.attack;
    const def = a.sides.defense;
    if (atk.wr !== null && def.wr !== null && Math.abs(atk.wr - def.wr) >= 18) {
      const weak = atk.wr < def.wr ? 'attack' : 'defense';
      const weakStats = weak === 'attack' ? atk : def;
      const strongStats = weak === 'attack' ? def : atk;
      const confidence = confidenceFor(atk.rounds + def.rounds, Math.abs(atk.wr - def.wr), 30, 20);
      insights.push(
        baseInsight({
          id: 'side',
          category: 'side',
          title: `Fix your ${weak} side`,
          claim: `Attack ${atk.wins}-${atk.losses} (${atk.wr}%) vs defense ${def.wins}-${def.losses} (${def.wr}%).`,
          evidence: [
            `${weak} side: ${weakStats.wins}-${weakStats.losses} over ${weakStats.rounds} rounds`,
            `${weak === 'attack' ? 'Defense' : 'Attack'} side: ${strongStats.wins}-${strongStats.losses} (${strongStats.wr}%)`,
            `${record(s)} overall, draws excluded from win rate`
          ],
          inference:
            'One side is leaking significantly. Inference: this is a round-structure issue on that side, not a mechanical aim issue.',
          drill:
            weak === 'attack'
              ? 'On attack, default for the first 20 seconds, get one information utility, then commit 4+ to one site. No solo entries before the utility lands.'
              : 'On defense, play retake with your team instead of over-peeking for the first pick. Give one site and retake with utility rather than dying in a 1v2.',
          metric: `Raise your ${weak} side to 50% over the next 10 rounds on that side.`,
          confidence,
          sample,
          score: 30 + Math.abs(atk.wr - def.wr) * 0.8
        })
      );
    }
  }

  // 5) Map leak. A 4-game sample is enough to flag, not enough to be certain.
  const weakMaps = s.maps
    .filter((m) => m.games >= 4 && m.wins + m.losses >= 3 && m.wr !== null && m.wr < 50)
    .map((m) => ({
      ...m,
      wr: m.wr as number,
      delta: overallWr === null ? 0 : overallWr - (m.wr as number)
    }))
    .filter((m) => m.wr <= 33 || (m.wr <= 40 && m.delta >= 18))
    .sort((x, y) => x.wr - y.wr || y.games - x.games);
  if (weakMaps.length) {
    const map = weakMaps[0];
    const confidence: Confidence =
      map.games >= 8 && map.wr <= 20
        ? 'HIGH'
        : map.games >= 6 && map.wr <= 25
          ? 'MEDIUM'
          : 'LOW';
    const comparison =
      overallWr !== null && map.delta > 0
        ? `${map.delta} points below your overall ${overallWr}% WR`
        : `your lowest map in this sample (overall ${wrText(overallWr)} WR)`;
    insights.push(
      baseInsight({
        id: `map:${map.map}`,
        category: 'map',
        title: `Fix ${map.map}`,
        claim: `${map.map} is ${map.wins}-${map.losses} (${map.wr}%) in ${map.games} games, ${comparison}.`,
        evidence: [
          `${map.map}: ${map.wins}-${map.losses}${map.draws ? `-${map.draws}D` : ''} over ${map.games} standard games`,
          `Overall ${record(s)} (${wrText(overallWr)} WR, draws excluded)`,
          s.maps
            .filter((m) => m.map !== map.map && m.games >= 2 && m.wr !== null)
            .slice(0, 2)
            .map((m) => `${m.map} ${m.wins}-${m.losses} (${m.wr}%)`)
            .join(' · ') || 'No other map has a usable sample'
        ],
        inference:
          'This map is a repeatable leak in a sample of at least four games. It is still a small sample, so treat it as a focus area rather than a permanent weakness.',
        drill: `Next 3 games on ${map.map}: use the same two setups every round, avoid dry entries, and review your first death position after each game.`,
        metric: `Win 1 of your next 2 ${map.map} games, then re-check the sample.`,
        confidence,
        sample,
        score: 26 + (40 - map.wr) * 0.7 + Math.min(map.games, 8) * 0.5
      })
    );
  }

  // 6) Agent leak. Kept low confidence because team comp and role matter.
  const weakAgents = s.agents
    .filter((ag) => ag.games >= 4 && ag.wins + ag.losses >= 3)
    .filter((ag) => {
      const wrLeak =
        ag.wr !== null && (ag.wr <= 33 || (s.winRate !== null && ag.wr <= s.winRate - 15));
      return wrLeak || ag.kd <= s.kd - 0.35;
    })
    .sort((x, y) => (x.wr ?? 101) - (y.wr ?? 101) || x.kd - y.kd || y.games - x.games);
  if (weakAgents.length) {
    const ag = weakAgents[0];
    const bestAgent = [...s.agents]
      .filter((x) => x.games >= 3 && x.wins + x.losses >= 2 && x.agent !== ag.agent)
      .sort((x, y) => (y.wr ?? -1) - (x.wr ?? -1) || y.kd - x.kd)[0];
    insights.push(
      baseInsight({
        id: `agent:${ag.agent}`,
        category: 'agent',
        title: `Review ${ag.agent}`,
        claim: `${ag.agent}: ${ag.wins}-${ag.losses} (${wrText(ag.wr)}) in ${ag.games} games, K/D ${ag.kd} vs ${s.kd} overall.`,
        evidence: [
          `${ag.agent} sample: ${ag.games} games, ${ag.kills}K/${ag.deaths}D`,
          bestAgent
            ? `Your best other sample: ${bestAgent.agent} ${bestAgent.wins}-${bestAgent.losses} (${wrText(bestAgent.wr)}) in ${bestAgent.games}`
            : 'No other agent has a usable sample',
          `Overall K/D ${s.kd} across ${s.games} games`
        ],
        inference:
          'This agent is underperforming in a small sample. Inference: role fit or setup comfort, not necessarily the agent being weak.',
        drill: bestAgent
          ? `Play 2 games on ${bestAgent.agent} before re-testing ${ag.agent}. If you must play ${ag.agent}, use the same two setups and record your first death each round.`
          : `Play 2 games on your most comfortable agent before re-testing ${ag.agent}.`,
        metric: `Win 1 of your next 2 ${ag.agent} games or keep a K/D above ${s.kd} on it.`,
        confidence: ag.games >= 6 ? 'MEDIUM' : 'LOW',
        sample,
        score: 22 + (40 - (ag.wr ?? 40)) * 0.5 + ag.games * 0.6
      })
    );
  }

  // 7) Timing leak. Death timestamps come from v4, not guesswork.
  if (a && a.detailDeaths >= 12 && s.timing.earlyDeathPct !== null && s.timing.earlyDeathPct >= 45) {
    const early = s.timing.earlyDeathPct;
    const avg = s.timing.avgDeathSec;
    const mostlyIsolated = a.team.isolatedPct !== null && a.team.isolatedPct >= 55;
    insights.push(
      baseInsight({
        id: 'timing',
        category: 'timing',
        title: 'Stop the early death',
        claim: `${early}% of your recorded deaths happen before 30 seconds (average death at ${avg ?? '?'}s). ${
          a.team.isolatedPct !== null ? `${a.team.isolatedPct}% of your enemy deaths had no teammate within support range.` : ''
        }`.trim(),
        evidence: [
          `${s.timing.sampleDeaths} deaths with timestamps across ${s.timing.sampleGames} detailed matches`,
          `Average time of death ${avg ?? '?'}s`,
          `${a.opening.firstDeaths} first deaths, ${a.opening.firstBloods} first bloods`,
          `${a.team.deathsWithSupport} team deaths had a teammate in support range; ${a.team.supportedDeathsUntraded} of those went untraded`,
          `Team trade rate ${pctText(a.team.tradedPct)}`
        ],
        inference: mostlyIsolated
          ? 'Your early deaths are usually isolated: no living teammate was within support range at the kill snapshot. That is a spacing/timing pattern, not proof that you are rushing every round.'
          : a.team.supportedDeathsUntraded >= 5
            ? 'Your early deaths often happen with a teammate nearby, but the team does not convert the trade. The leak is group spacing and swing timing, not just your individual peek.'
            : 'This is a timing and positioning pattern. You are taking fights before your team can support or trade them.',
        drill:
          'For the next 3 games, play the first 30 seconds within trade distance of one teammate. If you take first contact, call it immediately so the nearest player can swing. Do not dry-peek a solo angle before your sentinel or initiator has set up.',
        metric: 'Cut early deaths below 35% over your next 10 recorded deaths.',
        confidence: confidenceFor(s.timing.sampleDeaths, early - 35, 25, 15),
        sample,
        score: 28 + (early - 35) * 1.1
      })
    );
  }

  // 7b) Reset discipline: getting a kill then dying in the same round hands
  // the man-advantage straight back. Countable from round K/D in v4 detail.
  if (a && a.resetDeaths >= 4 && a.resetDeathPct !== null && a.resetDeathPct >= 30 && a.detailDeaths >= 12) {
    insights.push(
      baseInsight({
        id: 'reset',
        category: 'positioning',
        title: 'Reset after the kill',
        claim: `In ${a.resetDeaths} rounds you got a kill and then died in the same round (${a.resetDeathPct}% of your enemy deaths).`,
        evidence: [
          `${a.resetDeaths} kill-then-die rounds across ${a.detailRounds} detailed rounds`,
          `${a.trades.kills} trade kills and ${a.kastPct ?? ','}% KAST in the same sample`,
          ...a.deathExamples.slice(0, 1).map((e) => `Example: ${e.map} round ${e.round} at ${e.sec}s`)
        ],
        inference:
          'You are converting sightings into kills, then immediately giving the round back by re-peeking from the same angle. That is a reset habit, not an aim problem: the enemy knows exactly where you are after the first kill.',
        drill:
          'Next 3 games: after every kill, move. Swing off the angle, tuck behind cover, or call for a flash before any re-peek. If a teammate is with you, let them take the next contact while you reset.',
        metric: 'Cut kill-then-die rounds below 20% of your deaths over the next 15 deaths.',
        confidence: confidenceFor(a.detailDeaths, a.resetDeathPct - 20, 25, 15),
        sample,
        score: 27 + (a.resetDeathPct - 20) * 0.7 + Math.min(a.resetDeaths, 15) * 0.4
      })
    );
  }

  // 7c) Late-round deaths: dying after 60s with no round impact left.
  if (a && a.detailDeaths >= 15 && a.lateDeathPct !== null && a.lateDeathPct >= 30) {
    insights.push(
      baseInsight({
        id: 'late-death',
        category: 'timing',
        title: 'Stop dying late for nothing',
        claim: `${a.lateDeathPct}% of your enemy deaths happen after 60 seconds in the round (${a.lateDeaths} deaths).`,
        evidence: [
          `${a.lateDeaths} of ${a.detailDeaths} detailed deaths after 60s`,
          a.postPlantDeaths > 0 ? `${a.postPlantDeaths} deaths happened after the spike was planted` : 'Post-plant deaths tracked from plant timestamps',
          ...a.deathExamples.slice(0, 1).map((e) => `Example: ${e.map} round ${e.round} at ${e.sec}s`)
        ],
        inference:
          'Late deaths usually mean overstaying for one more peek or hunting exit kills while the round is already decided. Sometimes that is fine on a save, but as a habit it throws man-advantages away.',
        drill:
          'Next 3 games: after 45 seconds, only take a fight that changes the round. On attack post-plant, play crossfires around the spike. On defense, if you are somewhere with no trade partner, fall back and live instead of peeking alone late.',
        metric: 'Cut deaths after 60s below 20% over your next 15 recorded deaths.',
        confidence: confidenceFor(a.detailDeaths, a.lateDeathPct - 20, 25, 12),
        sample,
        score: 25 + (a.lateDeathPct - 20) * 0.7 + Math.min(a.lateDeaths, 15) * 0.3
      })
    );
  }

  // 8) Repeated death location. Requires callouts, so it is unavailable offline.
  if (a && a.detailDeaths >= 8 && a.callouts.length) {
    const top = a.callouts[0];
    if (top.pct >= 35 && top.deaths >= 5) {
      const second = a.callouts[1];
      insights.push(
        baseInsight({
          id: `position:${top.callout}`,
          category: 'positioning',
          title: `Change your ${top.callout} angle`,
          claim: `${top.deaths} of your ${a.labeledDeaths} deaths with callout labels (${top.pct}%) are nearest ${top.callout}.`,
          evidence: [
            `${top.callout}: ${top.deaths} labeled deaths (${top.pct}% of ${a.labeledDeaths} labeled deaths)`,
            second ? `Next most common: ${second.callout} ${second.deaths} (${second.pct}%)` : 'No other callout stands out',
            `${a.firstDeathCallouts[0] ? `Most common first-death area: ${a.firstDeathCallouts[0].callout} (${a.firstDeathCallouts[0].deaths})` : 'First-death locations tracked'}`,
            ...(a.deathExamples.find((e) => e.callout === top.callout)
              ? [
                  `Example: ${a.deathExamples.find((e) => e.callout === top.callout)!.map} round ${
                    a.deathExamples.find((e) => e.callout === top.callout)!.round
                  } at ${a.deathExamples.find((e) => e.callout === top.callout)!.sec}s`
                ]
              : [])
          ],
          inference:
            'You are repeatedly dying in the same area. Inference: route, spacing or angle choice there is predictable.',
          drill: `Next 3 games: change your first angle at ${top.callout}. Play one angle deeper, or ask for a flash/drone before you re-peek.`,
          metric: `Keep ${top.callout} below 25% of your next 10 recorded deaths.`,
          confidence: confidenceFor(a.detailDeaths, top.pct - 25, 25, 15),
          sample,
          score: 24 + (top.pct - 25) * 0.8
        })
      );
    }
  }

  // 9) Survivability, using overall K/D only when the sample is real.
  if (s.games >= 5 && s.kd <= 0.85) {
    insights.push(
      baseInsight({
        id: 'survivability',
        category: 'survivability',
        title: 'Stay alive longer',
        claim: `K/D is ${s.kd} across ${s.games} games: ${s.kills} kills, ${s.deaths} deaths, ${s.avgDeaths} deaths per game.`,
        evidence: [
          `${record(s)} (${wrText(s.winRate)} WR, draws excluded)`,
          a?.survivalPct !== null && a?.survivalPct !== undefined ? `You survive ${a.survivalPct}% of detailed rounds` : 'Survival rate needs v4 detail',
          a?.adr !== null && a?.adr !== undefined ? `${a.adr} ADR` : 'ADR needs v4 detail',
          ...(a?.lobbyKdPercentile !== null && a?.lobbyKdPercentile !== undefined
            ? [`Lobby-relative K/D: you sit at the ${a.lobbyKdPercentile}th percentile of players in these matches`]
            : []),
          ...(a?.trend.delta !== null && a?.trend.delta !== undefined
            ? [
                `Form trend: K/D ${a.trend.newerKd} in your newest detailed games vs ${a.trend.olderKd} in the older half (${a.trend.delta > 0 ? '+' : ''}${a.trend.delta})`
              ]
            : [])
        ],
        inference:
          a?.lobbyKdPercentile !== null && a?.lobbyKdPercentile !== undefined && a.lobbyKdPercentile < 25
            ? 'You are dying more than you kill, and that is against the actual players in these lobbies, not just in absolute terms. This is a survivability and fight-selection issue, not just aim.'
            : 'You are dying more than you kill. Inference: this is a survivability and fight-selection issue, not just aim.',
        drill:
          'Next 3 games: after every kill, reset to cover instead of re-peeking. Take one fight at a time and let your team utility start the round.',
        metric: 'Raise K/D above 0.95 over your next 10 games.',
        confidence: s.games >= 10 ? 'MEDIUM' : 'LOW',
        sample,
        score: 24 + (0.85 - s.kd) * 30 + s.games * 0.3
      })
    );
  }

  // 10) Aim signal. Deliberately lower priority and clearly labelled.
  if (a && a.totalHits >= 300 && a.hsHitRate !== null && a.hsHitRate <= 14) {
    insights.push(
      baseInsight({
        id: 'aim',
        category: 'aim',
        title: 'Raise crosshair level',
        claim: `Headshot hits are ${a.hsHitRate}% (${a.headshotHits} of ${a.totalHits} recorded hits).`,
        evidence: [
          `${a.totalHits} recorded hits across ${a.detailRounds} detailed rounds`,
          `Overall K/D ${s.kd}, ADR ${a.adr ?? '?'}`,
          'The API exposes hit distribution, not per-death headshots or first-bullet accuracy'
        ],
        inference:
          'Low headshot hit rate is a crosshair-placement signal. It is not proof that every duel is lost to aim, and it does not measure reaction time.',
        drill:
          'Do 10 minutes of Deathmatch with head-level crosshair only, pre-aiming each corner before you swing. Then apply the same pre-aim for 2 competitive games.',
        metric: 'Raise headshot hit rate above 18% over your next 300 recorded hits.',
        confidence: 'LOW',
        sample,
        score: 14 + (18 - a.hsHitRate) * 0.8
      })
    );
  }

  // 11) If nothing is leaking, say that instead of inventing a problem.
  const bestMap = [...s.maps]
    .filter((m) => m.games >= 3 && m.wins + m.losses >= 2)
    .sort((x, y) => (y.wr ?? -1) - (x.wr ?? -1) || y.games - x.games)[0];
  const bestAgent = [...s.agents]
    .filter((ag) => ag.games >= 3 && ag.wins + ag.losses >= 2)
    .sort((x, y) => (y.wr ?? -1) - (x.wr ?? -1) || y.kd - x.kd)[0];
  if (insights.length === 0) {
    if (s.kd >= 1.1 && s.winRate !== null && s.winRate >= 50) {
      insights.push(
        baseInsight({
          id: 'strength',
          category: 'strength',
          title: 'Keep the formula',
          claim: `No clear leak in this sample: K/D ${s.kd}, ${record(s)}, ${wrText(s.winRate)} WR.`,
          evidence: [
            bestMap
              ? `${bestMap.map} is your best map: ${bestMap.wins}-${bestMap.losses} (${wrText(bestMap.wr)}) in ${bestMap.games}`
              : 'No map has a usable sample',
            bestAgent
              ? `${bestAgent.agent} is your best agent sample: ${bestAgent.wins}-${bestAgent.losses} (${wrText(
                  bestAgent.wr
                )}) in ${bestAgent.games}`
              : 'No agent has a usable sample',
            a?.adr !== null && a?.adr !== undefined ? `${a.adr} ADR, ${a.kastPct ?? '?'}% KAST` : 'Deep stats not available'
          ],
          inference:
            'The sample is balanced. Do not change your agent or map pool just to chase a new result.',
          drill:
            'Keep your agent and map pool stable for the next 3 games. After each game, write down your first death and whether it was traded.',
          metric: 'Maintain a 50%+ win rate while your sample grows to 20 games.',
          confidence: 'LOW',
          sample,
          score: 12 + s.kd * 4
        })
      );
    } else {
      insights.push(
        baseInsight({
          id: 'balanced',
          category: 'sample',
          title: 'Build a bigger sample',
          claim: `No single leak clears the evidence bar in ${s.games} standard games (K/D ${s.kd}, ${record(s)}).`,
          evidence: [
            `${record(s)} with ${s.draws} draw${s.draws === 1 ? '' : 's'}`,
            `Overall WR ${wrText(s.winRate)} (draws excluded)`,
            a ? `${a.detailRounds} detailed rounds available` : 'Detailed round data unavailable for this sample'
          ],
          inference:
            'A small or balanced sample is not enough to justify a confident diagnosis. The honest answer is to collect more full-length games.',
          drill:
            'Play 3 more competitive or unrated games on your main agent. Record one first-death position per game.',
          metric: 'Re-run the analysis after 3 more standard games.',
          confidence: 'LOW',
          sample,
          score: 10
        })
      );
    }
  }

  // A strong overall profile can still have a leak, but surface the strength as
  // a secondary check rather than letting it outrank a real problem.
  if (
    insights.length > 0 &&
    s.kd >= 1.15 &&
    s.winRate !== null &&
    s.winRate >= 50 &&
    !insights.some((i) => i.category === 'strength')
  ) {
    insights.push(
      baseInsight({
        id: 'strength',
        category: 'strength',
        title: 'Protect your form',
        claim: `Your baseline is strong: K/D ${s.kd}, ${record(s)}, ${wrText(s.winRate)} WR.`,
        evidence: [
          `K/D ${s.kd} (${s.kills}K/${s.deaths}D)`,
          `K/D in losses ${s.kdLosses ?? '?'}`,
          bestMap
            ? `Best map sample: ${bestMap.map} ${bestMap.wins}-${bestMap.losses} (${wrText(bestMap.wr)})`
            : 'No map sample'
        ],
        inference: 'Do not trade this baseline for a full playstyle reset. Fix the leak without changing your agent pool.',
        drill: 'Keep your best agent and map for 2 of the next 3 games while working on the primary focus in the third.',
        metric: 'Hold K/D above 1.0 while applying the primary focus.',
        confidence: 'LOW',
        sample,
        score: 8 + overallDelta * 0.1
      })
    );
  }

  return insights.sort((x, y) => y.score - x.score || x.category.localeCompare(y.category));
}

const INSIGHT_FAMILIES: Record<string, string> = {
  entry: 'spacing',
  trade: 'spacing',
  team: 'spacing',
  timing: 'spacing',
  economy: 'economy',
  pistol: 'economy',
  side: 'side',
  map: 'map',
  agent: 'agent',
  positioning: 'positioning',
  survivability: 'survivability',
  aim: 'aim',
  strength: 'strength',
  sample: 'sample'
};

function insightFamily(category: string): string {
  return INSIGHT_FAMILIES[category] ?? category;
}

export function buildCoachPlan(summary: PlayerSummary, advanced: AdvancedStats | null): CoachPlan {
  const insights = buildInsights(summary, advanced);
  const primary = insights[0] ?? null;
  // One family per card: entry/trade/team/timing are all the same spacing
  // problem wearing different hats, so showing two of them as "primary +
  // next check" wastes the player's attention. The next checks must come
  // from different families (economy, map, aim...) instead.
  const seenFamilies = new Set<string>();
  if (primary) seenFamilies.add(insightFamily(primary.category));
  const nextChecks: Insight[] = [];
  for (const insight of insights.slice(1)) {
    const family = insightFamily(insight.category);
    if (seenFamilies.has(family)) continue;
    seenFamilies.add(family);
    nextChecks.push(insight);
    if (nextChecks.length >= 2) break;
  }
  return { summary, advanced, insights, primary, nextChecks };
}

/** Backwards-compatible name used by the Discord card and old callers. */
export function oneThing(summary: PlayerSummary, advanced: AdvancedStats | null): Insight | null {
  return buildCoachPlan(summary, advanced).primary;
}

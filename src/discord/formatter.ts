import { EmbedBuilder } from 'discord.js';
import { AdvancedStats, CoachPlan, Insight } from '../analytics/types';
import { FetchResult, PlayerSummary } from '../data/types';

const BRAND = 'Coach Pool // VALORANT ANALYST';
const RED = 0xff4655;

function clip(value: string, max: number): string {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function code(value: string): string {
  return `\`${String(value ?? '').replace(/`/g, '').slice(0, 120)}\``;
}

function pct(value: number | null): string {
  return value === null ? '—' : `${value}%`;
}

export function recordLine(s: PlayerSummary): string {
  return `${s.wins}W-${s.losses}L${s.draws ? `-${s.draws}D` : ''}${s.unknowns ? `-${s.unknowns}?` : ''}`;
}

export function winRateLine(s: PlayerSummary): string {
  return s.winRate === null ? 'no decided games' : `${s.winRate}% WR`;
}

function mapLines(s: PlayerSummary): string {
  return (
    s.maps
      .slice(0, 5)
      .map(
        (m) =>
          `**${m.map}** ${m.wins}W-${m.losses}L${m.draws ? `-${m.draws}D` : ''} · ${pct(m.wr)}${
            m.games > m.wins + m.losses + m.draws ? ` · ${m.games}G` : ''
          }`
      )
      .join('\n') || 'No map sample yet.'
  );
}

function agentLines(s: PlayerSummary): string {
  return (
    s.agents
      .slice(0, 4)
      .map((a) => `**${a.agent}** ${a.wins}W-${a.losses}L · ${pct(a.wr)} · K/D ${a.kd}`)
      .join('\n') || 'No agent sample yet.'
  );
}

function timingLines(s: PlayerSummary, a: AdvancedStats | null): string {
  const lines = [
    `Average death: **${s.timing.avgDeathSec === null ? '—' : `${s.timing.avgDeathSec}s`}**`,
    `Deaths before 30s: **${s.timing.earlyDeathPct === null ? '—' : `${s.timing.earlyDeathPct}%`}** (${s.timing.sampleDeaths} timed deaths)`
  ];
  if (a) {
    lines.push(`KAST **${a.kastPct ?? '—'}%** · survival **${a.survivalPct ?? '—'}%** · ADR **${a.adr ?? '—'}**`);
    lines.push(
      `Opening duels **${a.opening.winRate ?? '—'}%** (${a.opening.firstBloods} FB / ${a.opening.firstDeaths} FD) · traded deaths **${a.trades.tradedPct ?? '—'}%**`
    );
    lines.push(
      `Team trades **${a.team.tradedPct ?? '—'}%** (${a.team.tradedDeaths}/${a.team.tradeDeaths}) · supported deaths traded **${a.team.supportedDeathTradePct ?? '—'}%** (${a.team.supportedDeathsTraded}/${a.team.deathsWithSupport}) · your isolated deaths **${a.team.isolatedPct ?? '—'}%**`
    );
  }
  return lines.join('\n');
}

export function summaryEmbed(res: FetchResult, s: PlayerSummary, a: AdvancedStats | null): EmbedBuilder {
  const last = s.lastMatch;
  const embed = new EmbedBuilder()
    .setColor(RED)
    .setTitle(clip(`${res.riotId} — last ${s.games} standard games`, 256))
    .setDescription(
      [
        `**${recordLine(s)}** · **${winRateLine(s)}** · K/D **${s.kd}**` +
          (s.avgCombatScore !== null ? ` · ACS **${s.avgCombatScore}**` : ''),
        `${s.kills}K / ${s.deaths}D / ${s.assists}A · ${s.maps.length} maps · ${s.agents.length} agents${
          s.rank ? ` · ${s.rank}` : ''
        }`
      ].join('\n')
    )
    .addFields(
      { name: 'Maps', value: clip(mapLines(s), 1024), inline: true },
      { name: 'Agents', value: clip(agentLines(s), 1024), inline: true },
      { name: 'Timing & round shape', value: clip(timingLines(s, a), 1024), inline: false }
    )
    .setFooter({
      text:
        (res.isDemo ? 'Synthetic demo data' : `Henrik ${res.affinity ?? '?'}`) +
        ` · standard modes only · draws excluded from WR · ${BRAND}`
    })
    .setTimestamp(new Date());

  if (last) {
    const result = last.outcome === 'win' ? 'WIN' : last.outcome === 'loss' ? 'LOSS' : last.outcome === 'draw' ? 'DRAW' : 'UNKNOWN';
    embed.addFields({
      name: 'Last game',
      value: clip(
        `${result} · ${last.agent} on ${last.map} · ${last.kills}/${last.deaths}/${last.assists}${
          last.rounds ? ` · ${last.rounds} rounds` : ''
        }`,
        1024
      ),
      inline: true
    });
  }
  if (res.detailMatches < res.detailRequested) {
    embed.addFields({
      name: 'Detail coverage',
      value: `Round-level data for ${res.detailMatches}/${res.detailRequested} recent games. Summary stats cover all ${s.games}.`,
      inline: true
    });
  }
  if (res.excluded.length) {
    embed.addFields({
      name: 'Excluded',
      value: clip(
        res.excluded
          .map((e) => `${e.count} ${e.mode}${e.reason === 'remake' ? ' (remake)' : ''}`)
          .join(', '),
        1024
      ),
      inline: true
    });
  }
  return embed;
}

export function insightEmbed(res: FetchResult, insight: Insight, heading = 'The one thing'): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(RED)
    .setTitle(clip(`${heading} — ${res.riotId}`, 256))
    .setDescription(clip(insight.claim, 4096))
    .addFields(
      { name: 'What I see', value: clip(insight.evidence.map((e) => `• ${e}`).join('\n'), 1024) },
      { name: 'Why I think so', value: clip(insight.inference, 1024) },
      { name: 'Try this', value: clip(insight.drill, 1024) },
      { name: "How we'll know it's working", value: clip(insight.metric, 1024) },
      {
        name: 'How sure / sample',
        value: `${insight.confidence} confidence · ${insight.sample}${res.isDemo ? ' · synthetic demo data' : ''}`
      }
    )
    .setFooter({ text: BRAND })
    .setTimestamp(new Date());
}

export function coachEmbed(res: FetchResult, plan: CoachPlan): EmbedBuilder | null {
  if (!plan.primary) return null;
  const embed = insightEmbed(res, plan.primary);
  if (plan.nextChecks.length) {
    embed.addFields({
      name: 'Also worth checking',
      value: clip(
        plan.nextChecks.map((i) => `• **${i.title}** — ${i.claim}`).join('\n'),
        1024
      )
    });
  }
  return embed;
}

export function helpEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(RED)
    .setTitle('Coach Pool')
    .setDescription('A data-first Valorant coach. Mention me, reply to me, or DM me — plain channel messages stay silent.')
    .addFields(
      {
        name: 'Load your games',
        value:
          '`@Coach Pool my valo id is Name#TAG`\n`@Coach Pool analyse Name#TAG last 50`\n`/link riot_id:Name#TAG`\n`DEMO#1234` works with synthetic data.'
      },
      {
        name: 'Ask for coaching',
        value:
          '`what am i doing wrong?`\n`why?`\n`show heatmap` or `show heatmap Lotus`\n`dashboard`\n`last 10 matches`'
      },
      {
        name: 'Accuracy rules',
        value:
          'Only Competitive and Unrated count. Draws stay draws. Every claim shows exact evidence and confidence. The bot never invents aim, comms or first-bullet data.'
      }
    )
    .setFooter({ text: BRAND });
}

export function wakeText(): string {
  return 'awake. send `Name#TAG` or use `/link`, and give me a few seconds to pull your games.';
}

export function notLinkedHint(): string {
  return "haven't got your games yet. drop your id like `my valo id is Name#TAG` (or use `/link`) and I'll pull them.";
}

export function plain(text: string): string {
  return text;
}

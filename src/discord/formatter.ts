import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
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
  return value === null ? ',' : `${value}%`;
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
    `Average death: **${s.timing.avgDeathSec === null ? ',' : `${s.timing.avgDeathSec}s`}**`,
    `Deaths before 30s: **${s.timing.earlyDeathPct === null ? ',' : `${s.timing.earlyDeathPct}%`}** (${s.timing.sampleDeaths} timed deaths)`
  ];
  if (a) {
    lines.push(`KAST **${a.kastPct ?? ','}%** · survival **${a.survivalPct ?? ','}%** · ADR **${a.adr ?? ','}**`);
    lines.push(
      `Opening duels **${a.opening.winRate ?? ','}%** (${a.opening.firstBloods} FB / ${a.opening.firstDeaths} FD) · traded deaths **${a.trades.tradedPct ?? ','}%**`
    );
    lines.push(
      `Team trades **${a.team.tradedPct ?? ','}%** (${a.team.tradedDeaths}/${a.team.tradeDeaths}) · supported deaths traded **${a.team.supportedDeathTradePct ?? ','}%** (${a.team.supportedDeathsTraded}/${a.team.deathsWithSupport}) · your isolated deaths **${a.team.isolatedPct ?? ','}%**`
    );
  }
  return lines.join('\n');
}

export function summaryEmbed(res: FetchResult, s: PlayerSummary, a: AdvancedStats | null): EmbedBuilder {
  const last = s.lastMatch;
  const embed = new EmbedBuilder()
    .setColor(RED)
    .setTitle(clip(`${res.riotId}, last ${s.games} standard games`, 256))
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
    .setTitle(clip(`${heading}, ${res.riotId}`, 256))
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
        plan.nextChecks.map((i) => `• **${i.title}**, ${i.claim}`).join('\n'),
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
    .setDescription('A data-first Valorant coach. Mention me, reply to me, or DM me, plain channel messages stay silent.')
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

export function coachButtonsRow(): ActionRowBuilder<ButtonBuilder> {
  const mk = (id: string, label: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    mk('cp:heatmap', 'Show heatmap'),
    mk('cp:dashboard', 'Dashboard'),
    mk('cp:next', 'Next check'),
    mk('cp:why', 'Why?'),
    mk('cp:matches', 'Last 10 matches')
  );
}

export function linkButtonRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('cp:link').setLabel('Link my account').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('cp:demo').setLabel('Try the demo').setStyle(ButtonStyle.Secondary)
  );
}

export function glossaryEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(RED)
    .setTitle('Coach Pool glossary')
    .setDescription('What the numbers in your cards actually mean.')
    .addFields(
      { name: 'KAST', value: 'Rounds where you got a kill, an assist, survived, or your death was traded within 5 seconds.' },
      { name: 'Traded death', value: 'A teammate killed your killer within the trade window (5s by default).' },
      { name: 'Support range', value: 'A living teammate within 1500 world units at the kill moment, close enough to swing and trade.' },
      { name: 'Isolated death', value: 'You died with no living teammate in support range, so nobody could trade you.' },
      { name: 'Opening duel', value: 'First blood or first death of the round.' },
      { name: 'ACS / ADR', value: 'Combat score per round / damage dealt per round (utility damage included).' },
      { name: 'Lobby percentile', value: 'Where you rank vs the other 9 players in the same matches. 80 means you beat 80% of the lobby on that stat.' },
      { name: 'Kill-then-die', value: 'Got a kill and died in the same round. Usually means re-peeking the same angle instead of resetting.' }
    )
    .setFooter({ text: BRAND });
}

export function compareEmbed(
  a: { riotId: string; summary: PlayerSummary; advanced: AdvancedStats | null },
  b: { riotId: string; summary: PlayerSummary; advanced: AdvancedStats | null }
): EmbedBuilder {
  const line = (label: string, va: string, vb: string) =>
    `**${label}**\n${a.riotId}: ${va}\n${b.riotId}: ${vb}`;
  const adv = (pick: (x: AdvancedStats) => string) =>
    a.advanced && b.advanced ? pick(a.advanced) : 'n/a';
  const advB = (pick: (x: AdvancedStats) => string) =>
    a.advanced && b.advanced ? pick(b.advanced) : 'n/a';
  return new EmbedBuilder()
    .setColor(RED)
    .setTitle(clip(`Compare ${a.riotId} vs ${b.riotId}`, 256))
    .addFields(
      {
        name: 'Record',
        value: clip(
          line('W/L/D', recordLine(a.summary), recordLine(b.summary)) +
            '\n' +
            line('Win rate', winRateLine(a.summary), winRateLine(b.summary)),
          1024
        ),
        inline: false
      },
      {
        name: 'Output',
        value: clip(
          line('K/D', String(a.summary.kd), String(b.summary.kd)) +
            '\n' +
            line('ACS', pct(a.summary.avgCombatScore), pct(b.summary.avgCombatScore)),
          1024
        ),
        inline: false
      },
      {
        name: 'Round shape',
        value: clip(
          line('ADR', adv((x) => String(x.adr ?? 'n/a')), advB((x) => String(x.adr ?? 'n/a'))) +
            '\n' +
            line('KAST', adv((x) => pct(x.kastPct)), advB((x) => pct(x.kastPct))) +
            '\n' +
            line('Traded deaths', adv((x) => pct(x.trades.tradedPct)), advB((x) => pct(x.trades.tradedPct))),
          1024
        ),
        inline: false
      }
    )
    .setFooter({ text: `${BRAND} · same sample size rules apply to both (last 20 by default)` })
    .setTimestamp(new Date());
}

export function welcomeEmbed(inviteUrl: string | null): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(RED)
    .setTitle('Coach Pool joined this server')
    .setDescription(
      [
        'I am a data-first Valorant coach. I only reply when tagged, replied to, or used in a DM or slash command, so I will not spam your channels.',
        '',
        'Get started:',
        '• Tag me with your Riot ID: `@Coach Pool my valo id is Name#TAG`',
        '• Or try the offline demo: `@Coach Pool DEMO#1234`',
        '• Then ask `coach me`, `show heatmap`, or `dashboard`',
        '',
        'Only Competitive and Unrated count. Draws stay draws. Every claim shows exact evidence.'
      ].join('\n')
    );
  if (inviteUrl) {
    embed.addFields({ name: 'Invite Coach Pool elsewhere', value: inviteUrl });
  }
  embed.setFooter({ text: BRAND });
  return embed;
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

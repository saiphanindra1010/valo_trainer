import { FetchResult } from '../data/types';
import { agentIconForName, getMapMeta, MAX_CALLOUT_DISTANCE, weaponIconForName } from '../data/valorantApi';
import { renderDeathsByMap } from '../map/renderer';
import { BuyStats } from '../analytics/types';
import { DashboardReport, recordLabel, scoreFromTeam, winRateLabel } from './report';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value: number | null | undefined, suffix = ''): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${value}${suffix}`;
}

function outcomeClass(outcome: string): string {
  return outcome === 'win' ? 'win' : outcome === 'loss' ? 'loss' : outcome === 'draw' ? 'draw' : 'unknown';
}

function outcomeLabel(outcome: string): string {
  return outcome === 'win' ? 'WIN' : outcome === 'loss' ? 'LOSS' : outcome === 'draw' ? 'DRAW' : 'UNKNOWN';
}

function wrClass(wr: number | null): string {
  if (wr === null) return 'muted';
  return wr >= 55 ? 'good' : wr >= 45 ? 'mid' : 'bad';
}

function wrText(wr: number | null): string {
  return wr === null ? '—' : `${wr}%`;
}

function matchScore(row: { team?: string; roundScores: { red: number; blue: number } | null }): string {
  return scoreFromTeam(row.team, row.roundScores) ?? '—';
}

function bar(value: number, max: number, cls: string): string {
  const width = max > 0 ? Math.max(1, Math.min(100, Math.round((value / max) * 100))) : 0;
  return `<div class="bar"><span class="${cls}" style="width:${width}%"></span></div>`;
}

function insightCard(insight: NonNullable<DashboardReport['primary']>, primary = false): string {
  return `<article class="insight ${primary ? 'primary' : ''}">
    <div class="insight-top"><span class="tag">${escapeHtml(insight.category)}</span><span class="conf ${insight.confidence.toLowerCase()}">${escapeHtml(
      insight.confidence
    )} CONFIDENCE</span></div>
    <h3>${escapeHtml(insight.title)}</h3>
    <p class="claim">${escapeHtml(insight.claim)}</p>
    <ul class="evidence">${insight.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>
    <p class="inference"><strong>Inference:</strong> ${escapeHtml(insight.inference)}</p>
    <div class="drill"><strong>Drill:</strong> ${escapeHtml(insight.drill)}</div>
    <div class="metric"><strong>Metric:</strong> ${escapeHtml(insight.metric)}</div>
    <div class="sample">${escapeHtml(insight.sample)}</div>
  </article>`;
}

export async function renderDashboardHtml(res: FetchResult, report: DashboardReport): Promise<string> {
  const s = report.summary;
  const adv = report.advanced;
  const agentIcons = new Map<string, string>();
  const weaponIcons = new Map<string, string>();
  for (const m of res.matches.slice(0, 30)) {
    const key = m.agent.toLowerCase();
    if (!agentIcons.has(key)) {
      const icon = await agentIconForName(m.agent).catch(() => null);
      if (icon) agentIcons.set(key, icon);
    }
  }
  for (const w of [...report.killedByWeapons, ...report.killWeapons]) {
    const key = w.weapon.toLowerCase();
    if (!weaponIcons.has(key)) {
      const icon = await weaponIconForName(w.weapon).catch(() => null);
      if (icon) weaponIcons.set(key, icon);
    }
  }

  const mapIcons = new Map<string, string>();
  for (const m of report.maps) {
    const meta = await getMapMeta(m.map).catch(() => null);
    if (meta?.displayIcon) mapIcons.set(m.map, meta.displayIcon);
  }

  const heatmaps = new Map<string, string>();
  for (const m of report.maps.slice(0, 6)) {
    if (m.detailGames === 0) continue;
    try {
      const buf = await renderDeathsByMap(m.map, res.matches);
      if (buf) heatmaps.set(m.map, `data:image/png;base64,${buf.toString('base64')}`);
    } catch {
      // A dashboard is still useful without the optional heatmap.
    }
  }

  const mapRows = report.maps
    .map((m) => {
      const icon = mapIcons.get(m.map);
      return `<tr>
        <td><div class="map-name">${
          icon ? `<img class="map-thumb" src="${escapeHtml(icon)}" alt="${escapeHtml(m.map)}">` : ''
        }<span>${escapeHtml(m.map)}</span></div></td>
        <td>${m.games}</td>
        <td>${m.wins}W-${m.losses}L${m.draws ? `-${m.draws}D` : ''}</td>
        <td class="${wrClass(m.wr)}">${wrText(m.wr)}</td>
        <td>${m.detailGames}</td>
        <td>${num(m.avgDeathSec, 's')}</td>
        <td>${num(m.earlyDeathPct, '%')}</td>
        <td>${m.topCallout ? `${escapeHtml(m.topCallout)} (${m.topCalloutDeaths})` : '—'}</td>
        <td>${m.topWeapon ? `${escapeHtml(m.topWeapon)} (${m.topWeaponDeaths})` : '—'}</td>
      </tr>
      <tr class="tip-row"><td colspan="9">${escapeHtml(m.tip)}</td></tr>`;
    })
    .join('');

  const agentRows = report.agents
    .map((a) => {
      const icon = agentIcons.get(a.agent.toLowerCase());
      return `<tr>
        <td><div class="map-name">${
          icon ? `<img class="agent-thumb" src="${escapeHtml(icon)}" alt="${escapeHtml(a.agent)}">` : ''
        }<span>${escapeHtml(a.agent)}</span></div></td>
        <td>${a.games}</td>
        <td>${a.wins}W-${a.losses}L${a.draws ? `-${a.draws}D` : ''}</td>
        <td class="${wrClass(a.wr)}">${wrText(a.wr)}</td>
        <td>${a.kd}</td>
      </tr>`;
    })
    .join('');

  const buyRows: Array<[string, BuyStats]> = adv
    ? [
        ['Pistol', adv.economy.pistol],
        ['Eco', adv.economy.eco],
        ['Force', adv.economy.force],
        ['Full buy', adv.economy.full],
        ['Eco + force', adv.economy.ecoForce]
      ]
    : [];

  const economy = buyRows
    .map(
      ([label, b]) => `<tr>
            <td>${label}</td>
            <td>${b.rounds}</td>
            <td>${b.wins}</td>
            <td>${b.losses}</td>
            <td class="${b.wr !== null && b.wr >= 50 ? 'good' : 'bad'}">${b.wr === null ? '—' : `${b.wr}%`}</td>
            <td>${b.wr === null ? '' : bar(b.wr, 100, b.wr >= 50 ? 'good' : 'bad')}</td>
          </tr>`
    )
    .join('');

  const killedByRows = report.killedByWeapons
    .map((w) => {
      const icon = weaponIcons.get(w.weapon.toLowerCase());
      return `<tr><td><div class="map-name">${
        icon ? `<img class="weapon-thumb" src="${escapeHtml(icon)}" alt="${escapeHtml(w.weapon)}">` : ''
      }<span>${escapeHtml(w.weapon)}</span></div></td><td>${w.deaths}</td><td>${w.pct}%</td></tr>`;
    })
    .join('');

  const killWeaponRows = report.killWeapons
    .map((w) => {
      const icon = weaponIcons.get(w.weapon.toLowerCase());
      return `<tr><td><div class="map-name">${
        icon ? `<img class="weapon-thumb" src="${escapeHtml(icon)}" alt="${escapeHtml(w.weapon)}">` : ''
      }<span>${escapeHtml(w.weapon)}</span></div></td><td>${w.kills}</td><td>${w.pct}%</td></tr>`;
    })
    .join('');

  const matchRows = report.matchRows
    .map(
      (m) => `<tr>
        <td><span class="result ${outcomeClass(m.outcome)}">${outcomeLabel(m.outcome)}</span></td>
        <td>${escapeHtml(m.map)}</td>
        <td>${escapeHtml(m.agent)}</td>
        <td>${m.kills}/${m.deaths}/${m.assists}</td>
        <td>${m.acs ?? '—'}</td>
        <td>${m.rounds ?? '—'}</td>
        <td>${matchScore(m)}</td>
        <td>${m.hasDetail ? `${m.detailDeaths} deaths` : '<span class="muted">summary</span>'}</td>
        <td>${escapeHtml(m.startedAt ? new Date(m.startedAt).toISOString().slice(0, 10) : '—')}</td>
        <td>${m.rank ? escapeHtml(m.rank) : '—'}</td>
      </tr>`
    )
    .join('');

  const calloutRows = report.callouts
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.callout)}</td><td>${c.deaths}</td><td>${c.pct}% of labeled deaths</td><td>${bar(
          c.pct,
          100,
          'bad'
        )}</td></tr>`
    )
    .join('');

  const heatmapCards = report.maps
    .filter((m) => heatmaps.has(m.map))
    .map(
      (m) => `<figure class="heatmap">
        <img src="${heatmaps.get(m.map)}" alt="${escapeHtml(`${m.map} death zones`)}">
        <figcaption><strong>${escapeHtml(m.map)}</strong> · ${m.detailGames} detailed game${
          m.detailGames === 1 ? '' : 's'
        } · ${m.games} total · ${m.wins}W-${m.losses}L${m.draws ? `-${m.draws}D` : ''}</figcaption>
      </figure>`
    )
    .join('');

  const trackerName = encodeURIComponent(res.riotId.split('#')[0] ?? res.riotId);
  const trackerTag = encodeURIComponent(res.riotId.split('#')[1] ?? '');
  const trackerUrl = `https://tracker.gg/valorant/profile/riot/${trackerName}%23${trackerTag}`;
  const primary = report.primary;
  const nextChecks = report.nextChecks.map((i) => insightCard(i)).join('');

  const team = report.team;
  const teamRows = team
    ? [
        ['Team deaths traded', team.tradedDeaths + ' / ' + team.tradeDeaths, team.tradedPct === null ? '—' : `${team.tradedPct}%`, wrClass(team.tradedPct)],
        ['Teammate-only traded', team.teammateTradedDeaths + ' / ' + team.teammateDeaths, team.teammateTradedPct === null ? '—' : `${team.teammateTradedPct}%`, wrClass(team.teammateTradedPct)],
        ['Supported deaths traded', team.supportedDeathsTraded + ' / ' + team.deathsWithSupport, team.supportedDeathTradePct === null ? '—' : `${team.supportedDeathTradePct}%`, wrClass(team.supportedDeathTradePct)],
        ['Your nearby teammate trades', team.playerNearbyTrades + ' / ' + team.playerNearbyDeaths, team.playerNearbyTradePct === null ? '—' : `${team.playerNearbyTradePct}%`, wrClass(team.playerNearbyTradePct)],
        ['Your isolated deaths', team.isolatedDeaths + ' of ' + (adv?.detailDeaths ?? team.isolatedDeaths), team.isolatedPct === null ? '—' : `${team.isolatedPct}%`, wrClass(team.isolatedPct === null ? null : 100 - team.isolatedPct)],
        ['Team openings', team.openingFirstBloods + '-' + team.openingFirstDeaths, team.openingWinRate === null ? '—' : `${team.openingWinRate}%`, wrClass(team.openingWinRate)]
      ]
        .map(
          ([label, value, pctValue, cls]) =>
            `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td><td class="${cls}">${escapeHtml(
              pctValue
            )}</td></tr>`
        )
        .join('')
    : '';
  const mateRows = team
    ? team.mates
        .slice(0, 6)
        .map(
          (m) =>
            `<tr><td>${escapeHtml(m.name)}</td><td>${escapeHtml(m.agent)}</td><td>${m.kills}/${m.deaths}/${m.assists}</td><td>${
              m.games
            }</td><td>${m.deathsWithSupport}</td><td>${m.supportedDeathsTraded}</td><td>${m.deathsNearPlayer}</td><td>${
              m.playerTrades
            }</td></tr>`
        )
        .join('')
    : '';
  const supportRadius = report.supportRadius;
  const tradeWindowSec = Math.round(report.tradeWindowMs / 1000);

  const statCards = adv
    ? [
        ['ADR', num(adv.adr), 'damage per round (includes utility)'],
        ['HS hit rate', num(adv.hsHitRate, '%'), `${adv.headshotHits} headshot hits of ${adv.totalHits}`],
        ['KAST', num(adv.kastPct, '%'), 'kill, assist, survive or traded'],
        ['Survival', num(adv.survivalPct, '%'), `survived ${adv.detailRounds - adv.detailDeaths} of ${adv.detailRounds} rounds`],
        [
          'Opening duels',
          adv.opening.winRate === null ? '—' : `${adv.opening.winRate}%`,
          `${adv.opening.firstBloods} first bloods / ${adv.opening.firstDeaths} first deaths`
        ],
        [
          'Traded deaths',
          adv.trades.tradedPct === null ? '—' : `${adv.trades.tradedPct}%`,
          `${adv.trades.tradedDeaths} traded / ${adv.trades.deaths} deaths`
        ],
        ['Damage / kill', num(adv.damagePerKill), `dealt/received ${num(adv.damageRatio)}`],
        ['Ability casts', num(adv.castsPerRound), `${adv.abilityCasts} casts in detailed games`],
        [
          'Lobby K/D percentile',
          num(adv.lobbyKdPercentile),
          adv.role ? `main role: ${adv.role}` : '100 = best K/D in lobby'
        ],
        [
          'Kill-then-died',
          num(adv.resetDeathPct, '%'),
          `${adv.resetDeaths} rounds reset badly`
        ],
        [
          'Late deaths',
          num(adv.lateDeathPct, '%'),
          `${adv.lateDeaths} deaths after 60s`
        ],
        [
          'Attack side',
          adv.sides.attack.wr === null ? '—' : `${adv.sides.attack.wr}%`,
          `${adv.sides.attack.wins}-${adv.sides.attack.losses} over ${adv.sides.attack.rounds} rounds`
        ],
        [
          'Defense side',
          adv.sides.defense.wr === null ? '—' : `${adv.sides.defense.wr}%`,
          `${adv.sides.defense.wins}-${adv.sides.defense.losses} over ${adv.sides.defense.rounds} rounds`
        ],
        ['Avg loadout', num(adv.economy.myAvgLoadout), 'your average per round'],
        [
          'Multikills',
          `${adv.multikills.double} / ${adv.multikills.triple} / ${adv.multikills.quad} / ${adv.multikills.ace}`,
          'double / triple / quad / ace'
        ],
        ['Plants / defuses', `${adv.plants} / ${adv.defuses}`, 'rounds with a plant or defuse by you'],
        ['Clutches / aces', `${adv.clutches} / ${adv.aces}`, 'derived 1vX wins / 5+ kill rounds']
      ]
        .map(
          ([label, value, note]) =>
            `<div class="stat"><div class="stat-label">${escapeHtml(label)}</div><div class="stat-value">${escapeHtml(
              value
            )}</div><div class="stat-note">${escapeHtml(note)}</div></div>`
        )
        .join('')
    : '';

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(report.riotId)} — Coach Pool dashboard</title>
<style>
:root{color-scheme:dark;--bg:#0b141c;--panel:#0f1c26;--panel2:#122430;--ink:#f4f7fb;--muted:#93a4b3;--red:#ff4655;--amber:#ffbf47;--green:#38e8a0;--line:rgba(255,255,255,.08)}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(1100px 600px at 16% -10%,#17303f 0%,var(--bg) 62%);color:var(--ink);font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.45}
a{color:var(--red);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1240px;margin:0 auto;padding:28px 20px 48px}
.hero{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;padding:26px;border:1px solid var(--line);border-radius:18px;background:linear-gradient(135deg,#122430 0%,#0c1720 70%);box-shadow:0 24px 80px rgba(0,0,0,.28)}
.eyebrow{font-size:11px;letter-spacing:.18em;color:var(--red);font-weight:800}
h1{margin:8px 0 6px;font-size:clamp(26px,4vw,42px);letter-spacing:-.03em}
.sub{color:var(--muted);font-size:13px}
.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:rgba(255,255,255,.03);border-radius:999px;padding:5px 10px;font-size:11px;color:var(--muted);margin:4px 6px 0 0}
.hero-stats{display:flex;gap:22px;flex-wrap:wrap;margin-top:18px}
.hero-stat .k{font-size:10px;letter-spacing:.12em;color:var(--muted);font-weight:700}
.hero-stat .v{font-size:26px;font-weight:850;margin-top:2px}
.hero-stat .v.small{font-size:15px;line-height:1.9}
.hero-stat .v.good{color:var(--green)}.hero-stat .v.bad{color:var(--red)}.hero-stat .v.amber{color:var(--amber)}
.section{margin-top:22px}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 12px}
.section-head h2{margin:0;font-size:18px;letter-spacing:-.01em}
.section-head span{font-size:11px;color:var(--muted)}
.grid{display:grid;gap:14px}
.grid.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.grid.stats{grid-template-columns:repeat(4,minmax(0,1fr))}
.card{background:linear-gradient(180deg,rgba(18,36,48,.94),rgba(12,23,32,.94));border:1px solid var(--line);border-radius:14px;padding:16px}
.insight{position:relative;overflow:hidden}
.insight.primary{border-color:rgba(255,70,85,.45);box-shadow:0 0 0 1px rgba(255,70,85,.12),0 18px 50px rgba(0,0,0,.22)}
.insight.primary:before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:linear-gradient(90deg,var(--red),var(--amber))}
.insight-top{display:flex;justify-content:space-between;gap:10px;margin-bottom:6px}
.tag{font-size:10px;text-transform:uppercase;letter-spacing:.12em;color:var(--red);font-weight:800}
.conf{font-size:10px;font-weight:800;letter-spacing:.08em;border:1px solid var(--line);border-radius:999px;padding:3px 8px;color:var(--muted)}
.conf.high{color:var(--green);border-color:rgba(56,232,160,.3)}.conf.medium{color:var(--amber);border-color:rgba(255,191,71,.3)}.conf.low{color:var(--muted)}
.insight h3{margin:2px 0 7px;font-size:19px}
.claim{font-size:14px;margin:0 0 8px}
ul.evidence{margin:6px 0 10px;padding-left:18px;color:var(--muted);font-size:12px}
ul.evidence li{margin:3px 0}
.inference{font-size:12px;color:#c8d5df;margin:8px 0}
.drill,.metric{font-size:12px;border-radius:8px;padding:8px 10px;margin-top:8px;background:rgba(255,255,255,.035)}
.drill{border-left:2px solid var(--amber)}.metric{border-left:2px solid var(--green)}
.sample{font-size:11px;color:var(--muted);margin-top:10px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:13px}
.stat-label{font-size:10px;letter-spacing:.1em;color:var(--muted);font-weight:800;text-transform:uppercase}
.stat-value{font-size:23px;font-weight:850;margin-top:3px}
.stat-note{font-size:10px;color:var(--muted);margin-top:3px}
.table-wrap{overflow:auto;border:1px solid var(--line);border-radius:14px;background:rgba(12,23,32,.86)}
table{width:100%;border-collapse:collapse;min-width:760px}
th{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:left;padding:11px 10px;background:rgba(255,255,255,.025)}
td{padding:10px;border-top:1px solid var(--line);font-size:12px;vertical-align:middle}
tr:hover td{background:rgba(255,255,255,.018)}
.map-name{display:flex;align-items:center;gap:9px;min-width:130px}
.map-thumb{width:48px;height:48px;object-fit:cover;border-radius:5px;background:#152633}
.agent-thumb{width:30px;height:30px;object-fit:contain;border-radius:50%;background:#152633}
.weapon-thumb{width:52px;height:20px;object-fit:contain}
.tip-row td{font-size:11px;color:var(--muted);padding:0 10px 10px;border-top:0}
.good{color:var(--green)}.bad{color:var(--red)}.mid{color:var(--amber)}.muted{color:var(--muted)}
.result{font-size:10px;font-weight:850;letter-spacing:.06em;border-radius:5px;padding:3px 6px}
.result.win{background:rgba(56,232,160,.13);color:var(--green)}
.result.loss{background:rgba(255,70,85,.14);color:var(--red)}
.result.draw{background:rgba(255,191,71,.14);color:var(--amber)}
.result.unknown{background:rgba(255,255,255,.06);color:var(--muted)}
.bar{height:6px;background:rgba(255,255,255,.08);border-radius:99px;overflow:hidden;min-width:70px}
.bar span{display:block;height:100%;border-radius:99px;background:var(--red)}
.bar span.good{background:var(--green)}.bar span.bad{background:var(--red)}
.heatmaps{display:grid;grid-template-columns:1fr;gap:16px}
.heatmap{margin:0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--panel)}
.heatmap img{display:block;width:100%;height:auto}
.heatmap figcaption{padding:11px 13px;font-size:11px;color:var(--muted)}
.notes{display:grid;gap:8px}
.note{font-size:12px;color:#c8d5df;border-left:2px solid var(--amber);background:rgba(255,191,71,.05);padding:7px 10px;border-radius:0 8px 8px 0}
.footer{margin-top:26px;border-top:1px solid var(--line);padding-top:16px;color:var(--muted);font-size:11px}
.footer strong{color:var(--ink)}
.method{columns:2;column-gap:28px;font-size:11px;color:var(--muted)}
.method p{break-inside:avoid;margin:0 0 9px}
@media(max-width:900px){.grid.two,.grid.three,.grid.stats{grid-template-columns:1fr 1fr}.hero{flex-direction:column}.method{columns:1}}
@media(max-width:620px){.grid.two,.grid.three,.grid.stats{grid-template-columns:1fr}.wrap{padding:16px 12px 32px}.hero{padding:18px}}
</style>
</head><body><div class="wrap">

<header class="hero">
  <div>
    <div class="eyebrow">COACH POOL · VALORANT PERFORMANCE REPORT</div>
    <h1>${escapeHtml(report.riotId)}</h1>
    <div class="sub">${escapeHtml(recordLabel(s))} · ${s.games} standard games · ${s.kills}K / ${s.deaths}D / ${s.assists}A
      ${s.rank ? ` · ${escapeHtml(s.rank)}` : ''} · ${escapeHtml(report.isDemo ? 'synthetic demo' : `Henrik ${report.affinity ?? '?'}`)}
    </div>
    <div>
      <span class="pill">${s.wins + s.losses > 0 ? `${winRateLabel(s)} win rate (draws excluded)` : 'no decided games'}</span>
      <span class="pill">${s.maps.length} maps</span>
      <span class="pill">${s.agents.length} agents</span>
      <span class="pill">${report.advanced ? `${report.advanced.detailGames} detailed games` : 'summary only'}</span>
      ${report.isDemo ? '<span class="pill">DEMO#1234 synthetic data</span>' : ''}
    </div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="k">WIN RATE</div><div class="v ${
        s.winRate === null ? 'amber small' : s.winRate >= 55 ? 'good' : s.winRate < 45 ? 'bad' : 'amber'
      }">${winRateLabel(s)}</div></div>
      <div class="hero-stat"><div class="k">K/D</div><div class="v ${s.kd >= 1.1 ? 'good' : s.kd < 0.9 ? 'bad' : ''}">${s.kd}</div></div>
      <div class="hero-stat"><div class="k">ACS</div><div class="v">${num(s.avgCombatScore)}</div></div>
      <div class="hero-stat"><div class="k">ADR</div><div class="v">${num(adv?.adr)}</div></div>
      <div class="hero-stat"><div class="k">HS HIT</div><div class="v">${num(adv?.hsHitRate, '%')}</div></div>
    </div>
  </div>
  <div style="text-align:right;min-width:190px">
    <div class="sub">Generated ${escapeHtml(report.generatedAt.slice(0, 19).replace('T', ' '))} UTC</div>
    <div style="margin-top:10px"><a href="${escapeHtml(trackerUrl)}">Tracker.gg profile</a></div>
    <div style="margin-top:6px"><a href="/okf/${encodeURIComponent(report.riotId)}">OKF JSON</a></div>
    <div style="margin-top:14px;font-size:11px;color:var(--muted);max-width:220px;margin-left:auto">Every number below comes from Henrik stored matches and v4 match detail. Inferences are labelled.</div>
  </div>
</header>

<section class="section">
  <div class="section-head"><h2>The one thing to fix next</h2><span>deterministic, evidence-ranked, never invented</span></div>
  ${
    primary
      ? insightCard(primary, true)
      : '<div class="card"><p class="claim">No coaching claim clears the evidence bar in this sample.</p><p class="inference">Play more standard games and re-run the analysis. Small samples are not a diagnosis.</p></div>'
  }
</section>

${
  nextChecks
    ? `<section class="section"><div class="section-head"><h2>Next checks</h2><span>secondary leaks, one category each</span></div><div class="grid two">${nextChecks}</div></section>`
    : ''
}

<section class="section">
  <div class="section-head"><h2>Deep stats</h2><span>${report.advanced ? `${report.advanced.detailRounds} rounds with v4 detail` : 'v4 detail unavailable'}</span></div>
  ${adv ? `<div class="grid stats">${statCards}</div>` : '<div class="card"><p class="claim">Round-level stats need v4 match detail. Summary W/L, K/D, ACS, map and agent splits are still exact.</p></div>'}
</section>

<section class="section">
  <div class="section-head"><h2>Maps</h2><span>win rate excludes draws</span></div>
  <div class="table-wrap"><table><thead><tr><th>Map</th><th>G</th><th>W-L</th><th>WR</th><th>Detail</th><th>Avg death</th><th>Early &lt;30s</th><th>Top death area</th><th>Killed by</th></tr></thead><tbody>${mapRows || '<tr><td colspan="9" class="muted">No map sample.</td></tr>'}</tbody></table></div>
</section>

${
  heatmaps.size
    ? `<section class="section"><div class="section-head"><h2>Death zones</h2><span>aggregated per map, official minimap transform</span></div><div class="heatmaps">${heatmapCards}</div></section>`
    : ''
}

<section class="section">
  <div class="grid two">
    <div class="card"><div class="section-head"><h2>Agents</h2><span>K/D and WR</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Agent</th><th>G</th><th>W-L</th><th>WR</th><th>K/D</th></tr></thead><tbody>${agentRows || '<tr><td colspan="5" class="muted">No agent sample.</td></tr>'}</tbody></table></div></div>
    <div class="card"><div class="section-head"><h2>Death areas</h2><span>${adv ? `${adv.labeledDeaths} labeled deaths` : 'needs v4 callouts'}</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Area</th><th>Deaths</th><th>Share</th><th></th></tr></thead><tbody>${calloutRows || '<tr><td colspan="4" class="muted">No callout labels.</td></tr>'}</tbody></table></div></div>
  </div>
</section>

<section class="section">
  <div class="grid two">
    <div class="card"><div class="section-head"><h2>Weapons that killed you</h2><span>v4 kill feed</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Weapon</th><th>Deaths</th><th>%</th></tr></thead><tbody>${killedByRows || '<tr><td colspan="3" class="muted">No death detail.</td></tr>'}</tbody></table></div></div>
    <div class="card"><div class="section-head"><h2>Your kill weapons</h2><span>v4 kill feed</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Weapon</th><th>Kills</th><th>%</th></tr></thead><tbody>${killWeaponRows || '<tr><td colspan="3" class="muted">No kill detail.</td></tr>'}</tbody></table></div></div>
  </div>
</section>

<section class="section">
  <div class="section-head"><h2>Economy</h2><span>${adv ? `average loadout ${num(adv.economy.myAvgLoadout)}` : 'needs v4 round detail'}</span></div>
  <div class="table-wrap"><table><thead><tr><th>Buy type</th><th>Rounds</th><th>Wins</th><th>Losses</th><th>WR</th><th></th></tr></thead><tbody>${economy || '<tr><td colspan="6" class="muted">No economy detail.</td></tr>'}</tbody></table></div>
</section>

${
  team
    ? `<section class="section">
  <div class="section-head"><h2>Team context</h2><span>kill-feed snapshots · support range ${supportRadius}u · trade window ${tradeWindowSec}s</span></div>
  <div class="grid two">
    <div class="card"><div class="section-head"><h2>Spacing & trades</h2><span>drives the coach claims</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Metric</th><th>Count</th><th>Rate</th></tr></thead><tbody>${
      teamRows || '<tr><td colspan="3" class="muted">Not enough v4 detail.</td></tr>'
    }</tbody></table></div></div>
    <div class="card"><div class="section-head"><h2>Teammates (games co-played)</h2><span>supported deaths · traded near you</span></div><div class="table-wrap" style="border:0"><table style="min-width:0"><thead><tr><th>Player</th><th>Agent</th><th>K/D/A</th><th>G</th><th>Supp.</th><th>Traded</th><th>Near you</th><th>You traded</th></tr></thead><tbody>${
      mateRows || '<tr><td colspan="8" class="muted">No teammate detail parsed.</td></tr>'
    }</tbody></table></div></div>
  </div>
</section>`
    : ''
}

<section class="section">
  <div class="section-head"><h2>Match log</h2><span>newest first · only Competitive and Unrated</span></div>
  <div class="table-wrap"><table><thead><tr><th>Result</th><th>Map</th><th>Agent</th><th>K/D/A</th><th>ACS</th><th>Rounds</th><th>Score (you first)</th><th>Detail</th><th>Date</th><th>Rank</th></tr></thead><tbody>${matchRows || '<tr><td colspan="10" class="muted">No standard matches.</td></tr>'}</tbody></table></div>
</section>

${
  report.notes.length
    ? `<section class="section"><div class="section-head"><h2>Data notes</h2><span>what this sample does and does not prove</span></div><div class="notes">${report.notes
        .map((n) => `<div class="note">${escapeHtml(n)}</div>`)
        .join('')}</div></section>`
    : ''
}

<section class="section">
  <div class="section-head"><h2>Method</h2><span>so every number can be checked</span></div>
  <div class="card method">
    <p><strong>Scope.</strong> Only Competitive and Unrated. Deathmatch, Swiftplay, custom games and remakes are excluded before any metric is computed.</p>
    <p><strong>Record.</strong> Draws are kept as draws and excluded from win rate. An undetermined result is never counted as a loss.</p>
    <p><strong>ACS.</strong> Total combat score divided by total rounds. It is not an average of per-game ACS.</p>
    <p><strong>ADR.</strong> Damage dealt to players divided by rounds with v4 detail. Riot's damage total includes utility damage.</p>
    <p><strong>HS hit rate.</strong> Headshot hits divided by all recorded hits. The v4 feed exposes hit distribution, not per-death headshots or first-bullet accuracy.</p>
    <p><strong>KAST.</strong> A round counts if you got a kill, an assist, survived, or your death was traded within 5 seconds.</p>
    <p><strong>Trades.</strong> A death is traded when a teammate kills the killer within 5 seconds. A trade kill is your kill on an enemy who had just killed a teammate within 5 seconds.</p>
    <p><strong>Spacing.</strong> "Support range" means at least one living teammate was within ${report.supportRadius} world units at the kill-feed snapshot (roughly one swing/trade distance). Positions come from Riot's per-kill snapshots, not continuous tracking, so a death with no snapshot stays unlabeled.</p>
    <p><strong>Holistic dimensions.</strong> Aim uses damage per kill, dealt/received ratio, weapon-class kill shares and headshot-hit distribution (never per-death headshots). Movement/reset uses kill-then-die rounds, late deaths after 60s and post-plant deaths from plant timestamps. Decisions use first-blood/first-death round conversion and deaths while numerically ahead. Ability use is aggregate casts per round only, because the provider exposes no per-round cast timing. Lobby percentiles rank you against the other nine players in the same matches.</p>
    <p><strong>Opening duels.</strong> First blood or first death. Opening win rate is first bloods divided by opening duels.</p>
    <p><strong>Buy types.</strong> Pistol rounds are rounds 1 and 13. Other rounds use the team's average loadout value: under 1500 eco, 1500-2999 force, 3000+ full buy.</p>
    <p><strong>Death locations.</strong> Riot world coordinates projected with the official minimap transform. Callouts are the nearest valorant-api callout within ${MAX_CALLOUT_DISTANCE} world units; deaths outside that radius stay unlabeled.</p>
    <p><strong>Confidence.</strong> A deterministic sample-size and effect-size heuristic. It is a caution label, not a probability.</p>
  </div>
</section>

<footer class="footer">
  <strong>Provenance.</strong> ${escapeHtml(report.isDemo ? 'demo:synthetic' : `henrik:${report.affinity ?? 'ap'} + valorant-api.com maps/agents/weapons`)} · fetched ${escapeHtml(report.fetchedAt)} · generated ${escapeHtml(report.generatedAt)}.
  <div style="margin-top:7px">Coach Pool does not claim to know your aim, reaction time, comms, or team quality. It only reports what this sample can prove.</div>
</footer>

</div></body></html>`;
}

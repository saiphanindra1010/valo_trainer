import sharp from 'sharp';
import { FetchResult } from '../data/types';
import { DashboardReport, recordLabel } from './report';

const W = 1280;
const H = 820;
const BG = '#0b141c';
const PANEL = '#0f1c26';
const PANEL2 = '#122430';
const INK = '#f4f7fb';
const MUTED = '#93a4b3';
const RED = '#ff4655';
const AMBER = '#ffbf47';
const GREEN = '#38e8a0';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrap(text: string, maxChars: number): string[] {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (!line) line = word;
    else if (`${line} ${word}`.length <= maxChars) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function linesSvg(
  lines: string[],
  x: number,
  y: number,
  size: number,
  fill: string,
  weight = 400,
  lineHeight = Math.round(size * 1.35)
): string {
  return lines
    .map(
      (line, i) =>
        `<text x="${x}" y="${y + i * lineHeight}" font-family="sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(
          line
        )}</text>`
    )
    .join('');
}

function statBox(
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  value: string,
  note: string,
  color = INK
): string {
  return (
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${PANEL}" stroke="rgba(255,255,255,0.07)"/>` +
    `<text x="${x + 14}" y="${y + 22}" font-family="sans-serif" font-size="10" font-weight="800" letter-spacing="1.2" fill="${MUTED}">${esc(
      label.toUpperCase()
    )}</text>` +
    `<text x="${x + 14}" y="${y + 52}" font-family="sans-serif" font-size="25" font-weight="850" fill="${color}">${esc(
      value
    )}</text>` +
    `<text x="${x + 14}" y="${y + h - 12}" font-family="sans-serif" font-size="9" fill="${MUTED}">${esc(note)}</text>`
  );
}

export async function renderDashboard(_res: FetchResult, report: DashboardReport): Promise<Buffer> {
  const s = report.summary;
  const a = report.advanced;
  const parts: string[] = [];
  parts.push(`<rect width="${W}" height="${H}" fill="${BG}"/>`);
  parts.push(`<rect width="${W}" height="102" fill="#0f1923"/>`);
  parts.push(`<rect y="99" width="${W}" height="3" fill="${RED}"/>`);
  parts.push(
    `<text x="32" y="38" font-family="sans-serif" font-size="11" font-weight="800" letter-spacing="2" fill="${RED}">COACH POOL · PERFORMANCE REPORT</text>`
  );
  parts.push(
    `<text x="32" y="70" font-family="sans-serif" font-size="30" font-weight="850" fill="${INK}">${esc(report.riotId)}</text>`
  );
  parts.push(
    `<text x="32" y="90" font-family="sans-serif" font-size="12" fill="${MUTED}">${esc(
      `${recordLabel(s)} · ${s.games} standard games · ${s.kills}K / ${s.deaths}D / ${s.assists}A${
        s.rank ? ` · ${s.rank}` : ''
      }`
    )}</text>`
  );
  parts.push(
    `<text x="${W - 32}" y="38" text-anchor="end" font-family="sans-serif" font-size="11" fill="${MUTED}">${
      report.isDemo ? 'SYNTHETIC DEMO DATA' : `HENRIK ${esc(report.affinity ?? '?')}`
    }</text>`
  );
  parts.push(
    `<text x="${W - 32}" y="61" text-anchor="end" font-family="sans-serif" font-size="12" font-weight="800" fill="${
      s.winRate === null ? AMBER : s.winRate >= 55 ? GREEN : s.winRate < 45 ? RED : AMBER
    }">${s.winRate === null ? 'NO DECIDED GAMES' : `${s.winRate}% WIN RATE`}</text>`
  );
  parts.push(
    `<text x="${W - 32}" y="82" text-anchor="end" font-family="sans-serif" font-size="10" fill="${MUTED}">draws excluded · ${esc(
      report.generatedAt.slice(0, 10)
    )}</text>`
  );

  // Left: exact stat grid. Four boxes must end before the right panel starts.
  const bw = 156;
  const bh = 82;
  const gap = 10;
  const x0 = 32;
  const y0 = 124;
  const stats = [
    ['K/D', String(s.kd), `${s.kills} kills / ${s.deaths} deaths`, s.kd >= 1.1 ? GREEN : s.kd < 0.9 ? RED : INK],
    ['ACS', s.avgCombatScore === null ? ',' : String(s.avgCombatScore), 'combat score / round', INK],
    ['ADR', a?.adr === null || a?.adr === undefined ? ',' : String(a.adr), 'damage / round', INK],
    [
      'HS HIT',
      a?.hsHitRate === null || a?.hsHitRate === undefined ? ',' : `${a.hsHitRate}%`,
      a ? `${a.headshotHits}/${a.totalHits} hits` : 'needs v4 detail',
      INK
    ],
    [
      'KAST',
      a?.kastPct === null || a?.kastPct === undefined ? ',' : `${a.kastPct}%`,
      'kill/assist/survive/trade',
      INK
    ],
    [
      'SURVIVAL',
      a?.survivalPct === null || a?.survivalPct === undefined ? ',' : `${a.survivalPct}%`,
      a ? `${a.detailRounds} rounds` : 'needs v4 detail',
      INK
    ],
    [
      'OPENING',
      a?.opening.winRate === null || a?.opening.winRate === undefined ? ',' : `${a.opening.winRate}%`,
      a ? `${a.opening.firstBloods} FB / ${a.opening.firstDeaths} FD` : 'needs v4 detail',
      INK
    ],
    [
      'TRADED',
      a?.trades.tradedPct === null || a?.trades.tradedPct === undefined ? ',' : `${a.trades.tradedPct}%`,
      a ? `${a.trades.tradedDeaths} traded deaths` : 'needs v4 detail',
      INK
    ]
  ];
  stats.forEach((row, i) => {
    const col = i % 4;
    const line = Math.floor(i / 4);
    const x = x0 + col * (bw + gap);
    const y = y0 + line * (bh + gap);
    parts.push(statBox(x, y, bw, bh, row[0], row[1], row[2], row[3]));
  });

  // Left: maps.
  let my = 330;
  parts.push(
    `<text x="32" y="${my}" font-family="sans-serif" font-size="11" font-weight="800" letter-spacing="1.5" fill="${MUTED}">MAPS</text>`
  );
  my += 18;
  for (const m of report.maps.slice(0, 6)) {
    const wr = m.wr;
    const color = wr === null ? MUTED : wr >= 55 ? GREEN : wr < 45 ? RED : AMBER;
    parts.push(
      `<text x="32" y="${my}" font-family="sans-serif" font-size="12" font-weight="700" fill="${INK}">${esc(m.map)}</text>` +
        `<text x="238" y="${my}" font-family="sans-serif" font-size="11" fill="${MUTED}">${m.games}G · ${m.wins}W-${m.losses}L${
          m.draws ? `-${m.draws}D` : ''
        }</text>` +
        `<text x="392" y="${my}" text-anchor="end" font-family="sans-serif" font-size="12" font-weight="800" fill="${color}">${
          wr === null ? ',' : `${wr}%`
        }</text>` +
        `<rect x="404" y="${my - 8}" width="120" height="6" rx="3" fill="rgba(255,255,255,0.08)"/>` +
        `<rect x="404" y="${my - 8}" width="${wr === null ? 0 : Math.round((wr / 100) * 120)}" height="6" rx="3" fill="${color}"/>`
    );
    my += 25;
  }

  // Left: timing and role facts.
  my = 536;
  parts.push(
    `<text x="32" y="${my}" font-family="sans-serif" font-size="11" font-weight="800" letter-spacing="1.5" fill="${MUTED}">ROUND SHAPE</text>`
  );
  my += 21;
  const timing = [
    `Average death: ${s.timing.avgDeathSec === null ? ',' : `${s.timing.avgDeathSec}s`}`,
    `Deaths before 30s: ${s.timing.earlyDeathPct === null ? ',' : `${s.timing.earlyDeathPct}%`} (${s.timing.sampleDeaths} timed deaths)`,
    `Attack: ${a?.sides.attack.wr === null || a?.sides.attack.wr === undefined ? ',' : `${a.sides.attack.wr}%`} (${a?.sides.attack.wins ?? 0}-${a?.sides.attack.losses ?? 0})`,
    `Defense: ${a?.sides.defense.wr === null || a?.sides.defense.wr === undefined ? ',' : `${a.sides.defense.wr}%`} (${a?.sides.defense.wins ?? 0}-${a?.sides.defense.losses ?? 0})`,
    `Avg loadout: ${a?.economy.myAvgLoadout ?? ','} · multikills ${a?.multikills.double ?? 0}/${a?.multikills.triple ?? 0}/${a?.multikills.quad ?? 0}/${a?.multikills.ace ?? 0}`,
    `Plants / defuses: ${a?.plants ?? 0} / ${a?.defuses ?? 0} · clutches ${a?.clutches ?? 0} · aces ${a?.aces ?? 0}`
  ];
  parts.push(linesSvg(timing, 32, my, 11, '#c8d5df', 400, 19));

  // Right: primary coach card.
  const px = 716;
  const py = 124;
  const pw = W - px - 32;
  const ph = 452;
  parts.push(
    `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="14" fill="${PANEL2}" stroke="rgba(255,70,85,0.36)"/>` +
      `<rect x="${px}" y="${py}" width="${pw}" height="4" rx="2" fill="${RED}"/>`
  );
  parts.push(
    `<text x="${px + 20}" y="${py + 30}" font-family="sans-serif" font-size="10" font-weight="800" letter-spacing="1.5" fill="${RED}">THE ONE THING</text>`
  );
  if (report.primary) {
    const p = report.primary;
    // Wrap to the actual panel width (pw px at this font size), not a fixed
    // narrow column, so sentences are never clipped mid-word.
    const claimW = Math.max(40, Math.floor((pw - 40) / 7.2));
    const bodyW = Math.max(48, Math.floor((pw - 40) / 5.6));
    const title = p.title.length > 38 ? `${p.title.slice(0, 37)}…` : p.title;
    parts.push(
      `<text x="${px + 20}" y="${py + 58}" font-family="sans-serif" font-size="21" font-weight="850" fill="${INK}">${esc(
        title
      )}</text>`
    );
    parts.push(
      `<text x="${px + pw - 20}" y="${py + 30}" text-anchor="end" font-family="sans-serif" font-size="10" font-weight="800" fill="${
        p.confidence === 'HIGH' ? GREEN : p.confidence === 'MEDIUM' ? AMBER : MUTED
      }">${p.confidence}</text>`
    );
    const claim = wrap(p.claim, claimW).slice(0, 4);
    parts.push(linesSvg(claim, px + 20, py + 84, 13, INK, 400, 18));
    let cy = py + 84 + claim.length * 18 + 10;
    parts.push(
      `<text x="${px + 20}" y="${cy}" font-family="sans-serif" font-size="10" font-weight="800" letter-spacing="1.2" fill="${MUTED}">EVIDENCE</text>`
    );
    cy += 17;
    const evidence = p.evidence.flatMap((e) => wrap(e, bodyW)).slice(0, 6);
    parts.push(linesSvg(evidence, px + 20, cy, 10, '#c8d5df', 400, 15));
    cy += evidence.length * 15 + 12;
    const inference = wrap(`Inference: ${p.inference}`, bodyW).slice(0, 3);
    parts.push(linesSvg(inference, px + 20, cy, 10, '#c8d5df', 400, 14));
    cy += inference.length * 14 + 12;
    const drill = wrap(`Drill: ${p.drill}`, bodyW - 4).slice(0, 3);
    const drillH = Math.max(40, drill.length * 14 + 16);
    parts.push(
      `<rect x="${px + 20}" y="${cy}" width="${pw - 40}" height="${drillH}" rx="8" fill="rgba(255,191,71,0.07)"/>` +
        `<rect x="${px + 20}" y="${cy}" width="3" height="${drillH}" fill="${AMBER}"/>`
    );
    parts.push(linesSvg(drill, px + 32, cy + 18, 10, '#f0e6cf', 400, 14));
    cy += drillH + 10;
    const metric = wrap(`Metric: ${p.metric}`, bodyW).slice(0, 2);
    const metricH = Math.max(36, metric.length * 14 + 16);
    parts.push(
      `<rect x="${px + 20}" y="${cy}" width="${pw - 40}" height="${metricH}" rx="8" fill="rgba(56,232,160,0.06)"/>` +
        `<rect x="${px + 20}" y="${cy}" width="3" height="${metricH}" fill="${GREEN}"/>`
    );
    parts.push(linesSvg(metric, px + 32, cy + 17, 10, '#d9f6ea', 400, 14));
    parts.push(
      `<text x="${px + 20}" y="${py + ph - 14}" font-family="sans-serif" font-size="9" fill="${MUTED}">${esc(
        p.sample
      )}</text>`
    );
  } else {
    parts.push(
      `<text x="${px + 20}" y="${py + 62}" font-family="sans-serif" font-size="15" font-weight="700" fill="${INK}">No claim clears the evidence bar.</text>`
    );
    parts.push(
      linesSvg(
        wrap('Play more standard games, then re-run the analysis. A small sample is not a diagnosis.', 54),
        px + 20,
        py + 90,
        12,
        MUTED
      )
    );
  }

  // Right: next checks.
  let ny = 596;
  parts.push(
    `<text x="${px}" y="${ny}" font-family="sans-serif" font-size="11" font-weight="800" letter-spacing="1.5" fill="${MUTED}">NEXT CHECKS</text>`
  );
  ny += 16;
  const checks = report.nextChecks.length
    ? report.nextChecks
    : report.insights.filter((i) => i.id !== report.primary?.id).slice(0, 2);
  for (const check of checks.slice(0, 2)) {
    parts.push(
      `<rect x="${px}" y="${ny}" width="${pw}" height="62" rx="10" fill="${PANEL}" stroke="rgba(255,255,255,0.06)"/>`
    );
    parts.push(
      `<text x="${px + 14}" y="${ny + 19}" font-family="sans-serif" font-size="10" font-weight="800" fill="${RED}">${esc(
        check.category.toUpperCase()
      )}</text>`
    );
    parts.push(
      `<text x="${px + 14}" y="${ny + 37}" font-family="sans-serif" font-size="12" font-weight="700" fill="${INK}">${esc(
        check.title
      )}</text>`
    );
    const claimLines = wrap(check.claim, 72);
    const claim = claimLines.length > 1 ? `${claimLines[0]}…` : claimLines[0] ?? '';
    parts.push(
      `<text x="${px + 14}" y="${ny + 52}" font-family="sans-serif" font-size="9" fill="${MUTED}">${esc(claim)}</text>`
    );
    ny += 70;
  }
  if (!checks.length) {
    parts.push(
      `<text x="${px}" y="${ny + 16}" font-family="sans-serif" font-size="11" fill="${MUTED}">No secondary leak in this sample.</text>`
    );
  }

  parts.push(
    `<text x="32" y="${H - 22}" font-family="sans-serif" font-size="9" fill="rgba(244,247,251,0.42)">Deterministic analytics: draws excluded from WR · standard modes only · death maps use official minimap transform · no invented numbers</text>`
  );
  parts.push(
    `<text x="${W - 32}" y="${H - 22}" text-anchor="end" font-family="sans-serif" font-size="9" fill="rgba(244,247,251,0.42)">${
      report.isDemo ? 'demo:synthetic' : `henrik:${esc(report.affinity ?? 'ap')}`
    } + valorant-api.com</text>`
  );

  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

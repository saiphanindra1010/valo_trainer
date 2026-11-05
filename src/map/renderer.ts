import sharp from 'sharp';
import { calloutLabel, getMapImageBuffer, getMapMeta, mapPointToPixels } from '../data/valorantApi';
import { DeathDetail, LiteMatch } from '../data/types';
import type { MapMeta } from '../data/mapTypes';

const MAP_SIZE = 1024;
const PAD = 32;
const HEADER = 104;
const FOOTER = 52;
const SIDEBAR = 332;
const W = MAP_SIZE + PAD * 2 + SIDEBAR;
const H = HEADER + MAP_SIZE + FOOTER;
const MAP_X = PAD;
const MAP_Y = HEADER;
const SIDEBAR_X = MAP_X + MAP_SIZE + 24;

const INK = '#f4f7fb';
const MUTED = 'rgba(244,247,251,0.62)';
const RED = '#ff4655';
const AMBER = '#ffbf47';
const GREEN = '#38e8a0';

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeText(value: string, max: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface PlotPoint {
  death: DeathDetail;
  x: number;
  y: number;
  u: number;
  v: number;
  outOfBounds: boolean;
  /** Original projected position when the marker was nudged to avoid overlap. */
  originX?: number;
  originY?: number;
}

function plotDeaths(meta: MapMeta, deaths: DeathDetail[]): PlotPoint[] {
  return deaths.map((death) => {
    const p = mapPointToPixels(meta, death.x, death.y, MAP_SIZE, MAP_SIZE, MAP_X, MAP_Y);
    return {
      death,
      x: p.x,
      y: p.y,
      u: p.u,
      v: p.v,
      outOfBounds: p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1
    };
  });
}

/**
 * Death order is meaningful, so overlapping markers must not hide earlier
 * numbers. Nudge a colliding marker around its true spot and keep a leader line
 * back to the original point; the projection itself stays untouched.
 */
function spreadMarkers(points: PlotPoint[], radius: number): PlotPoint[] {
  const placed: { x: number; y: number }[] = [];
  const minimum = radius * 2 + 2;
  return points.map((point) => {
    if (point.outOfBounds) return point;
    const free = (x: number, y: number): boolean =>
      x >= MAP_X + radius &&
      x <= MAP_X + MAP_SIZE - radius &&
      y >= MAP_Y + radius &&
      y <= MAP_Y + MAP_SIZE - radius &&
      !placed.some((other) => Math.hypot(other.x - x, other.y - y) < minimum);
    if (free(point.x, point.y)) {
      placed.push({ x: point.x, y: point.y });
      return point;
    }
    for (let ring = 1; ring <= 4; ring++) {
      const distance = ring * (radius * 1.5 + 4);
      for (let step = 0; step < 8; step++) {
        const angle = (Math.PI / 4) * step + ring * 0.35;
        const x = point.x + Math.cos(angle) * distance;
        const y = point.y + Math.sin(angle) * distance;
        if (!free(x, y)) continue;
        placed.push({ x, y });
        return { ...point, x, y, originX: point.x, originY: point.y };
      }
    }
    placed.push({ x: point.x, y: point.y });
    return point;
  });
}

function calloutSvg(
  meta: MapMeta,
  counts: Map<string, number>,
  points: { x: number; y: number }[],
  markerRadius = 16
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const active: { name: string; count: number; x: number; y: number }[] = [];
  for (const callout of meta.callouts) {
    const p = mapPointToPixels(meta, callout.location.x, callout.location.y, MAP_SIZE, MAP_SIZE, MAP_X, MAP_Y);
    if (p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1) continue;
    const name = calloutLabel(callout);
    if (!name) continue;
    // One label per distinct callout name. The same area can appear more than
    // once in valorant-api (for example Kasbah spawns); drawing both copies
    // doubles the label and makes a single death look like two areas.
    if (seen.has(name)) continue;
    seen.add(name);
    const count = counts.get(name) ?? 0;
    if (count > 0) {
      active.push({ name, count, x: p.x, y: p.y });
    } else {
      // Context only: unlabelled dots keep the map readable while the sidebar
      // carries the full area ranking.
      parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2" fill="rgba(15,25,35,0.34)"/>`);
    }
  }

  // Place the busiest areas first, then move each label to the first free slot
  // around its callout. Labels never cover a death marker or each other.
  active.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const obstacles = points.map((p) => ({
    x: p.x - markerRadius,
    y: p.y - markerRadius,
    w: markerRadius * 2,
    h: markerRadius * 2
  }));
  const placed: typeof obstacles = [];
  for (const item of active) {
    const text = `${normalizeText(item.name, 18)} ${item.count}`;
    const w = Math.round(18 + text.length * 6.5);
    const h = 22;
    const candidates: typeof obstacles = [];
    for (const distance of [10, 30, 52, 74]) {
      candidates.push(
        { x: item.x + distance, y: item.y - h / 2, w, h },
        { x: item.x - distance - w, y: item.y - h / 2, w, h },
        { x: item.x - w / 2, y: item.y - distance - h, w, h },
        { x: item.x - w / 2, y: item.y + distance, w, h },
        { x: item.x + distance * 0.72, y: item.y - h - distance * 0.72, w, h },
        { x: item.x - w - distance * 0.72, y: item.y - h - distance * 0.72, w, h },
        { x: item.x + distance * 0.72, y: item.y + distance * 0.72, w, h },
        { x: item.x - w - distance * 0.72, y: item.y + distance * 0.72, w, h }
      );
    }

    parts.push(
      `<circle cx="${item.x.toFixed(1)}" cy="${item.y.toFixed(1)}" r="3" fill="#0b141c" stroke="#f4f7fb" stroke-width="1.5"/>`
    );
    const box = candidates.find(
      (candidate) =>
        candidate.x >= MAP_X + 2 &&
        candidate.y >= MAP_Y + 2 &&
        candidate.x + candidate.w <= MAP_X + MAP_SIZE - 2 &&
        candidate.y + candidate.h <= MAP_Y + MAP_SIZE - 2 &&
        !obstacles.some(
          (o) =>
            candidate.x < o.x + o.w && candidate.x + candidate.w > o.x && candidate.y < o.y + o.h && candidate.y + candidate.h > o.y
        ) &&
        !placed.some(
          (o) =>
            candidate.x < o.x + o.w && candidate.x + candidate.w > o.x && candidate.y < o.y + o.h && candidate.y + candidate.h > o.y
        )
    );
    if (!box) continue;
    placed.push(box);
    const anchorX = Math.max(box.x, Math.min(item.x, box.x + box.w));
    const anchorY = Math.max(box.y, Math.min(item.y, box.y + box.h));
    parts.push(
      `<line x1="${item.x.toFixed(1)}" y1="${item.y.toFixed(1)}" x2="${anchorX.toFixed(1)}" y2="${anchorY.toFixed(
        1
      )}" stroke="rgba(11,20,28,0.55)" stroke-width="1"/>`
    );
    parts.push(
      `<rect x="${box.x.toFixed(1)}" y="${box.y.toFixed(1)}" width="${box.w}" height="${box.h}" rx="5" fill="#0b141c" fill-opacity="0.9" stroke="rgba(255,255,255,0.58)"/>`
    );
    parts.push(
      `<text x="${(box.x + 9).toFixed(1)}" y="${(box.y + 15).toFixed(
        1
      )}" font-family="sans-serif" font-size="12" font-weight="700" fill="#f4f7fb">${escapeXml(text)}</text>`
    );
  }
  return parts.join('');
}

function bar(x: number, y: number, width: number, value: number, max: number, color: string): string {
  const w = max > 0 ? Math.max(2, Math.round((value / max) * width)) : 0;
  return (
    `<rect x="${x}" y="${y}" width="${width}" height="6" rx="3" fill="rgba(255,255,255,0.09)"/>` +
    `<rect x="${x}" y="${y}" width="${w}" height="6" rx="3" fill="${color}"/>`
  );
}

function commonHeader(title: string, subtitle: string): string {
  // The data overlay must stay transparent over the map art. Only the header
  // strip is painted here; the full canvas background belongs to the base layer.
  return (
    `<rect x="0" y="0" width="${W}" height="${HEADER}" fill="#0f1923"/>` +
    `<rect x="0" y="${HEADER - 3}" width="${W}" height="3" fill="${RED}"/>` +
    `<text x="32" y="47" font-family="sans-serif" font-size="27" font-weight="800" fill="${INK}">${escapeXml(title)}</text>` +
    `<text x="32" y="76" font-family="sans-serif" font-size="14" fill="${MUTED}">${escapeXml(subtitle)}</text>` +
    `<text x="${W - 32}" y="47" text-anchor="end" font-family="sans-serif" font-size="13" font-weight="700" fill="${RED}">COACH POOL</text>` +
    `<text x="${W - 32}" y="70" text-anchor="end" font-family="sans-serif" font-size="11" fill="${MUTED}">VALORANT DEATH MAP</text>`
  );
}

function footer(text: string): string {
  return (
    `<rect x="0" y="${H - FOOTER}" width="${W}" height="${FOOTER}" fill="#0f1923"/>` +
    `<text x="32" y="${H - 20}" font-family="sans-serif" font-size="11" fill="${MUTED}">${escapeXml(text)}</text>` +
    `<text x="${W - 32}" y="${H - 20}" text-anchor="end" font-family="sans-serif" font-size="11" fill="rgba(244,247,251,0.38)">world coordinates → official minimap transform</text>`
  );
}

function mapFrame(): string {
  return (
    `<rect x="${MAP_X - 5}" y="${MAP_Y - 5}" width="${MAP_SIZE + 10}" height="${MAP_SIZE + 10}" rx="8" fill="#111f29" stroke="rgba(255,255,255,0.12)"/>` +
    `<rect x="${MAP_X}" y="${MAP_Y}" width="${MAP_SIZE}" height="${MAP_SIZE}" fill="#e9edf1"/>`
  );
}

function mapBorder(): string {
  return (
    `<rect x="${MAP_X - 5}" y="${MAP_Y - 5}" width="${MAP_SIZE + 10}" height="${MAP_SIZE + 10}" rx="8" fill="none" stroke="rgba(255,255,255,0.18)"/>`
  );
}

async function composite(mapName: string, overlay: string): Promise<Buffer> {
  const mapBuf = await getMapImageBuffer(mapName, 'icon').catch(() => null);
  const base = mapBuf
    ? await sharp(mapBuf).resize(MAP_SIZE, MAP_SIZE, { fit: 'fill' }).png().toBuffer()
    : await sharp({
        create: {
          width: MAP_SIZE,
          height: MAP_SIZE,
          channels: 4,
          background: '#d7dde4'
        }
      })
        .png()
        .toBuffer();
  const baseLayer = Buffer.from(
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${W}" height="${H}" fill="#0b141c"/>` +
      `<rect x="0" y="0" width="${W}" height="${HEADER}" fill="#0f1923"/>` +
      `<rect x="0" y="${HEADER - 3}" width="${W}" height="3" fill="${RED}"/>` +
      `${mapFrame()}</svg>`
  );
  // Build the final canvas in three layers: dark chrome, map art, transparent data overlay.
  const chrome = await sharp(baseLayer)
    .composite([{ input: base, top: MAP_Y, left: MAP_X }])
    .png()
    .toBuffer();
  return sharp(chrome).composite([{ input: Buffer.from(overlay), top: 0, left: 0 }]).png().toBuffer();
}

function resultLabel(match: LiteMatch): string {
  if (match.outcome === 'win') return 'WIN';
  if (match.outcome === 'loss') return 'LOSS';
  if (match.outcome === 'draw') return 'DRAW';
  return 'UNKNOWN';
}

function resultColor(match: LiteMatch): string {
  if (match.outcome === 'win') return GREEN;
  if (match.outcome === 'loss') return RED;
  if (match.outcome === 'draw') return AMBER;
  return MUTED;
}

function scoreLine(match: LiteMatch): string {
  const score = match.roundScores;
  if (score) {
    const mine = match.team === 'blue' ? score.blue : score.red;
    const theirs = match.team === 'blue' ? score.red : score.blue;
    return `${mine}-${theirs}`;
  }
  return match.rounds ? `${match.rounds} rounds` : 'score unavailable';
}

function matchSubtitle(match: LiteMatch): string {
  const parts = [
    match.agent,
    resultLabel(match),
    scoreLine(match),
    `${match.kills}/${match.deaths}/${match.assists}`,
    `${match.rounds ?? '?'} rounds`
  ];
  return parts.join('  ·  ');
}

function deathLog(match: LiteMatch, points: PlotPoint[], limit = 11): string {
  const rows = points.slice(0, limit);
  let y = 706;
  const parts: string[] = [];
  parts.push(
    `<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="11" font-weight="800" fill="${MUTED}" letter-spacing="1.4">DEATH LOG</text>`
  );
  y += 22;
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i];
    const d = p.death;
    const label = `${i + 1}. ${d.weapon ?? 'Unknown'} · ${d.callout ?? 'unlabeled'} · R${d.round} · ${Math.round(
      d.timeInRoundMs / 1000
    )}s`;
    parts.push(
      `<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="11" fill="${INK}">${escapeXml(
        normalizeText(label, 47)
      )}</text>`
    );
    y += 18;
  }
  if (points.length > limit) {
    parts.push(
      `<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="10" fill="${MUTED}">+${
        points.length - limit
      } more deaths</text>`
    );
  }
  return parts.join('');
}

function sidebarBlock(
  title: string,
  rows: { label: string; count: number; pct?: number }[],
  yStart: number,
  max: number,
  color: string
): string {
  const parts: string[] = [];
  let y = yStart;
  parts.push(
    `<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="11" font-weight="800" fill="${MUTED}" letter-spacing="1.4">${escapeXml(
      title
    )}</text>`
  );
  y += 24;
  if (rows.length === 0) {
    parts.push(`<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="12" fill="${MUTED}">No data</text>`);
    return parts.join('');
  }
  for (const row of rows) {
    const label = normalizeText(row.label, 22);
    const value = row.pct !== undefined ? `${row.count} (${row.pct}%)` : String(row.count);
    parts.push(
      `<text x="${SIDEBAR_X}" y="${y}" font-family="sans-serif" font-size="12" fill="${INK}">${escapeXml(label)}</text>`
    );
    parts.push(
      `<text x="${SIDEBAR_X + 286}" y="${y}" text-anchor="end" font-family="sans-serif" font-size="12" font-weight="700" fill="${color}">${escapeXml(
        value
      )}</text>`
    );
    parts.push(bar(SIDEBAR_X, y + 7, 286, row.count, max, color));
    y += 31;
  }
  return parts.join('');
}

export async function renderMatchHeatmap(match: LiteMatch): Promise<Buffer | null> {
  const meta = await getMapMeta(match.map).catch(() => null);
  const deaths = match.detail?.deaths ?? match.deathsDetail ?? [];
  if (!meta || deaths.length === 0) return null;
  const points = spreadMarkers(plotDeaths(meta, deaths), 14);
  const visible = points.filter((p) => !p.outOfBounds);
  const firstDeathRounds = new Set(
    (match.detail?.rounds ?? []).filter((r) => r.firstDeath).map((r) => r.round)
  );
  const calloutCounts = new Map<string, number>();
  for (const p of points) {
    if (p.death.callout) calloutCounts.set(p.death.callout, (calloutCounts.get(p.death.callout) ?? 0) + 1);
  }
  const weapons = new Map<string, number>();
  for (const p of points) {
    const w = (p.death.weapon ?? 'Unknown').trim() || 'Unknown';
    weapons.set(w, (weapons.get(w) ?? 0) + 1);
  }
  const areas = [...calloutCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([label, count]) => ({ label, count }));
  const weaponRows = [...weapons.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([label, count]) => ({ label, count }));

  const parts: string[] = [];
  parts.push(commonHeader(`${match.map} — ${match.agent} death map`, matchSubtitle(match)));
  parts.push(mapBorder());
  parts.push(calloutSvg(meta, calloutCounts, visible));

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.outOfBounds) continue;
    const first = firstDeathRounds.has(p.death.round);
    const fill = first ? AMBER : RED;
    if (p.originX !== undefined && p.originY !== undefined) {
      parts.push(
        `<line x1="${p.originX.toFixed(1)}" y1="${p.originY.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(
          1
        )}" stroke="rgba(11,20,28,0.4)" stroke-width="1.5"/>`
      );
      parts.push(
        `<circle cx="${p.originX.toFixed(1)}" cy="${p.originY.toFixed(1)}" r="2.5" fill="#0b141c" fill-opacity="0.55"/>`
      );
    }
    parts.push(
      `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="14" fill="${fill}" fill-opacity="0.94" stroke="#ffffff" stroke-width="2.5"/>`
    );
    const n = String(i + 1);
    const size = n.length > 2 ? 9 : 11;
    parts.push(
      `<text x="${p.x.toFixed(1)}" y="${(p.y + 4).toFixed(1)}" text-anchor="middle" font-family="sans-serif" font-size="${size}" font-weight="800" fill="#0b141c">${n}</text>`
    );
  }

  parts.push(
    `<text x="${SIDEBAR_X}" y="132" font-family="sans-serif" font-size="12" fill="${MUTED}">${escapeXml(
      `${points.length} deaths · ${visible.length} plotted`
    )}</text>`
  );
  parts.push(
    `<text x="${SIDEBAR_X}" y="156" font-family="sans-serif" font-size="12" font-weight="800" fill="${resultColor(
      match
    )}">${resultLabel(match)}  ·  ${escapeXml(scoreLine(match))}</text>`
  );
  parts.push(
    `<text x="${SIDEBAR_X}" y="180" font-family="sans-serif" font-size="12" fill="${INK}">${escapeXml(
      `${match.kills}K / ${match.deaths}D / ${match.assists}A · ${match.rounds ?? '?'} rounds`
    )}</text>`
  );
  parts.push(
    `<text x="${SIDEBAR_X}" y="204" font-family="sans-serif" font-size="11" fill="${MUTED}">${escapeXml(
      match.startedAt ? new Date(match.startedAt).toISOString().slice(0, 10) : ''
    )}</text>`
  );
  parts.push(
    `<circle cx="${SIDEBAR_X + 5}" cy="236" r="6" fill="${RED}"/><text x="${SIDEBAR_X + 18}" y="240" font-family="sans-serif" font-size="11" fill="${MUTED}">death</text>` +
      `<circle cx="${SIDEBAR_X + 78}" cy="236" r="6" fill="${AMBER}"/><text x="${SIDEBAR_X + 91}" y="240" font-family="sans-serif" font-size="11" fill="${MUTED}">first death</text>`
  );

  parts.push(sidebarBlock('DEATHS BY AREA', areas, 290, areas[0]?.count ?? 1, RED));
  parts.push(sidebarBlock('KILLED BY', weaponRows, 508, weaponRows[0]?.count ?? 1, AMBER));
  parts.push(deathLog(match, points));
  parts.push(
    footer(
      `${match.map} · ${match.agent} · ${match.mode} · ${points.length} deaths${
        points.length !== visible.length ? ` · ${points.length - visible.length} outside map bounds` : ''
      }`
    )
  );

  return composite(
    match.map,
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`
  );
}

export async function renderDeathsByMap(mapName: string, matches: LiteMatch[]): Promise<Buffer | null> {
  const meta = await getMapMeta(mapName).catch(() => null);
  if (!meta) return null;
  const withDetail = matches.filter((m) => m.map.toLowerCase() === mapName.toLowerCase() && (m.detail?.deaths?.length ?? 0) > 0);
  const deaths = withDetail.flatMap((m) => m.detail?.deaths ?? []);
  if (deaths.length === 0) return null;
  const points = plotDeaths(meta, deaths);
  const visible = points.filter((p) => !p.outOfBounds);
  const calloutCounts = new Map<string, number>();
  for (const p of points) {
    if (p.death.callout) calloutCounts.set(p.death.callout, (calloutCounts.get(p.death.callout) ?? 0) + 1);
  }
  const weapons = new Map<string, number>();
  for (const p of points) {
    const w = (p.death.weapon ?? 'Unknown').trim() || 'Unknown';
    weapons.set(w, (weapons.get(w) ?? 0) + 1);
  }
  const areas = [...calloutCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([label, count]) => ({ label, count, pct: Math.round((count / Math.max(1, visible.length)) * 100) }));
  const weaponRows = [...weapons.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([label, count]) => ({ label, count, pct: Math.round((count / Math.max(1, deaths.length)) * 100) }));

  const parts: string[] = [];
  parts.push(
    commonHeader(
      `${mapName} — death zones`,
      `${withDetail.length} detailed match${withDetail.length === 1 ? '' : 'es'}  ·  ${deaths.length} deaths  ·  ${visible.length} plotted`
    )
  );
  parts.push(mapBorder());
  parts.push(calloutSvg(meta, calloutCounts, visible, 4));
  for (const p of points) {
    if (p.outOfBounds) continue;
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="30" fill="${RED}" fill-opacity="0.055"/>`);
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="17" fill="${RED}" fill-opacity="0.11"/>`);
    parts.push(
      `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5.5" fill="${RED}" fill-opacity="0.88" stroke="#ffffff" stroke-width="1.2"/>`
    );
  }
  parts.push(
    `<text x="${SIDEBAR_X}" y="132" font-family="sans-serif" font-size="12" fill="${MUTED}">${escapeXml(
      `${withDetail.length} matches · ${deaths.length} deaths`
    )}</text>`
  );
  parts.push(
    `<text x="${SIDEBAR_X}" y="156" font-family="sans-serif" font-size="12" font-weight="800" fill="${RED}">${escapeXml(
      `Overlay of ${withDetail.length} games`
    )}</text>`
  );
  parts.push(
    `<text x="${SIDEBAR_X}" y="180" font-family="sans-serif" font-size="11" fill="${MUTED}">${escapeXml(
      'Larger glow = more deaths near that spot'
    )}</text>`
  );
  parts.push(
    `<circle cx="${SIDEBAR_X + 5}" cy="212" r="6" fill="${RED}"/><text x="${SIDEBAR_X + 18}" y="216" font-family="sans-serif" font-size="11" fill="${MUTED}">one death</text>`
  );
  parts.push(sidebarBlock('DEATHS BY AREA', areas, 250, areas[0]?.count ?? 1, RED));
  parts.push(sidebarBlock('KILLED BY', weaponRows, 530, weaponRows[0]?.count ?? 1, AMBER));

  let my = 750;
  parts.push(
    `<text x="${SIDEBAR_X}" y="${my}" font-family="sans-serif" font-size="11" font-weight="800" fill="${MUTED}" letter-spacing="1.4">MATCHES</text>`
  );
  my += 22;
  for (const match of withDetail.slice(0, 9)) {
    const label = `${match.map} · ${match.agent} · ${match.kills}/${match.deaths}/${match.assists} · ${resultLabel(match)}`;
    parts.push(
      `<text x="${SIDEBAR_X}" y="${my}" font-family="sans-serif" font-size="11" fill="${INK}">${escapeXml(
        normalizeText(label, 47)
      )}</text>`
    );
    my += 18;
  }
  parts.push(
    footer(
      `${mapName} · ${deaths.length} deaths across ${withDetail.length} detailed matches${
        points.length !== visible.length ? ` · ${points.length - visible.length} outside map bounds` : ''
      }`
    )
  );

  return composite(
    mapName,
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`
  );
}

/** Backwards-compatible alias for older call sites. */
export const renderMapHeatmap = renderMatchHeatmap;

/** Exposed for tests: verify the projected plot points stay inside the map box. */
export function projectDeathsForTest(
  meta: MapMeta,
  deaths: DeathDetail[]
): { x: number; y: number; u: number; v: number; outOfBounds: boolean }[] {
  return plotDeaths(meta, deaths);
}

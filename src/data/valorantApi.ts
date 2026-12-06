import { MapCallout, MapMeta } from './mapTypes';

export type { MapCallout, MapMeta } from './mapTypes';

const MAPS_URL = 'https://valorant-api.com/v1/maps';
const WEAPONS_URL = 'https://valorant-api.com/v1/weapons';
const AGENTS_URL = 'https://valorant-api.com/v1/agents?isPlayableCharacter=true';
const RANKS_URL = 'https://valorant-api.com/v1/competitivetiers';
const CACHE_MS = 24 * 60 * 60 * 1000;

interface TimedCache<T> {
  value: T;
  fetchedAt: number;
  failedAt?: number;
}

let mapsCache: TimedCache<Map<string, MapMeta>> | null = null;
let weaponsCache: TimedCache<Map<string, { name: string; icon: string }>> | null = null;
let agentsCache: TimedCache<Map<string, string>> | null = null;
let rolesCache: TimedCache<Map<string, string>> | null = null;
let tiersCache: TimedCache<Map<number, string>> | null = null;
const imageCache = new Map<string, { buf: Buffer; fetchedAt: number }>();

function fetchWithTimeout(url: string, timeoutMs = 15000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal }).finally(() =>
    clearTimeout(timer)
  );
}

function normalizeMapName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function toNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

async function fetchMaps(): Promise<Map<string, MapMeta>> {
  if (mapsCache && Date.now() - mapsCache.fetchedAt < CACHE_MS) return mapsCache.value;
  if (mapsCache?.failedAt && Date.now() - mapsCache.failedAt < 60_000) return mapsCache.value;
  try {
    const res = await fetchWithTimeout(MAPS_URL);
    if (!res.ok) throw new Error(`valorant-api maps HTTP ${res.status}`);
    const json: any = await res.json();
    const byName = new Map<string, MapMeta>();
    for (const m of json.data ?? []) {
      const name = normalizeMapName(m.displayName);
      if (!name) continue;
      byName.set(name, {
        uuid: String(m.uuid ?? ''),
        displayName: String(m.displayName ?? 'Unknown'),
        splash: String(m.splash ?? ''),
        displayIcon: String(m.displayIcon ?? m.splash ?? ''),
        listViewIcon: String(m.listViewIcon ?? ''),
        xMultiplier: toNumber(m.xMultiplier),
        yMultiplier: toNumber(m.yMultiplier),
        xScalarToAdd: toNumber(m.xScalarToAdd),
        yScalarToAdd: toNumber(m.yScalarToAdd),
        callouts: Array.isArray(m.callouts)
          ? m.callouts
              .filter((c: any) => c?.location && Number.isFinite(Number(c.location.x)) && Number.isFinite(Number(c.location.y)))
              .map((c: any) => ({
                regionName: String(c.regionName ?? ''),
                superRegionName: String(c.superRegionName ?? ''),
                location: { x: Number(c.location.x), y: Number(c.location.y) }
              }))
          : []
      });
    }
    mapsCache = { value: byName, fetchedAt: Date.now() };
    return byName;
  } catch (err) {
    mapsCache = {
      value: mapsCache?.value ?? new Map<string, MapMeta>(),
      fetchedAt: mapsCache?.fetchedAt ?? 0,
      failedAt: Date.now()
    };
    throw err;
  }
}

export async function getMapMeta(mapName: string): Promise<MapMeta | null> {
  try {
    const byName = await fetchMaps();
    return byName.get(normalizeMapName(mapName)) ?? null;
  } catch {
    return mapsCache?.value.get(normalizeMapName(mapName)) ?? null;
  }
}

export async function getAllMapMetas(): Promise<MapMeta[]> {
  try {
    return [...(await fetchMaps()).values()];
  } catch {
    return [...(mapsCache?.value.values() ?? [])];
  }
}

/**
 * Convert a Riot world-space point to normalized minimap coordinates.
 *
 * Verified against every callout on every playable map in valorant-api.com:
 * the axes are intentionally swapped (x uses world Y, y uses world X), which is
 * how the official minimap assets are projected. This is the same transform the
 * community uses for Statics / tracker overlays.
 *
 * u and v are in [0, 1] for points on the map.
 */
export function mapPointToNormalized(
  map: Pick<MapMeta, 'xMultiplier' | 'yMultiplier' | 'xScalarToAdd' | 'yScalarToAdd'>,
  worldX: number,
  worldY: number
): { u: number; v: number } {
  const u = worldY * map.xMultiplier + map.xScalarToAdd;
  const v = worldX * map.yMultiplier + map.yScalarToAdd;
  return { u, v };
}

export function mapPointToPixels(
  map: Pick<MapMeta, 'xMultiplier' | 'yMultiplier' | 'xScalarToAdd' | 'yScalarToAdd'>,
  worldX: number,
  worldY: number,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0
): { x: number; y: number; u: number; v: number } {
  const { u, v } = mapPointToNormalized(map, worldX, worldY);
  return { x: offsetX + u * width, y: offsetY + v * height, u, v };
}

/**
 * Human-readable callout name.
 *
 * valorant-api callouts split a location into a generic region ("Site", "Main",
 * "Link", "Window") and a super-region ("A", "B", "C", "Mid"). Using regionName
 * alone collapses every site into "Site" and every lane into "Main". The map's
 * own labels combine both, so Coach Pool does too.
 */
export function calloutLabel(callout: Pick<MapCallout, 'regionName' | 'superRegionName'> | null | undefined): string {
  const superName = String(callout?.superRegionName ?? '').trim();
  const region = String(callout?.regionName ?? '').trim();
  if (!superName) return region;
  if (!region) return superName;
  const superKey = superName.toLowerCase();
  const regionKey = region.toLowerCase();
  if (regionKey === superKey || regionKey.startsWith(`${superKey} `)) return region;
  return `${superName} ${region}`;
}

/** Maximum world-unit distance for a death to inherit a nearest-callout label. */
export const MAX_CALLOUT_DISTANCE = 4500;

export interface NearestCallout {
  callout: MapCallout;
  /** Combined super-region + region label, e.g. "A Site" or "Mid Window". */
  label: string;
  distance: number;
}

/** Nearest callout centre in world space. Distances are in Riot world units. */
export function nearestCallout(map: Pick<MapMeta, 'callouts'> | null, x: number, y: number): NearestCallout | null {
  if (!map || !map.callouts.length) return null;
  let best: MapCallout | null = null;
  let bestDist = Infinity;
  for (const c of map.callouts) {
    const dx = c.location.x - x;
    const dy = c.location.y - y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  if (!best) return null;
  return { callout: best, label: calloutLabel(best), distance: bestDist };
}

/** Legacy helper used by the formatter / older callers. */
export function toCallout(mapMeta: MapMeta | null, x: number, y: number): string | null {
  const nearest = nearestCallout(mapMeta, x, y);
  if (!nearest) return null;
  if (nearest.distance > MAX_CALLOUT_DISTANCE) return null;
  return nearest.label || null;
}

async function fetchWeapons(): Promise<Map<string, { name: string; icon: string }>> {
  if (weaponsCache && Date.now() - weaponsCache.fetchedAt < CACHE_MS) return weaponsCache.value;
  try {
    const res = await fetchWithTimeout(WEAPONS_URL);
    if (!res.ok) throw new Error(`valorant-api weapons HTTP ${res.status}`);
    const json: any = await res.json();
    const byId = new Map<string, { name: string; icon: string }>();
    for (const w of json.data ?? []) {
      const entry = { name: String(w.displayName ?? 'Unknown'), icon: String(w.displayIcon ?? '') };
      if (w.uuid) byId.set(String(w.uuid).toLowerCase(), entry);
    }
    weaponsCache = { value: byId, fetchedAt: Date.now() };
    return byId;
  } catch {
    weaponsCache = { value: weaponsCache?.value ?? new Map(), fetchedAt: weaponsCache?.fetchedAt ?? 0 };
    return weaponsCache.value;
  }
}

export async function weaponMetaForId(id: string | null | undefined): Promise<{ name: string; icon: string } | null> {
  if (!id) return null;
  const map = await fetchWeapons();
  return map.get(String(id).toLowerCase()) ?? null;
}

export async function weaponNameForId(id: string): Promise<string | null> {
  return (await weaponMetaForId(id))?.name ?? null;
}

/** Weapon icons are keyed by display name after the first load. */
export async function weaponIconForName(name: string): Promise<string | null> {
  const key = String(name ?? '').trim().toLowerCase();
  if (!key) return null;
  const map = await fetchWeapons();
  for (const entry of map.values()) {
    if (entry.name.toLowerCase() === key && entry.icon) return entry.icon;
  }
  return null;
}

async function fetchAgents(): Promise<Map<string, string>> {
  if (agentsCache && Date.now() - agentsCache.fetchedAt < CACHE_MS) return agentsCache.value;
  try {
    const res = await fetchWithTimeout(AGENTS_URL);
    if (!res.ok) throw new Error(`valorant-api agents HTTP ${res.status}`);
    const json: any = await res.json();
    const byName = new Map<string, string>();
    for (const a of json.data ?? []) {
      if (!a.displayName) continue;
      byName.set(String(a.displayName).toLowerCase(), String(a.displayIcon ?? ''));
    }
    agentsCache = { value: byName, fetchedAt: Date.now() };
    return byName;
  } catch {
    agentsCache = { value: agentsCache?.value ?? new Map(), fetchedAt: agentsCache?.fetchedAt ?? 0 };
    return agentsCache.value;
  }
}

export async function agentIconForName(name: string): Promise<string | null> {
  const map = await fetchAgents();
  return map.get(String(name ?? '').toLowerCase()) ?? null;
}

async function fetchRoles(): Promise<Map<string, string>> {
  if (rolesCache && Date.now() - rolesCache.fetchedAt < CACHE_MS) return rolesCache.value;
  try {
    const res = await fetchWithTimeout(AGENTS_URL);
    if (!res.ok) throw new Error(`valorant-api agents HTTP ${res.status}`);
    const json: any = await res.json();
    const byName = new Map<string, string>();
    for (const a of json.data ?? []) {
      const role = String(a?.role?.displayName ?? '').trim();
      if (!a?.displayName || !role) continue;
      byName.set(String(a.displayName).toLowerCase(), role);
    }
    rolesCache = { value: byName, fetchedAt: Date.now() };
    return byName;
  } catch {
    rolesCache = { value: rolesCache?.value ?? new Map(), fetchedAt: rolesCache?.fetchedAt ?? 0 };
    return rolesCache.value;
  }
}

/** Agent role (Duelist/Initiator/Controller/Sentinel) from valorant-api, never a local table. */
export async function getAgentRole(name: string): Promise<string | null> {
  const key = String(name ?? '').trim().toLowerCase();
  if (!key) return null;
  const map = await fetchRoles();
  return map.get(key) ?? null;
}

/** Fetch and memoize a map image (displayIcon is the top-down minimap). */
export async function getMapImageBuffer(mapName: string, variant: 'icon' | 'splash' = 'icon'): Promise<Buffer | null> {
  const meta = await getMapMeta(mapName);
  if (!meta) return null;
  const url = variant === 'icon' ? meta.displayIcon : meta.splash;
  if (!url) return null;
  const key = `${variant}:${url}`;
  const hit = imageCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_MS) return hit.buf;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`image HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    imageCache.set(key, { buf, fetchedAt: Date.now() });
    if (imageCache.size > 60) {
      const oldest = [...imageCache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)[0];
      if (oldest) imageCache.delete(oldest[0]);
    }
    return buf;
  } catch {
    return null;
  }
}

async function fetchTiers(): Promise<Map<number, string>> {
  if (tiersCache && Date.now() - tiersCache.fetchedAt < CACHE_MS) return tiersCache.value;
  try {
    const res = await fetchWithTimeout(RANKS_URL);
    if (!res.ok) throw new Error(`valorant-api tiers HTTP ${res.status}`);
    const json: any = await res.json();
    const sets: any[] = Array.isArray(json?.data) ? json.data : [];
    // The API returns every episode's tier set. The newest set is the one that
    // matches current ranks, so read it instead of hardcoding rank names.
    const latest = sets[sets.length - 1] ?? null;
    const byTier = new Map<number, string>();
    for (const tier of latest?.tiers ?? []) {
      const number = Number(tier?.tier);
      const name = String(tier?.tierName ?? '').replace(/^Unused\s*/i, '').trim();
      if (Number.isInteger(number) && name && !/^unused$/i.test(name)) byTier.set(number, name);
    }
    tiersCache = { value: byTier, fetchedAt: Date.now() };
    return byTier;
  } catch {
    tiersCache = { value: tiersCache?.value ?? new Map(), fetchedAt: tiersCache?.fetchedAt ?? 0 };
    return tiersCache.value;
  }
}

/** Resolve a numeric competitive tier from valorant-api instead of a local table. */
export async function rankNameForTier(tier: unknown): Promise<string | null> {
  const number = Number(tier);
  if (!Number.isInteger(number) || number < 0) return null;
  const map = await fetchTiers();
  return map.get(number) ?? null;
}

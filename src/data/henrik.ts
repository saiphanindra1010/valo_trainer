import * as fs from 'fs';
import { config } from '../config';
import { detailCacheDir } from '../persist';
import {
  BuyType,
  DeathDetail,
  ExcludedMode,
  FetchResult,
  LiteMatch,
  MatchDetail,
  MatchOutcome,
  RoundDetail,
  Side,
  TeamSupportDetail,
  TeamTradeDetail,
  TeammateContext
} from './types';
import { normalizeMode, queueClass } from './modes';
import { getAgentRole, getMapMeta, nearestCallout, rankNameForTier, MAX_CALLOUT_DISTANCE } from './valorantApi';
import type { MapMeta } from './mapTypes';

const BASE = 'https://api.henrikdev.xyz';
const AFFINITIES = ['ap', 'eu', 'na', 'kr', 'latam', 'br'] as const;
const PAGE_SIZE = 20;
const DETAIL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TRADE_WINDOW_MS = config.tradeWindowMs;
const SUPPORT_RADIUS = config.supportRadius;
const HALF_ROUNDS = 12;
const OVERTIME_START = 24;
/**
 * The provider advertises 30 requests/minute for a key. Stay below the edge so
 * concurrent workers cannot race the limiter into a 429.
 */
const REQUESTS_PER_MINUTE = config.henrikApiKey ? 26 : 24;

export type HenrikErrorCode = 'not_found' | 'rate_limit' | 'provider' | 'timeout' | 'no_standard';

export class HenrikError extends Error {
  constructor(
    public code: HenrikErrorCode,
    message: string,
    public status?: number
  ) {
    super(message);
    this.name = 'HenrikError';
  }
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterMs?: number
  ) {
    super(message);
  }
}

interface Cached<T> {
  value: T;
  fetchedAt: number;
}

const listCache = new Map<string, Cached<FetchResult>>();
const detailCache = new Map<string, Cached<any>>();
const inFlight = new Map<string, Promise<any>>();

/** Token bucket with provider-header awareness and no blind token theft. */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private blockedUntil = 0;
  private active = 0;
  constructor(
    private capacity: number,
    private perMinute: number
  ) {
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }
  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + (elapsed / 60000) * this.perMinute);
    this.lastRefill = now;
  }
  async take(): Promise<void> {
    for (;;) {
      const blockedFor = this.blockedUntil - Date.now();
      if (blockedFor > 0) {
        await sleep(Math.min(blockedFor, 5_000));
        continue;
      }
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        this.active += 1;
        return;
      }
      const waitMs = Math.ceil(((1 - this.tokens) / this.perMinute) * 60000);
      await sleep(Math.max(50, Math.min(5_000, waitMs)));
    }
  }
  /** Call once per successful `take`, after the request finishes. */
  release(): void {
    this.active = Math.max(0, this.active - 1);
  }
  /**
   * Reflect the provider's own accounting instead of guessing. This matters
   * when another process (or a previous pull) already spent part of the current
   * fixed window: the first response may say only a handful of requests remain.
   * Clamp on every observation, and reserve a token for each request that is
   * still in flight so concurrent workers cannot race past the limit.
   */
  observe(remaining: number | null, resetSeconds: number | null): void {
    if (remaining === null || !Number.isFinite(remaining)) return;
    const resetMs = resetSeconds !== null && Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : 0;
    const usable = Math.max(0, remaining - this.active);
    if (remaining <= 0) {
      this.tokens = 0;
      if (resetMs > 0) this.blockedUntil = Math.max(this.blockedUntil, Date.now() + resetMs + 250);
    } else {
      this.tokens = Math.min(this.tokens, usable);
      if (usable === 0 && resetMs > 0) {
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + resetMs + 250);
      }
    }
  }
  penalize(ms: number): void {
    this.tokens = 0;
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + Math.max(ms, 250));
  }
}

const limiter = new TokenBucket(REQUESTS_PER_MINUTE, REQUESTS_PER_MINUTE);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function headers(): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'CoachPool/2.0 (Valorant coach Discord bot)'
  };
  if (config.henrikApiKey) h.Authorization = config.henrikApiKey;
  return h;
}

function retryAfterFromBody(body: any, response: Response): number {
  const header = Number(response.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return header * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;
  const bodyMs = Number(body?.retry_after ?? body?.retryAfter);
  if (Number.isFinite(bodyMs) && bodyMs > 0) return bodyMs > 1000 ? bodyMs : bodyMs * 1000;
  return 5000;
}

function rateHeaders(response: Response): { remaining: number | null; reset: number | null } {
  const remaining = Number(response.headers.get('x-ratelimit-remaining'));
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  return {
    remaining: Number.isFinite(remaining) ? remaining : null,
    reset: Number.isFinite(reset) ? reset : null
  };
}

async function getJson(url: string): Promise<any> {
  const existing = inFlight.get(url);
  if (existing) return existing;
  const promise = (async () => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      await limiter.take();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), config.requestTimeoutMs);
      try {
        const res = await fetch(url, { headers: headers(), signal: ctrl.signal });
        const text = await res.text();
        let body: any = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        const rate = rateHeaders(res);
        limiter.observe(rate.remaining, rate.reset);
        if (res.ok) return body;
        if (res.status === 429) {
          const waitMs = retryAfterFromBody(body, res);
          limiter.penalize(waitMs);
          // A short reset can be retried in-place. A full minute-long reset is
          // surfaced to the caller so a single account pull does not hang.
          if (attempt === 0 && waitMs <= 8_000) {
            await sleep(waitMs);
            continue;
          }
          throw new HttpError(429, 'rate limited', waitMs);
        }
        if ([500, 502, 503, 504].includes(res.status) && attempt === 0) {
          await sleep(700 + Math.floor(Math.random() * 300));
          lastError = new HttpError(res.status, `HTTP ${res.status}`);
          continue;
        }
        throw new HttpError(res.status, `HTTP ${res.status}`);
      } catch (err: any) {
        if (err?.name === 'AbortError') throw new HenrikError('timeout', 'The data provider timed out.');
        if (err instanceof HttpError) throw err;
        lastError = err;
        if (attempt === 0) {
          await sleep(700);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
        limiter.release();
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Data provider request failed.');
  })();
  inFlight.set(url, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(url);
  }
}

function pickMap(meta: any): string {
  const m = meta?.map;
  if (typeof m === 'string') return m;
  return String(m?.name ?? 'Unknown');
}

function pickAgent(stats: any): string {
  const c = stats?.character;
  if (typeof c === 'string') return c;
  return String(c?.name ?? 'Unknown');
}

/**
 * Parse the `teams` object used by /v1/stored-matches.
 * Draws are returned as `won: null`; missing data is never silently counted as
 * a loss (the old code did exactly that).
 */
export function parseOutcome(
  team: unknown,
  teams: any
): { won: boolean | null; rounds?: number; red?: number; blue?: number } {
  const teamKey = String(team ?? '').toLowerCase();
  if (!teams || (teamKey !== 'red' && teamKey !== 'blue')) return { won: null };
  const rawRed = teams.red;
  const rawBlue = teams.blue;
  const red = Number(rawRed);
  const blue = Number(rawBlue);
  if (
    rawRed !== undefined &&
    rawRed !== null &&
    rawBlue !== undefined &&
    rawBlue !== null &&
    Number.isFinite(red) &&
    Number.isFinite(blue) &&
    red >= 0 &&
    blue >= 0
  ) {
    return {
      won: red === blue ? null : teamKey === 'red' ? red > blue : blue > red,
      rounds: red + blue,
      red,
      blue
    };
  }
  const side = teams[teamKey];
  if (side && typeof side === 'object') {
    const rw = Number(side.rounds_won);
    const rl = Number(side.rounds_lost);
    const rounds = Number.isFinite(rw) && Number.isFinite(rl) ? rw + rl : undefined;
    // Check the round score before `has_won`. Some payloads set has_won=false
    // for both sides of a draw, which must never become two losses.
    if (Number.isFinite(rw) && Number.isFinite(rl)) {
      return { won: rw === rl ? null : rw > rl, rounds };
    }
    if (typeof side.has_won === 'boolean') return { won: side.has_won, rounds: undefined };
  }
  return { won: null };
}

export function parseStoredMatch(item: any): LiteMatch | null {
  const meta = item?.meta ?? {};
  const stats = item?.stats ?? {};
  const teams = item?.teams ?? {};
  const team = String(stats.team ?? '').toLowerCase();
  const mode = normalizeMode(meta.mode);
  const outcome = parseOutcome(team, teams);
  const kills = Number(stats.kills ?? 0);
  const deaths = Number(stats.deaths ?? 0);
  const assists = Number(stats.assists ?? 0);
  const id = String(meta.id ?? meta.match_id ?? '');
  if (!id) return null;
  // A stored-match row with no combat stats is a bad/empty row, not a game.
  if (kills + deaths + assists === 0 && !outcome.rounds) return null;
  const rounds = outcome.rounds;
  // A remake can be recorded as 0-0 before any round is played, so include
  // zero here. Counting it would create a phantom game with no rounds.
  const isRemake = queueClass(mode) === 'standard' && rounds !== undefined && rounds <= 4;
  return {
    id,
    map: pickMap(meta),
    agent: pickAgent(stats),
    mode,
    queueClass: queueClass(mode),
    kills,
    deaths,
    assists,
    score: Number(stats.score ?? 0),
    rounds,
    won: outcome.won,
    outcome:
      outcome.won === true
        ? 'win'
        : outcome.won === false
          ? 'loss'
          : outcome.won === null &&
              rounds !== undefined &&
              rounds > 0 &&
              outcome.red === outcome.blue
            ? 'draw'
            : 'unknown',
    startedAt: String(meta.started_at ?? ''),
    puuid: String(stats.puuid ?? ''),
    team: team === 'red' || team === 'blue' ? team : 'unknown',
    roundScores:
      typeof outcome.red === 'number' && typeof outcome.blue === 'number'
        ? { red: outcome.red, blue: outcome.blue }
        : undefined,
    tier: Number.isFinite(Number(stats.tier)) ? Number(stats.tier) : null,
    // Resolved asynchronously from valorant-api after parsing, so a rank name
    // never comes from a hardcoded local table.
    rank: null,
    isRemake,
    detail: null,
    deathsDetail: []
  };
}

function normalizeList(items: any[], excluded: Map<string, ExcludedMode>): LiteMatch[] {
  const out: LiteMatch[] = [];
  for (const item of items) {
    const match = parseStoredMatch(item);
    if (!match) continue;
    if (match.queueClass !== 'standard') {
      const key = match.mode || 'Unknown';
      const prev = excluded.get(key) ?? { mode: key, count: 0, reason: 'non-standard' as const };
      prev.count += 1;
      excluded.set(key, prev);
      continue;
    }
    if (match.isRemake) {
      const prev = excluded.get('Remake') ?? { mode: 'Remake', count: 0, reason: 'remake' as const };
      prev.count += 1;
      excluded.set('Remake', prev);
      continue;
    }
    out.push(match);
  }
  return out;
}

/** Fill rank names from valorant-api's current tier set, never a local table. */
async function resolveRankNames(matches: LiteMatch[]): Promise<void> {
  const tiers = [...new Set(matches.map((m) => m.tier).filter((t): t is number => typeof t === 'number'))];
  if (!tiers.length) return;
  const names = new Map<number, string | null>();
  await Promise.all(
    tiers.map(async (tier) => {
      names.set(tier, await rankNameForTier(tier).catch(() => null));
    })
  );
  for (const match of matches) {
    if (typeof match.tier !== 'number') continue;
    const name = names.get(match.tier);
    if (name) match.rank = name;
  }
}

async function fetchAffinity(
  affinity: string,
  name: string,
  tag: string,
  size: number
): Promise<{ matches: LiteMatch[]; excluded: ExcludedMode[]; total: number }> {
  const excluded = new Map<string, ExcludedMode>();
  const seen = new Set<string>();
  const matches: LiteMatch[] = [];
  let total = 0;
  const maxPages = Math.min(10, Math.ceil(size / PAGE_SIZE) + 3);
  for (let page = 1; page <= maxPages && matches.length < size; page++) {
    const url = `${BASE}/valorant/v1/stored-matches/${encodeURIComponent(affinity)}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}?size=${PAGE_SIZE}&page=${page}`;
    const json = await getJson(url);
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    if (page === 1) total = Number(json?.results?.total ?? items.length);
    if (items.length === 0) break;
    for (const match of normalizeList(items, excluded)) {
      if (seen.has(match.id)) continue;
      seen.add(match.id);
      matches.push(match);
    }
    // A short page does not mean the end: the provider can return fewer rows
    // than PAGE_SIZE (or many filtered non-standard rows), so keep paging
    // until the reported total is covered or the page bound is hit. Stopping
    // early here is how a "20 games" pull once came back as a tiny sample.
    if (total > 0 && page * PAGE_SIZE >= total) break;
  }
  const limited = matches.slice(0, size);
  await resolveRankNames(limited).catch(() => undefined);
  return { matches: limited, excluded: [...excluded.values()], total };
}

function sumAbilityCasts(casts: any): number {
  if (!casts || typeof casts !== 'object') return 0;
  return Object.values(casts).reduce<number>((sum, v) => sum + (Number.isFinite(Number(v)) ? Number(v) : 0), 0);
}

function buyTypeForRound(roundIndex: number, teamLoadout: number | null): BuyType {
  // Round ids in v4 are 0-based, but some payloads start at 1. The ordinal is
  // the stable fact: the first round and the 13th round are pistol rounds.
  if (roundIndex === 0 || roundIndex === HALF_ROUNDS) return 'pistol';
  if (teamLoadout === null) return 'unknown';
  if (teamLoadout < 1500) return 'eco';
  if (teamLoadout < 3000) return 'force';
  return 'full';
}

function oppositeSide(side: Side): Side {
  return side === 'attack' ? 'defense' : side === 'defense' ? 'attack' : 'unknown';
}

function teamOf(value: any): 'red' | 'blue' | 'unknown' {
  const team = String(value ?? '').toLowerCase();
  return team === 'red' || team === 'blue' ? team : 'unknown';
}

/** True for a kill-feed row that represents an enemy kill. */
function isValidKill(kill: any): boolean {
  const killer = String(kill?.killer?.puuid ?? '').trim();
  const victim = String(kill?.victim?.puuid ?? '').trim();
  if (!killer || !victim) return false;
  if (killer === victim) return false; // environmental/self death, not an official PvP kill
  const killerTeam = teamOf(kill?.killer?.team);
  const victimTeam = teamOf(kill?.victim?.team);
  if (killerTeam !== 'unknown' && victimTeam !== 'unknown' && killerTeam === victimTeam) return false;
  return true;
}

function isSurrenderPlaceholder(round: any): boolean {
  return String(round?.result ?? '').trim().toLowerCase() === 'surrendered';
}

function mySideFromRoundEvents(round: any, myTeam: 'red' | 'blue'): Side {
  const plantTeam = teamOf(round?.plant?.player?.team);
  const defuseTeam = teamOf(round?.defuse?.player?.team);
  const fromPlant: Side =
    plantTeam === 'unknown' ? 'unknown' : plantTeam === myTeam ? 'attack' : 'defense';
  const fromDefuse: Side =
    defuseTeam === 'unknown' ? 'unknown' : defuseTeam === myTeam ? 'defense' : 'attack';
  if (fromPlant !== 'unknown' && fromDefuse !== 'unknown') {
    // If both events agree, trust them. If they conflict, the payload is
    // internally inconsistent; leaving the side unknown is safer than guessing.
    return fromPlant === fromDefuse ? fromPlant : 'unknown';
  }
  return fromPlant !== 'unknown' ? fromPlant : fromDefuse;
}

function dominantSide(sides: Side[]): Side {
  let attack = 0;
  let defense = 0;
  for (const side of sides) {
    if (side === 'attack') attack += 1;
    else if (side === 'defense') defense += 1;
  }
  if (attack === defense) return 'unknown';
  return attack > defense ? 'attack' : 'defense';
}

/**
 * Recover the player's side for every played round.
 *
 * v4 currently returns `winning_team_role: null` for most matches. Plant and
 * defuse events still prove which team was attacking. Sides are constant inside
 * each 12-round half and swap at halftime, so one proven event can label a half.
 * Overtime alternates sides every round and is only filled from an explicit OT
 * event; no side is invented when the feed has no evidence.
 */
function recoverSides(rounds: any[], myTeam: 'red' | 'blue'): Side[] {
  const explicit = rounds.map((round) => mySideFromRoundEvents(round, myTeam));
  const firstHalf = dominantSide(explicit.slice(0, HALF_ROUNDS));
  const secondHalf = dominantSide(explicit.slice(HALF_ROUNDS, OVERTIME_START));
  const halvesConflict =
    firstHalf !== 'unknown' &&
    secondHalf !== 'unknown' &&
    firstHalf === secondHalf;
  const inferredFirst =
    firstHalf !== 'unknown' ? firstHalf : secondHalf !== 'unknown' ? oppositeSide(secondHalf) : 'unknown';
  const inferredSecond =
    secondHalf !== 'unknown' ? secondHalf : firstHalf !== 'unknown' ? oppositeSide(firstHalf) : 'unknown';

  const overtimeAnchor = explicit.findIndex((side, index) => index >= OVERTIME_START && side !== 'unknown');

  return rounds.map((_, index) => {
    if (explicit[index] !== 'unknown') return explicit[index];
    if (index < HALF_ROUNDS) return halvesConflict ? 'unknown' : inferredFirst;
    if (index < OVERTIME_START) return halvesConflict ? 'unknown' : inferredSecond;
    if (overtimeAnchor >= 0) {
      const parity = (index - overtimeAnchor) % 2;
      return parity === 0 ? explicit[overtimeAnchor] : oppositeSide(explicit[overtimeAnchor]);
    }
    return 'unknown';
  });
}

interface TradeInfo {
  tradedDeathsByRound: Map<number, boolean>;
  tradeKillsByRound: Map<number, number>;
}

function computeTrades(
  rounds: any[],
  kills: any[],
  myPuuid: string,
  myTeam: string
): {
  trades: TradeInfo;
  tradedDeaths: number;
  untradedDeaths: number;
  tradeKills: number;
  teamTrades: TeamTradeDetail;
} {
  const teammatePuids = new Set<string>();
  const teamPuids = new Set<string>();
  for (const k of kills) {
    for (const p of [k.killer, k.victim, ...(k.assistants ?? [])]) {
      if (p?.puuid && p?.team && String(p.team).toLowerCase() === myTeam) {
        teammatePuids.add(String(p.puuid));
        teamPuids.add(String(p.puuid));
      }
    }
  }
  // The kill feed contains every participant, so the deeper player list is not
  // strictly necessary. Remove ourselves from the teammate set.
  teammatePuids.delete(myPuuid);
  teamPuids.add(myPuuid);
  const tradedDeathsByRound = new Map<number, boolean>();
  const tradeKillsByRound = new Map<number, number>();
  let tradedDeaths = 0;
  let untradedDeaths = 0;
  let tradeKills = 0;
  const teamTrades: TeamTradeDetail = {
    deaths: 0,
    tradedDeaths: 0,
    untradedDeaths: 0,
    tradeKills: 0,
    teammateDeaths: 0,
    teammateTradedDeaths: 0
  };

  for (const r of rounds) {
    const roundId = Number(r.id ?? 0);
    const roundKills = kills
      .filter((k) => Number(k.round) === roundId)
      .sort((a, b) => Number(a.time_in_round_in_ms ?? 0) - Number(b.time_in_round_in_ms ?? 0));
    const myDeaths = roundKills.filter((k) => String(k.victim?.puuid ?? '') === myPuuid);
    const myKills = roundKills.filter((k) => String(k.killer?.puuid ?? '') === myPuuid);
    let anyTraded = false;
    for (const death of myDeaths) {
      const deathTime = Number(death.time_in_round_in_ms ?? 0);
      const killerPuuid = String(death.killer?.puuid ?? '');
      const traded = roundKills.some((k) => {
        const t = Number(k.time_in_round_in_ms ?? 0);
        return (
          t >= deathTime &&
          t - deathTime <= TRADE_WINDOW_MS &&
          String(k.victim?.puuid ?? '') === killerPuuid &&
          teammatePuids.has(String(k.killer?.puuid ?? ''))
        );
      });
      if (traded) {
        tradedDeaths += 1;
        anyTraded = true;
      } else {
        untradedDeaths += 1;
      }
    }
    if (anyTraded) tradedDeathsByRound.set(roundId, true);

    let roundTradeKills = 0;
    for (const kill of myKills) {
      const killTime = Number(kill.time_in_round_in_ms ?? 0);
      const victimPuuid = String(kill.victim?.puuid ?? '');
      const traded = roundKills.some((k) => {
        const t = Number(k.time_in_round_in_ms ?? 0);
        return (
          t <= killTime &&
          killTime - t <= TRADE_WINDOW_MS &&
          String(k.killer?.puuid ?? '') === victimPuuid &&
          teammatePuids.has(String(k.victim?.puuid ?? ''))
        );
      });
      if (traded) roundTradeKills += 1;
    }
    if (roundTradeKills) tradeKillsByRound.set(roundId, roundTradeKills);
    tradeKills += roundTradeKills;

    // Team context. A player death can look "untraded" simply because the team
    // trade is late or nobody is near. Measuring the whole team separately lets
    // the coach distinguish "you are isolated" from "your team is not trading".
    const teamDeaths = roundKills.filter((k) => teamPuids.has(String(k.victim?.puuid ?? '')));
    for (const death of teamDeaths) {
      const deathTime = Number(death.time_in_round_in_ms ?? 0);
      const victimPuuid = String(death.victim?.puuid ?? '');
      const killerPuuid = String(death.killer?.puuid ?? '');
      const traded = roundKills.some((k) => {
        const t = Number(k.time_in_round_in_ms ?? 0);
        return (
          t >= deathTime &&
          t - deathTime <= TRADE_WINDOW_MS &&
          String(k.victim?.puuid ?? '') === killerPuuid &&
          teamPuids.has(String(k.killer?.puuid ?? '')) &&
          String(k.killer?.puuid ?? '') !== victimPuuid
        );
      });
      teamTrades.deaths += 1;
      if (traded) teamTrades.tradedDeaths += 1;
      else teamTrades.untradedDeaths += 1;
      if (victimPuuid !== myPuuid) {
        teamTrades.teammateDeaths += 1;
        if (traded) teamTrades.teammateTradedDeaths += 1;
      }
    }
    const teamKills = roundKills.filter((k) => teamPuids.has(String(k.killer?.puuid ?? '')));
    for (const kill of teamKills) {
      const killTime = Number(kill.time_in_round_in_ms ?? 0);
      const victimPuuid = String(kill.victim?.puuid ?? '');
      const traded = roundKills.some((k) => {
        const t = Number(k.time_in_round_in_ms ?? 0);
        return (
          t <= killTime &&
          killTime - t <= TRADE_WINDOW_MS &&
          String(k.killer?.puuid ?? '') === victimPuuid &&
          teamPuids.has(String(k.victim?.puuid ?? ''))
        );
      });
      if (traded) teamTrades.tradeKills += 1;
    }
  }
  return {
    trades: { tradedDeathsByRound, tradeKillsByRound },
    tradedDeaths,
    untradedDeaths,
    tradeKills,
    teamTrades
  };
}

interface PlayerMeta {
  name: string;
  agent: string;
  team: string;
}

function worldDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y));
}

function deathContextKey(round: number, time: number, killerPuuid: string): string {
  return `${round}:${Math.round(time)}:${killerPuuid}`;
}

interface PlayerDeathContext {
  teammatesAlive: number;
  enemiesAlive: number;
  nearestTeammate: DeathDetail['nearestTeammate'];
  teammatesInSupportRange: number;
  unavengedWithSupport: boolean;
}

/**
 * Build positioning context from the v4 kill-feed snapshots.
 *
 * Riot only gives player locations at kill events, not continuous tracking, so
 * every claim below is tied to a specific death timestamp. "Support" means a
 * living teammate was within `config.supportRadius` world units at that moment;
 * it is a measurable spacing fact, not an accusation of intent.
 */
function buildPositionContext(
  players: any[],
  killsByRound: Map<number, any[]>,
  puuid: string,
  myTeam: string,
  mapMeta: MapMeta | null
): {
  deathContext: Map<string, PlayerDeathContext>;
  teamSupport: TeamSupportDetail;
  teammates: TeammateContext[];
} {
  const meta = new Map<string, PlayerMeta>();
  for (const player of players) {
    const id = String(player?.puuid ?? '');
    if (!id) continue;
    meta.set(id, {
      name: String(player?.name ?? 'Unknown'),
      agent: String(player?.agent?.name ?? 'Unknown'),
      team: String(player?.team_id ?? '').toLowerCase()
    });
  }
  const teamPuids = [...meta.entries()].filter(([, m]) => m.team === myTeam).map(([id]) => id);
  const enemyTeam = myTeam === 'red' ? 'blue' : myTeam === 'blue' ? 'red' : '';
  const deathContext = new Map<string, PlayerDeathContext>();
  const teammates = new Map<string, TeammateContext>();
  for (const player of players) {
    const id = String(player?.puuid ?? '');
    if (!id || id === puuid || meta.get(id)?.team !== myTeam) continue;
    teammates.set(id, {
      puuid: id,
      name: String(player?.name ?? 'Unknown'),
      agent: String(player?.agent?.name ?? 'Unknown'),
      kills: Number(player?.stats?.kills ?? 0),
      deaths: Number(player?.stats?.deaths ?? 0),
      assists: Number(player?.stats?.assists ?? 0),
      deathsWithSupport: 0,
      supportedDeathsTraded: 0,
      deathsNearPlayer: 0,
      playerTrades: 0
    });
  }
  const teamSupport: TeamSupportDetail = {
    deathsWithSupport: 0,
    supportedDeathsTraded: 0,
    supportedDeathsUntraded: 0,
    playerNearbyDeaths: 0,
    playerNearbyTrades: 0,
    isolatedDeaths: 0
  };

  for (const [roundId, roundKills] of killsByRound) {
    const dead = new Set<string>();
    for (const kill of roundKills) {
      const victim = String(kill?.victim?.puuid ?? '');
      const killer = String(kill?.killer?.puuid ?? '');
      if (!victim) continue;
      const killTime = Number(kill?.time_in_round_in_ms ?? 0);
      const positions = new Map<string, { x: number; y: number }>();
      if (Array.isArray(kill?.player_locations)) {
        for (const entry of kill.player_locations) {
          const id = String(entry?.player?.puuid ?? '');
          const loc = entry?.location;
          if (id && loc && Number.isFinite(Number(loc.x)) && Number.isFinite(Number(loc.y))) {
            positions.set(id, { x: Number(loc.x), y: Number(loc.y) });
          }
        }
      }
      const victimLocation = positions.get(victim) ?? {
        x: Number(kill?.location?.x ?? 0),
        y: Number(kill?.location?.y ?? 0)
      };
      const victimMeta = meta.get(victim);
      const aliveBefore = (id: string): boolean => !dead.has(id) && id !== victim;
      const traded = roundKills.some((k) => {
        const t = Number(k?.time_in_round_in_ms ?? 0);
        return (
          t >= killTime &&
          t - killTime <= TRADE_WINDOW_MS &&
          String(k?.victim?.puuid ?? '') === killer &&
          meta.get(String(k?.killer?.puuid ?? ''))?.team === myTeam
        );
      });

      if (victimMeta?.team === myTeam) {
        let nearest: PlayerDeathContext['nearestTeammate'] = null;
        let supportCount = 0;
        for (const mateId of teamPuids) {
          if (!aliveBefore(mateId)) continue;
          const loc = positions.get(mateId);
          if (!loc) continue;
          const distance = worldDistance(loc, victimLocation);
          const mateMeta = meta.get(mateId);
          if (distance <= SUPPORT_RADIUS) supportCount += 1;
          if (!nearest || distance < nearest.distance) {
            const calloutHit = nearestCallout(mapMeta, loc.x, loc.y);
            nearest = {
              name: mateMeta?.name ?? 'Unknown',
              agent: mateMeta?.agent ?? null,
              distance: Math.round(distance),
              callout:
                calloutHit && calloutHit.distance <= MAX_CALLOUT_DISTANCE
                  ? calloutHit.label || null
                  : null
            };
          }
        }
        if (victim === puuid) {
          const enemiesAlive = [...meta.entries()].filter(
            ([id, m]) => m.team === enemyTeam && aliveBefore(id)
          ).length;
          deathContext.set(deathContextKey(roundId, killTime, killer), {
            teammatesAlive: teamPuids.filter((id) => aliveBefore(id)).length,
            enemiesAlive,
            nearestTeammate: nearest,
            teammatesInSupportRange: supportCount,
            unavengedWithSupport: supportCount > 0 && !traded
          });
          if (supportCount === 0) teamSupport.isolatedDeaths += 1;
        }
        if (supportCount > 0) {
          teamSupport.deathsWithSupport += 1;
          if (traded) teamSupport.supportedDeathsTraded += 1;
          else teamSupport.supportedDeathsUntraded += 1;
        }
        const mate = teammates.get(victim);
        if (mate) {
          if (supportCount > 0) mate.deathsWithSupport += 1;
          if (supportCount > 0 && traded) mate.supportedDeathsTraded += 1;
        }
        if (victim !== puuid && !dead.has(puuid)) {
          const playerLocation = positions.get(puuid);
          if (playerLocation && worldDistance(playerLocation, victimLocation) <= SUPPORT_RADIUS) {
            teamSupport.playerNearbyDeaths += 1;
            if (mate) mate.deathsNearPlayer += 1;
            const playerTraded = roundKills.some((k) => {
              const t = Number(k?.time_in_round_in_ms ?? 0);
              return (
                t >= killTime &&
                t - killTime <= TRADE_WINDOW_MS &&
                String(k?.victim?.puuid ?? '') === killer &&
                String(k?.killer?.puuid ?? '') === puuid
              );
            });
            if (playerTraded) {
              teamSupport.playerNearbyTrades += 1;
              if (mate) mate.playerTrades += 1;
            }
          }
        }
      }
      dead.add(victim);
    }
  }
  return { deathContext, teamSupport, teammates: [...teammates.values()] };
}

/**
 * Count 1vX rounds the player actually won.
 *
 * v4 sets `ceremony: "CeremonyClutch"` but leaves `ceremony_player` null, so it
 * cannot attribute the clutch. The kill feed can: the player must become the
 * last living teammate while at least one enemy is alive, survive the round, and
 * their team must win. This is a documented, testable definition, not a guess
 * from the ceremony label.
 */
function computePlayerClutchRounds(
  rounds: any[],
  killsByRound: Map<number, any[]>,
  players: any[],
  puuid: string,
  myTeam: 'red' | 'blue'
): Set<number> {
  const enemyTeam = myTeam === 'red' ? 'blue' : 'red';
  const teamAlive = new Set<string>();
  const enemyAlive = new Set<string>();
  for (const player of players) {
    const id = String(player?.puuid ?? '');
    if (!id) continue;
    const team = teamOf(player?.team_id);
    if (team === myTeam) teamAlive.add(id);
    else if (team === enemyTeam) enemyAlive.add(id);
  }
  teamAlive.add(puuid);
  const clutchRounds = new Set<number>();
  for (const round of rounds) {
    const roundId = Number(round?.id);
    if (!Number.isFinite(roundId)) continue;
    if (teamOf(round?.winning_team) !== myTeam) continue;
    const aliveTeam = new Set(teamAlive);
    const aliveEnemy = new Set(enemyAlive);
    if (!aliveTeam.has(puuid)) continue;
    let lastAlive = aliveTeam.size === 1 && aliveEnemy.size > 0;
    let playerAlive = true;
    for (const kill of killsByRound.get(roundId) ?? []) {
      const victim = String(kill?.victim?.puuid ?? '');
      if (!victim) continue;
      if (victim === puuid) playerAlive = false;
      aliveTeam.delete(victim);
      aliveEnemy.delete(victim);
      if (aliveTeam.size === 1 && aliveTeam.has(puuid) && aliveEnemy.size > 0) lastAlive = true;
    }
    if (lastAlive && playerAlive) clutchRounds.add(roundId);
  }
  return clutchRounds;
}

/**
 * Pure parser for Henrik's v4 match response. Exported so the test suite can
 * verify every field against a real fixture without touching the network.
 */
export function parseV4Match(
  raw: any,
  stored: LiteMatch,
  puuid: string,
  mapMeta: MapMeta | null,
  agentRole: string | null = null
): MatchDetail {
  const data = raw?.data ?? raw ?? {};
  const players: any[] = Array.isArray(data.players) ? data.players : [];
  const rawKills: any[] = Array.isArray(data.kills) ? data.kills : [];
  const rawRounds: any[] = Array.isArray(data.rounds) ? [...data.rounds] : [];
  rawRounds.sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0));
  const me = players.find((p) => String(p.puuid ?? '') === puuid) ?? null;
  const myTeamValue = teamOf(me?.team_id ?? stored.team);
  if (myTeamValue === 'unknown') {
    throw new Error('v4 match is missing the player team; refusing to guess win/loss');
  }
  const myTeam = myTeamValue;
  const stats = me?.stats ?? {};
  const numberOr = (value: unknown, fallback: number): number =>
    Number.isFinite(Number(value)) ? Number(value) : fallback;
  const killsCount = numberOr(stats.kills, stored.kills);
  const deathsCount = numberOr(stats.deaths, stored.deaths);
  const assistsCount = numberOr(stats.assists, stored.assists);

  let teamScore: { red: number; blue: number } | null = null;
  if (Array.isArray(data.teams)) {
    const red = data.teams.find((team: any) => teamOf(team?.team_id) === 'red');
    const blue = data.teams.find((team: any) => teamOf(team?.team_id) === 'blue');
    if (red && blue) {
      const redWon = Number(red.rounds?.won);
      const blueWon = Number(blue.rounds?.won);
      if (Number.isFinite(redWon) && Number.isFinite(blueWon)) teamScore = { red: redWon, blue: blueWon };
    }
  }
  if (!teamScore && stored.roundScores) teamScore = stored.roundScores;
  const expectedRounds = teamScore ? teamScore.red + teamScore.blue : stored.rounds;
  const expectedWins =
    teamScore !== null ? (myTeam === 'red' ? teamScore.red : teamScore.blue) : undefined;

  // Drop unplayed "Surrendered" placeholders. Some v4 payloads repeat a round
  // stats object on those placeholders, so `result`, not `stats`, is the
  // reliable signal.
  let playedRounds = rawRounds.filter((round) => !isSurrenderPlaceholder(round));
  if (expectedRounds !== undefined && playedRounds.length > expectedRounds) {
    const extra = playedRounds.slice(expectedRounds);
    const safeToTrim = extra.every((round) => {
      const id = Number(round?.id);
      const roundKills = rawKills.filter((kill) => Number(kill?.round) === id && isValidKill(kill));
      return roundKills.length === 0 && !round?.plant?.player && !round?.defuse?.player;
    });
    if (safeToTrim) playedRounds = playedRounds.slice(0, expectedRounds);
  }
  if (expectedRounds !== undefined && playedRounds.length !== expectedRounds) {
    throw new Error(
      `v4 round invariant failed: ${playedRounds.length} played rounds, official score says ${expectedRounds}`
    );
  }

  const playedIds = new Set(playedRounds.map((round) => Number(round?.id)));
  const kills = rawKills.filter((kill) => isValidKill(kill) && playedIds.has(Number(kill?.round)));
  const killsByRound = new Map<number, any[]>();
  for (const kill of kills) {
    const round = Number(kill.round ?? 0);
    const arr = killsByRound.get(round) ?? [];
    arr.push(kill);
    killsByRound.set(round, arr);
  }
  for (const arr of killsByRound.values()) {
    arr.sort((a, b) => Number(a.time_in_round_in_ms ?? 0) - Number(b.time_in_round_in_ms ?? 0));
  }

  const positionContext = buildPositionContext(players, killsByRound, puuid, myTeam, mapMeta);

  // Official assists include assists on self/team-kill rows that must never
  // count as kills or deaths. Keep those assist rows for KAST and per-round
  // assists so the derived numbers reconcile with the official total.
  const assistsByRound = new Map<number, number>();
  for (const kill of rawKills) {
    const round = Number(kill?.round ?? 0);
    if (!playedIds.has(round)) continue;
    if (!Array.isArray(kill?.assistants)) continue;
    if (!kill.assistants.some((assistant: any) => String(assistant?.puuid ?? '') === puuid)) continue;
    assistsByRound.set(round, (assistsByRound.get(round) ?? 0) + 1);
  }

  // Official deaths can include self/environment deaths that are not enemy
  // kills. They still count for survival, KAST and the trade denominator, but
  // they must never become a "killed by enemy" map marker. Reconcile them to
  // Riot's total instead of dropping them (which overstated survival).
  const enemyDeaths = kills.filter((kill) => String(kill?.victim?.puuid ?? '') === puuid);
  const selfCandidates = rawKills.filter((kill) => {
    const round = Number(kill?.round ?? 0);
    return (
      playedIds.has(round) &&
      String(kill?.killer?.puuid ?? '') === puuid &&
      String(kill?.victim?.puuid ?? '') === puuid
    );
  });
  const lastValidKillByRound = new Map<number, number>();
  for (const [round, roundKills] of killsByRound) {
    lastValidKillByRound.set(
      round,
      roundKills.reduce((last, kill) => Math.max(last, Number(kill?.time_in_round_in_ms ?? 0)), 0)
    );
  }
  const selfSurplus = deathsCount - enemyDeaths.length;
  if (selfSurplus < 0) {
    throw new Error(
      `v4 death invariant failed: kill feed has ${enemyDeaths.length} enemy deaths, official stats say ${deathsCount}`
    );
  }
  if (selfSurplus > selfCandidates.length) {
    throw new Error(
      `v4 death invariant failed: ${selfSurplus} non-enemy deaths missing, only ${selfCandidates.length} self rows in the feed`
    );
  }
  let countedSelfRows: any[] = [];
  if (selfSurplus === selfCandidates.length) {
    countedSelfRows = selfCandidates;
  } else if (selfSurplus > 0) {
    // Fall deaths after the round has already been decided are not counted by
    // Riot. Ability self-kills are counted; a null-weapon self row is only
    // counted when it happened before the round's last valid kill.
    countedSelfRows = selfCandidates.filter((kill) => {
      const round = Number(kill?.round ?? 0);
      const time = Number(kill?.time_in_round_in_ms ?? 0);
      const hasWeapon = Boolean(kill?.weapon?.name);
      return hasWeapon || time <= (lastValidKillByRound.get(round) ?? 0);
    });
    if (countedSelfRows.length !== selfSurplus) {
      throw new Error(
        `v4 death invariant failed: could not place ${selfSurplus} official non-enemy deaths among ${selfCandidates.length} self rows`
      );
    }
  }
  const selfDeathsByRound = new Map<number, number>();
  const selfDeaths: DeathDetail[] = countedSelfRows.map((kill) => {
    const round = Number(kill?.round ?? 0);
    selfDeathsByRound.set(round, (selfDeathsByRound.get(round) ?? 0) + 1);
    const loc = kill.location ?? {};
    const x = Number(loc.x ?? 0);
    const y = Number(loc.y ?? 0);
    const nearest = nearestCallout(mapMeta, x, y);
    const location = Array.isArray(kill.player_locations)
      ? kill.player_locations.find((p: any) => String(p?.player?.puuid ?? '') === puuid)
      : null;
    return {
      x,
      y,
      timeInRoundMs: Number(kill?.time_in_round_in_ms ?? 0),
      round,
      callout: nearest && nearest.distance <= MAX_CALLOUT_DISTANCE ? nearest.label || null : null,
      calloutDistance: nearest?.distance,
      viewRadians: location ? Number(location.view_radians ?? 0) : undefined,
      weapon: kill?.weapon?.name ? String(kill.weapon.name) : 'Self / environmental',
      weaponId: kill?.weapon?.id ? String(kill.weapon.id) : null,
      reason: 'Self / environmental death counted by Riot',
      killerName: me?.name ? `${me.name}${me.tag ? `#${me.tag}` : ''}` : undefined,
      killerPuuid: puuid,
      killerAgent: me?.agent?.name ? String(me.agent.name) : null,
      killerTeam: myTeam,
      assistants: Array.isArray(kill.assistants) ? kill.assistants.length : 0
    };
  });

  const sides = recoverSides(playedRounds, myTeam);
  const tradeInfo = computeTrades(playedRounds, kills, puuid, myTeam);
  const { trades, tradedDeaths, tradeKills, teamTrades } = tradeInfo;
  // A self death cannot be traded. Count it as an untraded death so the trade
  // denominator matches the official death total.
  const untradedDeaths = tradeInfo.untradedDeaths + selfDeaths.length;
  const clutchRounds = computePlayerClutchRounds(playedRounds, killsByRound, players, puuid, myTeam);

  const rounds: RoundDetail[] = [];
  const sideSplit = {
    attack: { wins: 0, losses: 0 },
    defense: { wins: 0, losses: 0 }
  };
  const buyStats: MatchDetail['buyStats'] = {
    pistol: { rounds: 0, wins: 0 },
    eco: { rounds: 0, wins: 0 },
    force: { rounds: 0, wins: 0 },
    full: { rounds: 0, wins: 0 }
  };
  let firstBloods = 0;
  let firstDeaths = 0;
  let teamFirstBloods = 0;
  let teamFirstDeaths = 0;
  let plants = 0;
  let defuses = 0;
  let clutches = 0;
  let aces = 0;
  const multikills = { double: 0, triple: 0, quad: 0, ace: 0 };

  for (let index = 0; index < playedRounds.length; index++) {
    const r = playedRounds[index];
    const rawRoundId = Number(r.id);
    const roundId = Number.isFinite(rawRoundId) ? rawRoundId : index;
    const roundKills = killsByRound.get(roundId) ?? [];
    const winningTeam = teamOf(r.winning_team);
    if (winningTeam === 'unknown') {
      throw new Error(`v4 round ${roundId} has no winning team; refusing to guess round result`);
    }
    const won = winningTeam === myTeam;
    const side = sides[index];

    const myKills = roundKills.filter((kill) => String(kill.killer?.puuid ?? '') === puuid);
    const myDeaths = roundKills.filter((kill) => String(kill.victim?.puuid ?? '') === puuid);
    const mySelfDeaths = selfDeathsByRound.get(roundId) ?? 0;
    const myDeathsCount = myDeaths.length + mySelfDeaths;
    const myAssistCount = assistsByRound.get(roundId) ?? 0;
    const firstKill = roundKills[0];
    const firstBlood = String(r.first_blood?.puuid ?? firstKill?.killer?.puuid ?? '') === puuid;
    const firstDeath = String(firstKill?.victim?.puuid ?? '') === puuid && !firstBlood;
    if (firstBlood) firstBloods += 1;
    if (firstDeath) firstDeaths += 1;
    const openingKillerTeam = String(firstKill?.killer?.team ?? r.first_blood?.team ?? '').toLowerCase();
    const openingVictimTeam = String(firstKill?.victim?.team ?? '').toLowerCase();
    const teamFirstBlood = openingKillerTeam === myTeam;
    const teamFirstDeath = openingVictimTeam === myTeam;
    if (teamFirstBlood) teamFirstBloods += 1;
    if (teamFirstDeath) teamFirstDeaths += 1;

    const teamStats = Array.isArray(r.stats)
      ? r.stats.filter((s: any) => teamOf(s?.player?.team) === myTeam)
      : [];
    const enemyStats = Array.isArray(r.stats)
      ? r.stats.filter((s: any) => teamOf(s?.player?.team) !== myTeam && teamOf(s?.player?.team) !== 'unknown')
      : [];
    const myRoundStats = Array.isArray(r.stats)
      ? r.stats.find((s: any) => String(s?.player?.puuid ?? '') === puuid)
      : null;
    const loadouts = teamStats
      .map((s: any) => Number(s?.economy?.loadout_value))
      .filter((n: number) => Number.isFinite(n) && n >= 0) as number[];
    const teamLoadout = loadouts.length
      ? Math.round(loadouts.reduce((a: number, b: number) => a + b, 0) / loadouts.length)
      : null;
    const enemyLoadouts = enemyStats
      .map((s: any) => Number(s?.economy?.loadout_value))
      .filter((n: number) => Number.isFinite(n) && n >= 0) as number[];
    const enemyLoadout = enemyLoadouts.length
      ? Math.round(enemyLoadouts.reduce((a: number, b: number) => a + b, 0) / enemyLoadouts.length)
      : null;
    const myLoadoutRaw = Number(myRoundStats?.economy?.loadout_value);
    const myLoadout = Number.isFinite(myLoadoutRaw) && myLoadoutRaw >= 0 ? myLoadoutRaw : null;
    const buyType = buyTypeForRound(index, teamLoadout);
    if (buyType !== 'unknown') {
      buyStats[buyType].rounds += 1;
      if (won) buyStats[buyType].wins += 1;
    }

    const plant = String(r.plant?.player?.puuid ?? '') === puuid;
    const planted = Boolean(r.plant);
    const plantTimeRaw = Number(r.plant?.round_time_in_ms);
    const plantTimeMs = planted && Number.isFinite(plantTimeRaw) && plantTimeRaw >= 0 ? plantTimeRaw : null;
    const roundPlantSite = r.plant?.site ? String(r.plant.site) : null;
    const defuse = String(r.defuse?.player?.puuid ?? '') === puuid;
    if (plant) plants += 1;
    if (defuse) defuses += 1;
    const ceremony = String(r.ceremony ?? '');
    // v4 usually leaves ceremony_player null. Use the kill feed for attribution
    // and keep the ceremony label as context only.
    const clutch = clutchRounds.has(roundId);
    if (clutch) clutches += 1;
    if (side === 'attack') {
      if (won) sideSplit.attack.wins += 1;
      else sideSplit.attack.losses += 1;
    } else if (side === 'defense') {
      if (won) sideSplit.defense.wins += 1;
      else sideSplit.defense.losses += 1;
    }

    const myKillsCount = myKills.length;
    const ace = myKillsCount >= 5;
    if (ace) aces += 1;
    if (myKillsCount >= 2) {
      if (myKillsCount === 2) multikills.double += 1;
      else if (myKillsCount === 3) multikills.triple += 1;
      else if (myKillsCount === 4) multikills.quad += 1;
      else if (myKillsCount >= 5) multikills.ace += 1;
    }
    const deathTraded = trades.tradedDeathsByRound.get(roundId) ?? false;
    rounds.push({
      round: roundId,
      won,
      side,
      buyType,
      teamLoadout,
      enemyLoadout,
      myLoadout,
      myKills: myKillsCount,
      myDeaths: myDeathsCount,
      myAssists: myAssistCount,
      myDamageToPlayers: null,
      firstBlood,
      firstDeath,
      teamFirstBlood,
      teamFirstDeath,
      deathTraded,
      kast: myKillsCount > 0 || myAssistCount > 0 || myDeathsCount === 0 || deathTraded,
      plant,
      plantSite: r.plant?.site ? String(r.plant.site) : null,
      planted,
      roundPlantSite,
      plantTimeMs,
      defuse,
      clutch,
      ace,
      result: r.result ? String(r.result) : null,
      ceremony: ceremony || null
    });
  }

  const agentPlayers = new Map<string, string>();
  for (const player of players) agentPlayers.set(String(player.puuid ?? ''), String(player.agent?.name ?? 'Unknown'));
  const killWeaponCounts = new Map<string, number>();
  const deaths: DeathDetail[] = [];
  for (const kill of kills) {
    if (String(kill.killer?.puuid ?? '') === puuid) {
      const name = kill.weapon?.name ? String(kill.weapon.name) : 'Unknown';
      killWeaponCounts.set(name, (killWeaponCounts.get(name) ?? 0) + 1);
    }
    if (String(kill.victim?.puuid ?? '') !== puuid) continue;
    const loc = kill.location ?? {};
    const x = Number(loc.x ?? 0);
    const y = Number(loc.y ?? 0);
    const weapon = kill.weapon ?? {};
    const weaponName = weapon?.name ? String(weapon.name) : null;
    const weaponId = weapon?.id ? String(weapon.id) : null;
    const nearest = nearestCallout(mapMeta, x, y);
    const location = Array.isArray(kill.player_locations)
      ? kill.player_locations.find((p: any) => String(p?.player?.puuid ?? '') === puuid)
      : null;
    const assistants = Array.isArray(kill.assistants) ? kill.assistants.length : 0;
    const context = positionContext.deathContext.get(
      deathContextKey(Number(kill.round ?? 0), Number(kill.time_in_round_in_ms ?? 0), String(kill.killer?.puuid ?? ''))
    );
    const roundDetail = rounds.find((r) => r.round === Number(kill.round ?? 0));
    const afterPlant =
      roundDetail?.plantTimeMs !== null &&
      roundDetail?.plantTimeMs !== undefined &&
      Number(kill.time_in_round_in_ms ?? 0) > roundDetail.plantTimeMs;
    deaths.push({
      x,
      y,
      timeInRoundMs: Number(kill.time_in_round_in_ms ?? 0),
      round: Number(kill.round ?? 0),
      callout: nearest && nearest.distance <= MAX_CALLOUT_DISTANCE ? nearest.label || null : null,
      calloutDistance: nearest?.distance,
      viewRadians: location ? Number(location.view_radians ?? 0) : undefined,
      weapon: weaponName,
      weaponId,
      reason: weaponName
        ? `${weaponName}${kill.secondary_fire_mode ? ' (alt)' : ''}${assistants ? ` + ${assistants} assist${assistants > 1 ? 's' : ''}` : ''}`
        : 'Unknown',
      killerName: kill.killer?.name ? `${kill.killer.name}${kill.killer.tag ? `#${kill.killer.tag}` : ''}` : undefined,
      killerPuuid: kill.killer?.puuid ? String(kill.killer.puuid) : undefined,
      killerAgent: kill.killer?.puuid ? agentPlayers.get(String(kill.killer.puuid)) ?? null : null,
      killerTeam: kill.killer?.team ? String(kill.killer.team).toLowerCase() : null,
      assistants,
      teammatesAlive: context?.teammatesAlive,
      enemiesAlive: context?.enemiesAlive,
      nearestTeammate: context?.nearestTeammate ?? null,
      teammatesInSupportRange: context?.teammatesInSupportRange,
      unavengedWithSupport: context?.unavengedWithSupport,
      afterPlant
    });
  }
  deaths.sort((a, b) => a.round - b.round || a.timeInRoundMs - b.timeInRoundMs);

  const damage = stats.damage ?? {};
  const economy = me?.economy ?? {};
  const spent = economy.spent ?? {};
  const loadout = economy.loadout_value ?? {};
  const headshotHits = Number(stats.headshots ?? 0);
  const bodyshotHits = Number(stats.bodyshots ?? 0);
  const legshotHits = Number(stats.legshots ?? 0);

  // Enemy deaths become map markers; self/environment deaths are kept separate
  // but still belong in the official survival total.
  if (deaths.length + selfDeaths.length !== deathsCount) {
    throw new Error(
      `v4 death invariant failed: ${deaths.length} enemy + ${selfDeaths.length} self deaths, official stats say ${deathsCount}`
    );
  }
  const roundsWon = rounds.filter((round) => round.won).length;
  if (expectedWins !== undefined && roundsWon !== expectedWins) {
    throw new Error(
      `v4 win invariant failed: parsed ${roundsWon} round wins, official score says ${expectedWins}`
    );
  }

  // The per-round feed is what powers KAST, trades and round notes. If its
  // K/D/A does not reconcile with the official aggregate, the detail is not
  // trustworthy enough to publish, so keep the summary and drop the detail.
  if (Number.isFinite(Number(stats.kills))) {
    const roundKills = rounds.reduce((sum, round) => sum + round.myKills, 0);
    if (roundKills !== killsCount) {
      throw new Error(
        `v4 kill invariant failed: round feed has ${roundKills} kills, official stats say ${killsCount}`
      );
    }
  }
  if (Number.isFinite(Number(stats.assists))) {
    const roundAssists = rounds.reduce((sum, round) => sum + round.myAssists, 0);
    if (roundAssists !== assistsCount) {
      throw new Error(
        `v4 assist invariant failed: round feed has ${roundAssists} assists, official stats say ${assistsCount}`
      );
    }
  }

  // Lobby-relative percentiles: where the analysed player sits vs the other
  // nine players in this exact match. Uses only this match's official stats.
  const lobbyValue = (pick: (p: any) => number): number | null => {
    const mine = pick(me);
    const others = players.filter((p) => String(p?.puuid ?? '') !== puuid).map(pick).filter(Number.isFinite);
    if (!Number.isFinite(mine) || others.length === 0) return null;
    const below = others.filter((v) => v < mine).length + others.filter((v) => v === mine).length * 0.5;
    return Math.round((below / others.length) * 100);
  };
  const lobby = {
    kdPercentile: lobbyValue((p) => {
      const st = p?.stats ?? {};
      const d = Number(st.deaths ?? 0);
      return d > 0 ? Number(st.kills ?? 0) / d : Number(st.kills ?? 0);
    }),
    acsPercentile: lobbyValue((p) => {
      const st = p?.stats ?? {};
      const r = rounds.length;
      return r > 0 ? Number(st.score ?? 0) / r : Number(st.score ?? 0);
    })
  };
  const myPartyId = me?.party_id ? String(me.party_id) : '';
  const partySize = myPartyId
    ? players.filter((p) => String(p?.party_id ?? '') === myPartyId).length || 1
    : 1;

  return {
    matchId: String(data.metadata?.match_id ?? stored.id),
    puuid,
    team: myTeam,
    agent: String(me?.agent?.name ?? stored.agent),
    agentRole,
    rank: me?.tier?.name ? String(me.tier.name) : null,
    rounds,
    sideSplit,
    firstBloods,
    firstDeaths,
    teamFirstBloods,
    teamFirstDeaths,
    teamTrades,
    teamSupport: positionContext.teamSupport,
    teammates: positionContext.teammates,
    tradeKills,
    tradedDeaths,
    untradedDeaths,
    multikills,
    plants,
    defuses,
    clutches,
    aces,
    deaths,
    selfDeaths,
    killWeapons: [...killWeaponCounts.entries()]
      .map(([weapon, kills]) => ({ weapon, kills }))
      .sort((a, b) => b.kills - a.kills || a.weapon.localeCompare(b.weapon)),
    myStats: {
      kills: killsCount,
      deaths: deathsCount,
      assists: assistsCount,
      combatScore: numberOr(stats.score, stored.score),
      damageDealt: Number(damage.dealt ?? 0),
      damageReceived: Number(damage.received ?? 0),
      headshotHits,
      bodyshotHits,
      legshotHits,
      abilityCasts: sumAbilityCasts(me?.ability_casts)
    },
    economy: {
      spent: Number.isFinite(Number(spent.overall)) ? Number(spent.overall) : null,
      loadoutAvg: Number.isFinite(Number(loadout.average)) ? Number(loadout.average) : null
    },
    buyStats,
    teamScore,
    lobby,
    partySize
  };
}
async function fetchMatchDetail(matchId: string, affinity: string): Promise<any> {
  const key = matchId.toLowerCase();
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < DETAIL_TTL_MS) return hit.value;
  // Opt-in disk cache (DATA_FILE): survives restarts so a redeploy does not
  // re-burn the provider rate budget refetching the same 20 matches.
  const dir = detailCacheDir();
  const file = dir ? `${dir}/${key}.json` : null;
  if (file) {
    try {
      const stat = await fs.promises.stat(file);
      if (Date.now() - stat.mtimeMs < DETAIL_TTL_MS) {
        const value = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        detailCache.set(key, { value, fetchedAt: stat.mtimeMs });
        return value;
      }
    } catch {
      // cache miss is fine
    }
  }
  const json = await getJson(`${BASE}/valorant/v4/match/${encodeURIComponent(affinity)}/${encodeURIComponent(matchId)}`);
  detailCache.set(key, { value: json, fetchedAt: Date.now() });
  if (detailCache.size > 600) {
    const oldest = [...detailCache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)[0];
    if (oldest) detailCache.delete(oldest[0]);
  }
  if (file) {
    fs.promises
      .mkdir(dir!, { recursive: true })
      .then(() => fs.promises.writeFile(file, JSON.stringify(json)))
      .catch(() => undefined);
  }
  return json;
}

interface EnrichOutcome {
  enriched: number;
  /** Details the provider permanently does not have (old matches). */
  unavailable: number;
  /** Details fetched but rejected by an accuracy invariant. */
  rejected: number;
  /** A rate limit or transient provider failure means a retry could succeed. */
  retryable: boolean;
  rateLimited: boolean;
}

async function enrichMatches(matches: LiteMatch[], affinity: string, limit: number): Promise<EnrichOutcome> {
  const outcome: EnrichOutcome = {
    enriched: 0,
    unavailable: 0,
    rejected: 0,
    retryable: false,
    rateLimited: false
  };
  const puuid = matches.find((m) => !!m.puuid)?.puuid;
  if (!puuid) return outcome;
  const targets = matches.slice(0, Math.min(limit, matches.length));
  let cursor = 0;
  let stop = false;
  // Three in-flight detail calls stays under the provider's 30 requests/minute
  // ceiling even when list paging is happening at the same time.
  const workers = Math.min(3, targets.length);
  const run = async (): Promise<void> => {
    while (!stop && cursor < targets.length) {
      const index = cursor++;
      const match = targets[index];
      try {
        const raw = await fetchMatchDetail(match.id, affinity);
        const mapMeta = await getMapMeta(match.map).catch(() => null);
        const agentRole = await getAgentRole(match.agent).catch(() => null);
        const detail = parseV4Match(raw, match, puuid, mapMeta, agentRole);
        const storedDeaths = match.deaths;
        match.detail = detail;
        match.deathsDetail = detail.deaths;
        // v4 aggregate player stats are canonical. Promote them so every later
        // total (K/D, ACS, record) uses the same source as the round detail.
        match.kills = detail.myStats.kills;
        match.deaths = detail.myStats.deaths;
        match.assists = detail.myStats.assists;
        match.score = detail.myStats.combatScore;
        match.rounds = detail.rounds.length;
        match.team = detail.team;
        if (detail.teamScore) {
          const { red, blue } = detail.teamScore;
          const myRounds = detail.team === 'red' ? red : blue;
          const theirRounds = detail.team === 'red' ? blue : red;
          const reconciled = red === blue ? null : myRounds > theirRounds;
          if (match.won !== reconciled) {
            console.warn(
              `[data] outcome reconciled for ${match.id}: stored=${match.outcome} v4=${red}-${blue}`
            );
          }
          match.won = reconciled;
          match.outcome = reconciled === null ? 'draw' : reconciled ? 'win' : 'loss';
          match.roundScores = detail.teamScore;
        }
        if (detail.agent && detail.agent !== 'Unknown') match.agent = detail.agent;
        if (detail.rank) match.rank = detail.rank;
        if (detail.myStats.deaths !== storedDeaths) {
          console.warn(
            `[data] death count mismatch ${match.id}: stored=${storedDeaths} v4=${detail.myStats.deaths}`
          );
        }
        outcome.enriched += 1;
      } catch (err: any) {
        if (err instanceof HttpError && err.status === 404) {
          // Older matches are not always in v4. Keep the summary, skip detail.
          outcome.unavailable += 1;
        } else if (
          (err instanceof HttpError && err.status === 429) ||
          (err instanceof HenrikError && err.code === 'rate_limit')
        ) {
          console.warn('[data] rate limited while enriching; keeping the summary only');
          outcome.retryable = true;
          outcome.rateLimited = true;
          stop = true;
        } else if (err instanceof HenrikError && err.code === 'timeout') {
          outcome.retryable = true;
          console.warn(`[data] v4 detail timed out for ${match.id}`);
        } else {
          // A parse/invariant failure is a data problem, not a network problem.
          // Drop the cached payload so a later pull can re-check it instead of
          // serving the same unusable response for a week.
          detailCache.delete(match.id.toLowerCase());
          outcome.rejected += 1;
          console.warn(`[data] v4 detail failed for ${match.id}: ${String(err?.message ?? err).slice(0, 160)}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, run));
  return outcome;
}

export interface FetchOptions {
  detailLimit?: number;
}

export async function fetchRecentMatches(
  name: string,
  tag: string,
  size = 20,
  options: FetchOptions = {}
): Promise<FetchResult> {
  const cleanName = name.trim();
  const cleanTag = tag.trim();
  if (!cleanName || !cleanTag) throw new HenrikError('not_found', 'Riot ID is missing a name or tag.');
  const count = Math.max(1, Math.min(config.maxMatches, Math.floor(size) || 20));
  const detailLimit = Math.max(0, Math.min(config.detailMatches, options.detailLimit ?? config.detailMatches));
  const cacheKey = `${cleanName}#${cleanTag}:${count}:${detailLimit}`.toLowerCase();
  const hit = listCache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < config.listCacheTtlMs) return hit.value;

  let sawProviderError = false;
  let rawTotal = 0;
  let excluded: ExcludedMode[] = [];
  for (const affinity of AFFINITIES) {
    try {
      const page = await fetchAffinity(affinity, cleanName, cleanTag, count);
      if (page.total > rawTotal) {
        rawTotal = page.total;
        excluded = page.excluded;
      }
      if (page.matches.length === 0) continue;
      const detailOutcome =
        detailLimit > 0
          ? await enrichMatches(page.matches, affinity, detailLimit)
          : { enriched: 0, unavailable: 0, rejected: 0, retryable: false, rateLimited: false };
      const result: FetchResult = {
        riotId: `${cleanName}#${cleanTag}`,
        affinity,
        matches: page.matches,
        isDemo: false,
        requested: count,
        fetchedAt: new Date().toISOString(),
        excluded: page.excluded,
        detailMatches: detailOutcome.enriched,
        detailRequested: Math.min(detailLimit, page.matches.length)
      };
      if (result.detailMatches < result.detailRequested) {
        const missing = result.detailRequested - result.detailMatches;
        if (detailOutcome.rateLimited) {
          result.note = `Deep stats paused after ${result.detailMatches}/${result.detailRequested} matches because the data provider rate-limited this pull. Retry in about a minute; the summary below is still complete.`;
        } else if (detailOutcome.retryable) {
          result.note = `Deep stats available for ${result.detailMatches}/${result.detailRequested} matches; ${missing} could not be fetched right now. Retry shortly.`;
        } else {
          result.note = `Deep stats available for ${result.detailMatches}/${result.detailRequested} recent matches (older matches are not in the v4 endpoint).`;
        }
      }
      // Never cache a partial pull caused by a rate limit or timeout. A later
      // request must be able to fill in the missing detail instead of serving a
      // short result for the whole list TTL.
      if (!detailOutcome.retryable) {
        listCache.set(cacheKey, { value: result, fetchedAt: Date.now() });
        if (listCache.size > 100) {
          const oldest = [...listCache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)[0];
          if (oldest) listCache.delete(oldest[0]);
        }
      }
      return result;
    } catch (err: any) {
      if (err instanceof HttpError) {
        if (err.status === 404) continue;
        if (err.status === 429) {
          throw new HenrikError('rate_limit', 'Rate limited by the data provider, try again in about a minute.', 429);
        }
        sawProviderError = true;
        continue;
      }
      if (err instanceof HenrikError && err.code === 'rate_limit') throw err;
      if (err instanceof HenrikError && err.code === 'timeout') {
        sawProviderError = true;
        continue;
      }
      sawProviderError = true;
    }
  }
  if (rawTotal > 0) {
    const detail = excluded
      .map((e) => `${e.count} ${e.mode}`)
      .join(', ');
    throw new HenrikError(
      'no_standard',
      `No competitive or unrated matches found in the last ${rawTotal} games${detail ? ` (excluded: ${detail})` : ''}. Deathmatch and custom games are deliberately excluded from win rate and coach metrics. Play a standard match and try again.`
    );
  }
  if (sawProviderError) {
    throw new HenrikError('provider', 'The data provider is having trouble, try again shortly.');
  }
  throw new HenrikError(
    'not_found',
    `No account "${cleanName}#${cleanTag}" was found in AP, EU, NA, KR, LATAM or BR. Check the spelling and tag.`
  );
}

/** Used by the VCT match-ID path. */
export async function fetchMatchById(
  matchId: string,
  affinityHint?: string
): Promise<{ data: any; affinity: string }> {
  const affs = affinityHint ? [affinityHint, ...AFFINITIES.filter((a) => a !== affinityHint)] : [...AFFINITIES];
  for (const affinity of affs) {
    try {
      const json = await fetchMatchDetail(matchId, affinity);
      const data = json?.data ?? json;
      if (data?.metadata || data?.kills) return { data, affinity };
    } catch (err: any) {
      if (err instanceof HttpError && err.status === 404) continue;
      if (err instanceof HttpError && err.status === 429) {
        throw new HenrikError('rate_limit', 'Rate limited by the data provider, try again in about a minute.', 429);
      }
    }
  }
  throw new HenrikError('not_found', 'Match not found.');
}

export function cacheStats(): { lists: number; details: number } {
  return { lists: listCache.size, details: detailCache.size };
}

/** Test helper: clear network caches without touching module code. */
export function __resetCachesForTests(): void {
  listCache.clear();
  detailCache.clear();
  inFlight.clear();
}

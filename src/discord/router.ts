import { Client, EmbedBuilder } from 'discord.js';
import { config } from '../config';
import { HenrikError, fetchMatchById, fetchRecentMatches } from '../data/henrik';
import { demoFetch, isDemoId } from '../data/demo';
import { FetchResult, LiteMatch, PlayerSummary } from '../data/types';
import { buildAdvanced, summarize } from '../analytics/lite';
import { buildCoachPlan } from '../analytics/insights';
import { AdvancedStats, CoachPlan } from '../analytics/types';
import { buildDashboard, DashboardReport, scoreFromTeam } from '../dashboard/report';
import { renderDashboard } from '../dashboard/renderer';
import { saveSnapshot } from '../dashboard/store';
import { renderDeathsByMap, renderMatchHeatmap } from '../map/renderer';
import {
  helpEmbed,
  summaryEmbed,
  coachEmbed,
  coachButtonsRow,
  linkButtonRow,
  glossaryEmbed,
  compareEmbed,
  wakeText,
  notLinkedHint,
  recordLine,
  winRateLine
} from './formatter';
import { loadPersisted, savePersisted } from '../persist';
import { generateNlpReply } from '../ai/gemini';
import { okfFromClaim, okfFromCoachPlan, okfFromMatch, okfFromSummary } from '../okf/emit';
import { putOkf } from '../okf/store';

export interface ReplyFile {
  attachment: Buffer;
  name: string;
}

export interface ReplyPayload {
  content?: string;
  embeds?: EmbedBuilder[];
  files?: ReplyFile[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components?: any[];
}

export interface ReplyContext {
  /** Replace the current response, creating one if needed. */
  edit(payload: ReplyPayload | string): Promise<void>;
  /** Send an additional message. */
  send(payload: ReplyPayload | string): Promise<void>;
  /** Guild the message came from (null in DMs). Used for budgets/allowlist. */
  guildId?: string | null;
}

type ChatTurn = { role: 'user' | 'assistant'; text: string };

export interface UserSettings {
  /** Default match count for pulls when the user does not specify one. */
  count?: number;
  aiEnabled: boolean;
  /** Opt-in weekly digest DM. Off by default to respect the no-spam rule. */
  digest: boolean;
  lastDigestAt?: number;
}

interface UserState {
  riotId?: string;
  fetchedAt?: number;
  res?: FetchResult;
  summary?: PlayerSummary;
  advanced?: AdvancedStats | null;
  plan?: CoachPlan;
  report?: DashboardReport;
  history: ChatTurn[];
  settings: UserSettings;
}

const DATA_TTL_MS = 60 * 60 * 1000;
const REUSE_MS = 60 * 1000;
const COOLDOWN_MS = 5 * 1000;
const MAX_HEATMAPS = 3;

const users = new Map<string, UserState>();
const cooldowns = new Map<string, number>();

function stateFor(userId: string): UserState {
  let state = users.get(userId);
  if (!state) {
    state = { history: [], settings: { aiEnabled: true, digest: false } };
    users.set(userId, state);
  }
  if (!state.history) state.history = [];
  if (!state.settings) state.settings = { aiEnabled: true, digest: false };
  return state;
}

function collectLinks(): Record<string, string> {
  const links: Record<string, string> = {};
  for (const [userId, state] of users) {
    if (state.riotId) links[userId] = state.riotId;
  }
  return links;
}

function persistLinksNow(): void {
  if (!config.dataFile) return;
  const data = loadPersisted();
  data.links = collectLinks();
  savePersisted(data);
}

/** Restore linked accounts from DATA_FILE (opt-in). Returns count restored. */
export function hydrateLinksFromDisk(): number {
  if (!config.dataFile) return 0;
  const { links } = loadPersisted();
  let restored = 0;
  for (const [userId, riotId] of Object.entries(links)) {
    if (typeof riotId !== 'string' || !riotId.includes('#')) continue;
    stateFor(userId).riotId = riotId;
    restored += 1;
  }
  return restored;
}

/** Forget everything about a user: link, sample, history, settings. */
export function clearUserState(userId: string): void {
  users.delete(userId);
  persistLinksNow();
}

export function linkedUsersForDigest(now: number = Date.now()): Array<{ userId: string; riotId: string }> {
  const due: Array<{ userId: string; riotId: string }> = [];
  for (const [userId, state] of users) {
    if (!state.riotId || !state.settings.digest) continue;
    if (state.settings.lastDigestAt && now - state.settings.lastDigestAt < 7 * 24 * 60 * 60 * 1000) continue;
    due.push({ userId, riotId: state.riotId });
  }
  return due;
}

export function markDigestSent(userId: string): void {
  const state = stateFor(userId);
  state.settings.lastDigestAt = Date.now();
}

export function digestTextFor(userId: string): string | null {
  const state = users.get(userId);
  if (!state?.res || !state.summary) return null;
  const a = state.advanced;
  return [
    `weekly check-in for ${state.res.riotId} (sample already loaded, tag me to refresh)`,
    `${recordLine(state.summary)}, ${winRateLine(state.summary)}, K/D ${state.summary.kd}`,
    a ? `team trades ${a.team.tradedPct ?? 'n/a'}%, supported ${a.team.supportedDeathTradePct ?? 'n/a'}%, KAST ${a.kastPct ?? 'n/a'}%` : '',
    state.plan?.primary ? `current focus: ${state.plan.primary.title}. ${state.plan.primary.drill}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

const guildPullLog = new Map<string, number[]>();

export function guildBudgetAllows(guildId: string | null | undefined, now: number = Date.now()): boolean {
  if (!guildId || config.guildPullLimitPerHour <= 0) return true;
  const windowStart = now - 60 * 60 * 1000;
  const recent = (guildPullLog.get(guildId) ?? []).filter((t) => t > windowStart);
  guildPullLog.set(guildId, recent);
  return recent.length < config.guildPullLimitPerHour;
}

export function recordGuildPull(guildId: string | null | undefined, now: number = Date.now()): void {
  if (!guildId) return;
  const list = guildPullLog.get(guildId) ?? [];
  list.push(now);
  guildPullLog.set(guildId, list);
}

function pushHistory(state: UserState, role: 'user' | 'assistant', text: string): void {
  state.history.push({ role, text: text.slice(0, 900) });
  if (state.history.length > 8) state.history = state.history.slice(-8);
}

export function shouldRespondMessage(msg: any, client: Client): boolean {
  if (msg.author?.bot) return false;
  const botId = client.user?.id;
  if (!botId) return false;
  if (msg.channel?.isDMBased?.()) return true;
  // Optional guild allowlist for public installs. DMs always pass.
  if (config.allowedGuildIds.length > 0 && msg.guildId && !config.allowedGuildIds.includes(String(msg.guildId))) {
    return false;
  }
  if (msg.mentions?.users?.has?.(botId)) return true;
  if (msg.mentions?.repliedUser?.id === botId) return true;
  // A configured analysis channel is a destination, not an invitation. Random
  // chatter there must not trigger a reply; only a mention or a reply to the bot
  // does. This keeps the bot quiet in shared channels.
  return false;
}

function stripMentions(content: string, client?: Client): string {
  let text = String(content ?? '');
  if (client?.user?.id) text = text.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), ' ');
  return text.replace(/<@!?\d+>/g, ' ').replace(/\s+/g, ' ').trim();
}

interface ParsedId {
  name: string;
  tag: string;
  raw: string;
}

const ID_PREFIX =
  /^(?:my\s+(?:valo|valorant|riot)\s*id\s*(?:is)?|analyse|analyze|review|compare|vs\.?|versus|against|link|stats|profile|check|what about|player|riot\s*id|for|of|is|last|\d+|matches?|games?|its|it's|it|try|please|just|here(?:'s)?|this(?:\s+is)?|also|the|user(?:\s+id)?|account)\s+/i;

function cleanCandidateName(rawName: string, rawTag: string): ParsedId | null {
  let name = rawName.trim();
  let previous = '';
  while (name !== previous) {
    previous = name;
    name = name.replace(ID_PREFIX, '').trim();
    name = name.replace(/^['’]\s*/, '').trim();
  }
  name = name.replace(/^(?:id|is)\s+/i, '').trim();
  const tag = rawTag.trim();
  if (name.length < 3 || name.length > 16 || !/[A-Za-z]/.test(name) || tag.length < 3 || tag.length > 8) {
    return null;
  }
  return { name, tag, raw: `${name}#${tag}` };
}

export function parseRiotId(content: string): ParsedId | null {
  const all = parseAllRiotIds(content);
  return all.length ? all[all.length - 1] : null;
}

export function parseAllRiotIds(content: string): ParsedId[] {
  const matches = [
    ...String(content ?? '').matchAll(/([A-Za-z0-9][A-Za-z0-9 ._'-]{1,18})#([A-Za-z0-9]{3,8})/g)
  ];
  const out: ParsedId[] = [];
  for (const match of matches) {
    const parsed = cleanCandidateName(match[1], match[2]);
    if (parsed && !out.some((p) => p.raw.toLowerCase() === parsed.raw.toLowerCase())) out.push(parsed);
  }
  return out;
}

export function parseCountExplicit(content: string): number | null {
  const text = String(content ?? '');
  const last = text.match(/\blast\s+(\d{1,3})\b/i);
  const games = text.match(/\b(\d{1,3})\s*(?:matches|games)\b/i);
  const analyze = text.match(/\b(?:analyse|analyze|review)\b[^#]*#\S+\s+(\d{1,3})\b/i);
  const raw = last?.[1] ?? games?.[1] ?? analyze?.[1];
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return null;
  return Math.max(1, Math.min(config.maxMatches, n));
}

export function parseCount(content: string): number {
  const text = String(content ?? '');
  const last = text.match(/\blast\s+(\d{1,3})\b/i);
  const games = text.match(/\b(\d{1,3})\s*(?:matches|games)\b/i);
  const analyze = text.match(/\b(?:analyse|analyze|review)\b[^#]*#\S+\s+(\d{1,3})\b/i);
  const raw = last?.[1] ?? games?.[1] ?? analyze?.[1];
  const n = raw ? Number.parseInt(raw, 10) : 20;
  if (!Number.isFinite(n)) return 20;
  return Math.max(1, Math.min(config.maxMatches, n));
}

function isAnalyzeRequest(content: string): boolean {
  return /(?:analyse|analyze|review|dashboard|report|coach me|full analysis)/i.test(content);
}

function isHeatmapRequest(content: string): boolean {
  return /(?:heatmap|heat map|death ?map|where did i die|show.*map)/i.test(content);
}

function isMatchListRequest(content: string): boolean {
  return /(?:last\s+\d+\s+matches?|match log|recent matches|list.*matches)/i.test(content);
}

function isCoachRequest(content: string): boolean {
  return /(?:what am i doing wrong|how do i improve|how to improve|weakness|stuck|hardstuck|one thing|coach me|fix my)/i.test(
    content
  );
}

function buildLinks(res: FetchResult): string {
  const [name, tag] = res.riotId.split('#');
  const tracker = `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(name ?? '')}%23${encodeURIComponent(
    tag ?? ''
  )}`;
  const parts = [`[Tracker](${tracker})`];
  if (config.publicBaseUrl) {
    parts.push(`[Dashboard](${config.publicBaseUrl.replace(/\/$/, '')}/dashboard/${encodeURIComponent(res.riotId)})`);
    parts.push(`[OKF](${config.publicBaseUrl.replace(/\/$/, '')}/okf/${encodeURIComponent(res.riotId)})`);
  }
  return parts.join(' · ');
}

function emitRecords(res: FetchResult, summary: PlayerSummary, advanced: AdvancedStats | null, plan: CoachPlan): void {
  try {
    const records = [
      ...res.matches.map((m) => okfFromMatch(m, res)),
      okfFromSummary(res, summary, advanced),
      okfFromCoachPlan(res, plan),
      ...plan.insights.map((i) => okfFromClaim(res, i))
    ];
    putOkf(res.riotId, records);
  } catch (error) {
    console.warn('[okf] emit failed', error);
  }
}

async function loadStats(
  state: UserState,
  name: string,
  tag: string,
  count: number
): Promise<{ res: FetchResult; summary: PlayerSummary; advanced: AdvancedStats | null; plan: CoachPlan; report: DashboardReport }> {
  let res: FetchResult;
  if (isDemoId(name, tag)) {
    res = demoFetch('DEMO#1234', count);
  } else {
    res = await fetchRecentMatches(name, tag, count, { detailLimit: config.detailMatches });
  }
  const summary = summarize(res.matches);
  const advanced = buildAdvanced(res.matches);
  const plan = buildCoachPlan(summary, advanced);
  const report = buildDashboard(res, summary, advanced, plan);

  state.riotId = res.riotId;
  state.fetchedAt = Date.now();
  state.res = res;
  state.summary = summary;
  state.advanced = advanced;
  state.plan = plan;
  state.report = report;
  persistLinksNow();
  emitRecords(res, summary, advanced, plan);
  saveSnapshot({
    riotId: res.riotId,
    res,
    report,
    advanced,
    plan
  });
  return { res, summary, advanced, plan, report };
}

function canReuse(state: UserState, riotId: string, count: number): boolean {
  return (
    !!state.res &&
    !!state.summary &&
    state.riotId?.toLowerCase() === riotId.toLowerCase() &&
    state.res.requested === count &&
    !!state.fetchedAt &&
    Date.now() - state.fetchedAt < REUSE_MS
  );
}

function stale(state: UserState): boolean {
  return !state.fetchedAt || Date.now() - state.fetchedAt > DATA_TTL_MS || !state.res || !state.summary;
}

/**
 * A linked account is a durable preference, not a one-hour session. When the
 * cached sample expires, refresh it from the provider instead of asking the
 * user for the same Riot ID again. Only a user who has never linked gets the
 * link hint.
 */
async function ensureFresh(ctx: ReplyContext, userId: string, state: UserState): Promise<boolean> {
  if (!state.riotId) {
    await ctx.edit(notLinkedHint());
    return false;
  }
  if (!stale(state)) return true;
  const now = Date.now();
  if (now < (cooldowns.get(userId) ?? 0)) {
    await ctx.edit('Refreshing your sample. Give me a few seconds.');
    return false;
  }
  cooldowns.set(userId, now + COOLDOWN_MS);
  const [name, tag] = state.riotId.split('#');
  if (!name || !tag) {
    await ctx.edit(notLinkedHint());
    return false;
  }
  try {
    await ctx.edit(`Refreshing **${state.riotId}** so the numbers are current.`);
    await loadStats(state, name, tag, state.res?.requested ?? 20);
    return true;
  } catch (error) {
    console.error('[data] auto-refresh failed', error);
    await ctx.edit(`Could not refresh **${state.riotId}** right now. ${errorMessage(error)}`);
    return false;
  }
}

function isStatsRequest(content: string): boolean {
  return /(?:\bstats?\b|\bstatistics?\b|\bprofile\b|\brecord\b|\brank\b|\bwin\s*rate\b|\bwinrate\b|\bwr\b|\bkd\b|\bk\/d\b|\bkda\b|\bacs\b|\badr\b|how\s+am\s+i|how(?:'s| is)\s+my|my\s+performance|\bcoach\s+me\b|what\s+am\s+i\s+doing\s+wrong|how\s+(?:do|can)\s+i\s+improve|\bweakness\b|\bhardstuck\b)/i.test(
    content
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof HenrikError) {
    if (error.code === 'not_found') return error.message;
    if (error.code === 'rate_limit') return error.message;
    if (error.code === 'no_standard') return error.message;
    if (error.code === 'timeout') return 'The data provider timed out. Try again in a moment.';
    return error.message;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 280) || 'The data pull failed. Try again.';
}

function scoreLine(m: LiteMatch): string {
  return scoreFromTeam(m.team, m.roundScores) ?? `${m.rounds ?? '?'}r`;
}

/** Stable unique attachment names, including synthetic demo ids. */
function heatmapFileName(match: LiteMatch, index: number): string {
  const id = match.id.replace(/[^a-z0-9]/gi, '').slice(-8) || 'match';
  const map = match.map.replace(/[^a-z0-9]/gi, '') || 'map';
  return `deathmap-${map}-${String(index + 1).padStart(2, '0')}-${id}.png`;
}

function dataCaption(res: FetchResult, summary: PlayerSummary): string {
  const detail =
    res.detailMatches > 0
      ? `${res.detailMatches}/${res.detailRequested} games have round detail`
      : 'summary only, older games are not in v4';
  return `**${res.riotId}** · ${recordLine(summary)} · ${winRateLine(summary)} · K/D ${summary.kd} · ${detail}`;
}

async function sendAnalysis(
  ctx: ReplyContext,
  res: FetchResult,
  summary: PlayerSummary,
  advanced: AdvancedStats | null,
  plan: CoachPlan,
  includeHeatmaps: boolean
): Promise<void> {
  const embeds: EmbedBuilder[] = [summaryEmbed(res, summary, advanced)];
  const coach = coachEmbed(res, plan);
  if (coach) embeds.push(coach);

  let png: Buffer | null = null;
  try {
    const report = buildDashboard(res, summary, advanced, plan);
    png = await renderDashboard(res, report);
    saveSnapshot({ riotId: res.riotId, res, report, advanced, plan, png });
  } catch (error) {
    console.warn('[dashboard] render failed', error);
  }

  const links = buildLinks(res);
  const howTo = config.publicBaseUrl ? '' : ' Ask for `show heatmap` for the death maps.';
  await ctx.edit({
    content: `${dataCaption(res, summary)}\n${links}${howTo}`.trim(),
    embeds,
    files: png ? [{ attachment: png, name: `coach-${res.riotId.replace('#', '-')}.png` }] : undefined,
    components: [coachButtonsRow()]
  });

  if (includeHeatmaps) {
    const detailed = res.matches.filter((m) => (m.detail?.deaths.length ?? 0) > 0).slice(0, MAX_HEATMAPS);
    if (detailed.length) {
      const files: ReplyFile[] = [];
      for (let i = 0; i < detailed.length; i++) {
        const match = detailed[i];
        try {
          const buf = await renderMatchHeatmap(match);
          if (buf) files.push({ attachment: buf, name: heatmapFileName(match, i) });
        } catch (error) {
          console.warn('[heatmap] render failed', error);
        }
      }
      if (files.length) {
        await ctx.send({
          content: `Death maps for ${detailed
            .slice(0, files.length)
            .map((m) => `${m.map} ${m.agent} ${m.kills}/${m.deaths}/${m.assists}`)
            .join(' · ')}. Red = death, amber = first death, numbers = death order.`,
          files
        });
      }
    }
  }
}

async function sendHeatmaps(ctx: ReplyContext, state: UserState, content: string): Promise<void> {
  if (!state.res || !state.summary) {
    await ctx.edit(notLinkedHint());
    return;
  }
  const detailed = state.res.matches.filter((m) => (m.detail?.deaths.length ?? 0) > 0);
  if (!detailed.length) {
    await ctx.edit(
      'No round-level death locations in this sample. The v4 endpoint only covers recent matches. Re-link with `last 20` and try again.'
    );
    return;
  }

  const lowered = content.toLowerCase();
  const mapName = state.res.matches.map((m) => m.map).find((m) => lowered.includes(m.toLowerCase()));

  if (mapName) {
    const mapMatches = detailed.filter((m) => m.map.toLowerCase() === mapName.toLowerCase());
    if (!mapMatches.length) {
      await ctx.edit(`No detailed deaths on ${mapName} in this sample.`);
      return;
    }
    const buf = await renderDeathsByMap(mapName, mapMatches);
    if (!buf) {
      await ctx.edit(`Could not render the ${mapName} death map.`);
      return;
    }
    await ctx.edit({
      content: `**${mapName} death zones** · ${mapMatches.length} detailed game${
        mapMatches.length === 1 ? '' : 's'
      } · ${mapMatches.reduce((sum, m) => sum + (m.detail?.deaths.length ?? 0), 0)} deaths. The glow is the density of death locations; callouts come from valorant-api.com.`,
      files: [{ attachment: buf, name: `deathzones-${mapName}.png` }]
    });
    return;
  }

  const targets = detailed.slice(0, MAX_HEATMAPS);
  const files: ReplyFile[] = [];
  for (let i = 0; i < targets.length; i++) {
    const match = targets[i];
    const buf = await renderMatchHeatmap(match);
    if (buf) files.push({ attachment: buf, name: heatmapFileName(match, i) });
  }
  if (!files.length) {
    await ctx.edit('Could not render the death maps for this sample.');
    return;
  }
  await ctx.edit({
    content: `**${files.length} death map${files.length === 1 ? '' : 's'}** · red = death, amber = first death, numbers = death order. Ask \`show heatmap Lotus\` for an aggregate map.`,
    files
  });
}

async function sendMatchList(ctx: ReplyContext, state: UserState, count: number): Promise<void> {
  if (!state.res) {
    await ctx.edit(notLinkedHint());
    return;
  }
  const rows = state.res.matches.slice(0, Math.max(1, Math.min(20, count)));
  const lines = rows.map((m, i) => {
    const result = m.outcome === 'win' ? 'W' : m.outcome === 'loss' ? 'L' : m.outcome === 'draw' ? 'D' : '?';
    const score = scoreLine(m);
    const acs = m.rounds && m.rounds > 0 && m.score > 0 ? Math.round(m.score / m.rounds) : null;
    return `${i + 1}. **${result}** ${m.map} · ${m.agent} · ${m.kills}/${m.deaths}/${m.assists} · ${score} · ${
      acs ?? ','
    } ACS${m.detail ? ` · ${m.detail.deaths.length} mapped deaths` : ''}`;
  });
  await ctx.edit({
    content: `**${state.res.riotId}, last ${rows.length} standard matches**\n${lines.join('\n')}\n${buildLinks(
      state.res
    )}`
  });
}

async function handleLink(ctx: ReplyContext, userId: string, parsed: ParsedId, content: string): Promise<void> {
  const now = Date.now();
  if (now < (cooldowns.get(userId) ?? 0)) {
    await ctx.edit('Easy. Give me a few seconds between data pulls.');
    return;
  }
  cooldowns.set(userId, now + COOLDOWN_MS);
  const state = stateFor(userId);
  const count = parseCountExplicit(content) ?? state.settings.count ?? parseCount(content);
  const analyze = isAnalyzeRequest(content);

  if (canReuse(state, parsed.raw, count) && state.res && state.summary && state.plan && state.advanced !== undefined) {
    await sendAnalysis(ctx, state.res, state.summary, state.advanced, state.plan, analyze);
    return;
  }

  if (!guildBudgetAllows(ctx.guildId)) {
    await ctx.edit(
      'this server hit its hourly pull limit. wait a bit, or pull the sample in a DM instead (same limits per person, no server budget).'
    );
    return;
  }
  recordGuildPull(ctx.guildId);

  await ctx.edit(
    `Pulling **${parsed.raw}** last ${count} standard games${
      config.detailMatches > 0 ? ` with round detail for up to ${config.detailMatches}` : ''
    }. This can take a few seconds.`
  );

  try {
    const { res, summary, advanced, plan } = await loadStats(state, parsed.name, parsed.tag, count);
    pushHistory(state, 'user', content);
    pushHistory(state, 'assistant', `Loaded ${res.riotId}: ${recordLine(summary)}, ${winRateLine(summary)}, K/D ${summary.kd}.`);
    await sendAnalysis(ctx, res, summary, advanced, plan, analyze);
  } catch (error) {
    console.error('[data] pull failed', error);
    await ctx.edit(`Could not pull that sample. ${errorMessage(error)}`);
  }
}

async function handleCompare(ctx: ReplyContext, userId: string, content: string): Promise<boolean> {
  if (!/\bcompare\b/i.test(content) && !/\bvs\.?\b/i.test(content)) return false;
  const ids = parseAllRiotIds(content);
  if (ids.length < 2) return false;
  const now = Date.now();
  if (now < (cooldowns.get(userId) ?? 0)) {
    await ctx.edit('Easy. Give me a few seconds between data pulls.');
    return true;
  }
  cooldowns.set(userId, now + COOLDOWN_MS);
  if (!guildBudgetAllows(ctx.guildId)) {
    await ctx.edit('this server hit its hourly pull limit. try again later, or compare in a DM.');
    return true;
  }
  recordGuildPull(ctx.guildId);
  recordGuildPull(ctx.guildId);
  const [first, second] = ids;
  await ctx.edit(`Pulling **${first.raw}** and **${second.raw}** for a side-by-side. Takes a bit longer than usual.`);
  try {
    const state = stateFor(userId);
    const count = parseCountExplicit(content) ?? state.settings.count ?? 20;
    const a = await loadStats(state, first.name, first.tag, count);
    const otherState: UserState = { history: [], settings: { aiEnabled: true, digest: false } };
    const b = await loadStats(otherState, second.name, second.tag, count);
    await ctx.edit({
      content: `head to head on the last ${count} standard games each. same rules for both: draws excluded, detail-backed where available.`,
      embeds: [
        compareEmbed(
          { riotId: a.res.riotId, summary: a.summary, advanced: a.advanced },
          { riotId: b.res.riotId, summary: b.summary, advanced: b.advanced }
        )
      ]
    });
  } catch (error) {
    console.error('[data] compare failed', error);
    await ctx.edit(`Could not pull one of those samples. ${errorMessage(error)}`);
  }
  return true;
}

async function handleVctMatch(ctx: ReplyContext, matchId: string): Promise<void> {
  try {
    await ctx.edit(`Pulling match \`${matchId}\`.`);
    const { data } = await fetchMatchById(matchId);
    const meta = data?.metadata ?? {};
    const map = meta?.map?.name ?? 'Unknown map';
    const mode = meta?.queue?.name ?? 'Unknown mode';
    const players: any[] = Array.isArray(data?.players) ? data.players : [];
    const teams: any[] = Array.isArray(data?.teams) ? data.teams : [];
    const score = teams
      .map((t) => `${t.team_id ?? '?'} ${t.rounds?.won ?? '?'}`)
      .join(' · ');
    const top = [...players]
      .sort((a, b) => Number(b?.stats?.kills ?? 0) - Number(a?.stats?.kills ?? 0))
      .slice(0, 6)
      .map(
        (p) =>
          `${p?.agent?.name ?? '?'} ${p?.name ?? ''}#${p?.tag ?? ''} · ${p?.stats?.kills ?? 0}/${p?.stats?.deaths ?? 0}/${
            p?.stats?.assists ?? 0
          }`
      )
      .join('\n');
    await ctx.edit({
      content: `**${map} · ${mode}**\n${score}\n\`\`\`\n${top || 'No player data'}\n\`\`\``
    });
  } catch (error) {
    await ctx.edit(`Could not pull that match. ${errorMessage(error)}`);
  }
}

export async function handleText(userId: string, rawContent: string, ctx: ReplyContext, client?: Client): Promise<void> {
  const content = stripMentions(rawContent, client);
  if (!content) return;

  if (/^(?:coach\s*)?(?:wake|wakeup|wake up)\b/i.test(content)) {
    await ctx.edit(wakeText());
    return;
  }
  if (/^help\b/i.test(content) || /^commands?\b/i.test(content)) {
    await ctx.edit({ embeds: [helpEmbed()], components: [linkButtonRow()] });
    return;
  }

  const state = stateFor(userId);

  if (/^unlink\b|forget me|delete my data/i.test(content)) {
    clearUserState(userId);
    await ctx.edit('done, forgotten. your link and sample are cleared on this bot. send your id again anytime to start over.');
    return;
  }

  const setCount = content.match(/^(?:set|default)\s+(?:matches|games)\s+(\d{1,3})/i);
  if (setCount) {
    const n = Math.max(1, Math.min(config.maxMatches, Number.parseInt(setCount[1], 10) || 20));
    state.settings.count = n;
    await ctx.edit(`done. I'll pull ${n} games by default now. you can still say a different number in any message.`);
    return;
  }

  const aiToggle = content.match(/\b(?:ai|gemini)\s+(off|on|disable|enable)\b/i);
  if (aiToggle) {
    state.settings.aiEnabled = ['on', 'enable'].includes(aiToggle[1].toLowerCase());
    await ctx.edit(
      state.settings.aiEnabled
        ? 'ai replies back on. I will phrase the precomputed numbers naturally again.'
        : 'ai replies off. from now on you only get the deterministic cards, no phrasing layer.'
    );
    return;
  }

  const digestToggle = content.match(/\bdigest\s+(on|off|enable|disable|subscribe|unsubscribe)\b/i);
  if (digestToggle) {
    state.settings.digest = ['on', 'enable', 'subscribe'].includes(digestToggle[1].toLowerCase());
    await ctx.edit(
      state.settings.digest
        ? 'weekly digest on. I will DM you a short check-in at most once a week, only when I already have a sample loaded. say `digest off` anytime.'
        : 'weekly digest off. no scheduled messages from me.'
    );
    return;
  }

  if (/^glossary\b/i.test(content) || /^what is (?:a )?(kast|acs|adr|support range|traded death)/i.test(content)) {
    await ctx.edit({ embeds: [glossaryEmbed()] });
    return;
  }

  if (/^next check\b|^what else/i.test(content)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
    if (!state.plan || !state.res) {
      await ctx.edit('nothing loaded to check yet. link first with `my valo id is Name#TAG`.');
      return;
    }
    if (!state.plan.nextChecks.length) {
      await ctx.edit('that is honestly the only clear leak in this sample right now. play a few more games and I will look again.');
      return;
    }
    await ctx.edit({
      content: 'next things worth a look, different problems from the main fix:',
      embeds: state.plan.nextChecks.map((i) => coachEmbed(state.res!, { ...state.plan!, primary: i, nextChecks: [] })!).filter(Boolean),
      components: [coachButtonsRow()]
    });
    return;
  }

  if (await handleCompare(ctx, userId, content)) return;

  const vctMatch = content.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i);
  if (vctMatch) {
    await handleVctMatch(ctx, vctMatch[0]);
    return;
  }

  const parsed = parseRiotId(content);
  if (parsed) {
    await handleLink(ctx, userId, parsed, content);
    return;
  }

  if (isHeatmapRequest(content)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
    await sendHeatmaps(ctx, state, content);
    return;
  }

  if (isMatchListRequest(content)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
    await sendMatchList(ctx, state, parseCount(content));
    return;
  }

  if (isCoachRequest(content)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
    if (!state.plan) {
      await ctx.edit('I do not have a coach sample loaded yet. Try `analyse Name#TAG`.');
      return;
    }
    const embeds: EmbedBuilder[] = [];
    if (state.summary) embeds.push(summaryEmbed(state.res!, state.summary, state.advanced ?? null));
    const coach = coachEmbed(state.res!, state.plan);
    if (coach) embeds.push(coach);
    await ctx.edit({
      content: coach
        ? `ok here's the one thing I'd fix first for **${state.res!.riotId}**:`
        : `honestly nothing jumps out as a clear leak in these ${state.summary?.games ?? 0} games yet. play a few more and ask me again.`,
      embeds,
      components: [coachButtonsRow()]
    });
    return;
  }

  if (/^(?:dashboard|report)\b/i.test(content)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
    if (!state.res || !state.report) {
      await ctx.edit('No dashboard sample loaded yet. Try `analyse Name#TAG`.');
      return;
    }
    try {
      const png = await renderDashboard(state.res, state.report);
      saveSnapshot({
        riotId: state.res.riotId,
        res: state.res,
        report: state.report,
        advanced: state.advanced ?? null,
        plan: state.plan!,
        png
      });
      const link = config.publicBaseUrl
        ? `\n${config.publicBaseUrl.replace(/\/$/, '')}/dashboard/${encodeURIComponent(state.res.riotId)}`
        : '';
      await ctx.edit({
        content: `${dataCaption(state.res, state.summary!)}${link}`,
        files: [{ attachment: png, name: `coach-${state.res.riotId.replace('#', '-')}.png` }]
      });
    } catch (error) {
      console.error('[dashboard] request failed', error);
      await ctx.edit('Could not render the dashboard right now.');
    }
    return;
  }

  // A linked account survives the one-hour data cache. Only refresh when the
  // message is for this bot and the cached sample is actually stale.
  if (state.riotId && stale(state)) {
    if (!(await ensureFresh(ctx, userId, state))) return;
  }

  if (state.res && state.summary) {
    pushHistory(state, 'user', content);
    if (config.geminiApiKey && state.settings.aiEnabled) {
      try {
        const text = await generateNlpReply(
          content,
          state.res,
          state.summary,
          state.advanced ?? null,
          state.plan ?? null,
          state.history.slice(0, -1)
        );
        if (text) {
          pushHistory(state, 'assistant', text);
          await ctx.edit(text);
          return;
        }
      } catch (error) {
        console.warn('[ai] follow-up failed', error);
      }
      state.history.pop();
    }

    // Never dump the full stat sheet at someone who just said "hi". Only a
    // clear stats/coaching request falls back to the deterministic cards.
    if (isStatsRequest(content)) {
      const coach = state.plan ? coachEmbed(state.res, state.plan) : null;
      if (coach) {
        await ctx.edit({ embeds: [summaryEmbed(state.res, state.summary, state.advanced ?? null), coach], components: [coachButtonsRow()] });
      } else {
        await ctx.edit({ embeds: [summaryEmbed(state.res, state.summary, state.advanced ?? null)], components: [coachButtonsRow()] });
      }
      return;
    }
    await ctx.edit(
      "yeah I'm here. want the numbers? try `coach me`, `last 10 matches`, `show heatmap` or `dashboard`."
    );
    return;
  }

  if (config.geminiApiKey && state.settings.aiEnabled) {
    try {
      const text = await generateNlpReply(content, null, null, null, null, state.history);
      if (text) {
        pushHistory(state, 'user', content);
        pushHistory(state, 'assistant', text);
        await ctx.edit(text);
        return;
      }
    } catch (error) {
      console.warn('[ai] general reply failed', error);
    }
  }

  if (isStatsRequest(content)) {
    await ctx.edit({ content: notLinkedHint(), components: [linkButtonRow()] });
    return;
  }
  await ctx.edit({ embeds: [helpEmbed()], components: [linkButtonRow()] });
}

/** Test-only: simulate a linked account whose cached sample has expired. */
export function __linkForTests(userId: string, riotId: string): void {
  const state = stateFor(userId);
  state.riotId = riotId;
  state.fetchedAt = 0;
  state.res = undefined;
  state.summary = undefined;
  state.advanced = undefined;
  state.plan = undefined;
  state.report = undefined;
}

/** Compatibility helper used by tests and older callers. */
export async function handleTextForTests(userId: string, content: string): Promise<string[]> {
  const out: string[] = [];
  await handleText(userId, content, {
    edit: async (payload) => {
      out.push(typeof payload === 'string' ? payload : payload.content ?? '[embed/file payload]');
    },
    send: async (payload) => {
      out.push(typeof payload === 'string' ? payload : payload.content ?? '[follow-up payload]');
    }
  });
  return out;
}

import 'dotenv/config';

function optional(name: string): string {
  return (process.env[name] ?? '').trim();
}

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = optional(name);
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const hasHenrikKey = Boolean(optional('HENRIK_API_KEY'));

export const config = {
  discordToken: optional('DISCORD_TOKEN'),
  discordClientId: optional('DISCORD_CLIENT_ID'),
  discordGuildId: optional('DISCORD_GUILD_ID'),
  analysisChannelId: optional('ANALYSIS_CHANNEL_ID'),
  /** Public URL used in Discord links, e.g. https://coach-pool.onrender.com */
  publicBaseUrl: optional('PUBLIC_BASE_URL') || optional('RENDER_EXTERNAL_URL'),
  henrikApiKey: optional('HENRIK_API_KEY'),
  geminiApiKey: optional('GEMINI_API_KEY'),
  geminiModel: optional('GEMINI_MODEL') || 'gemini-3.5-flash-lite',
  port: int('PORT', 3000, 1, 65535),
  /** v4 match detail calls are expensive; keep the deep sample honest and small. */
  detailMatches: int('DETAIL_MATCHES', hasHenrikKey ? 20 : 10, 1, 20),
  maxMatches: int('MAX_MATCHES', 100, 5, 100),
  requestTimeoutMs: int('REQUEST_TIMEOUT_MS', 20000, 3000, 60000),
  listCacheTtlMs: int('LIST_CACHE_TTL_MS', 10 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000),
  /** World units: roughly one swing/trade distance on a Valorant map. */
  supportRadius: int('SUPPORT_RADIUS', 1500, 250, 10000),
  /** Milliseconds after a death in which a kill counts as the trade. */
  tradeWindowMs: int('TRADE_WINDOW_MS', 5000, 500, 20000)
};

export function assertDiscordConfig(): void {
  if (!config.discordToken) throw new Error('DISCORD_TOKEN missing in .env');
}

export function configWarnings(): string[] {
  const warnings: string[] = [];
  if (!config.henrikApiKey) warnings.push('HENRIK_API_KEY is not set: 30 req/min and a smaller deep sample.');
  if (!config.geminiApiKey) warnings.push('GEMINI_API_KEY is not set: natural-language replies are disabled, deterministic coach cards still work.');
  return warnings;
}

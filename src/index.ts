import http, { IncomingMessage, ServerResponse } from 'http';
import {
  ActionRowBuilder,
  ActivityType,
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  Interaction,
  Message,
  ModalBuilder,
  Partials,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle
} from 'discord.js';
import { config, assertDiscordConfig, configWarnings } from './config';
import {
  handleText,
  shouldRespondMessage,
  ReplyContext,
  ReplyPayload,
  hydrateLinksFromDisk,
  clearUserState,
  linkedUsersForDigest,
  markDigestSent,
  digestTextFor
} from './discord/router';
import { helpEmbed, wakeText, welcomeEmbed, glossaryEmbed } from './discord/formatter';
import { buildInviteUrl, missingPermissions, tokenMatches } from './util';
import { log } from './logger';
import { cacheStats, fetchRecentMatches, HenrikError } from './data/henrik';
import { demoFetch, isDemoId } from './data/demo';
import { summarize, buildAdvanced } from './analytics/lite';
import { buildCoachPlan } from './analytics/insights';
import { getAllOkf, getOkf, putOkf } from './okf/store';
import { okfFromClaim, okfFromCoachPlan, okfFromMatch, okfFromSummary } from './okf/emit';
import { getSnapshot, listSnapshots, saveSnapshot, hydrateSnapshotsFromDisk, DashboardSnapshot } from './dashboard/store';
import { renderDashboard } from './dashboard/renderer';
import { renderDashboardHtml, escapeHtml } from './dashboard/html';
import { buildDashboard, winRateLabel } from './dashboard/report';

let discordReady = false;
let httpServer: http.Server | null = null;
let discordClient: Client | null = null;

function securityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value, null, 2));
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function sendPng(res: ServerResponse, buffer: Buffer): void {
  securityHeaders(res);
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300' });
  res.end(buffer);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function indexPage(): string {
  const snapshots = listSnapshots();
  const rows = snapshots
    .map((s) => {
      const tokenQuery = config.dashboardTokens && s.shareToken ? `?k=${encodeURIComponent(s.shareToken)}` : '';
      return `<tr>
        <td><a href="/dashboard/${encodeURIComponent(s.riotId)}${tokenQuery}">${escapeHtml(s.riotId)}</a></td>
        <td>${s.report.summary.wins}W-${s.report.summary.losses}L${s.report.summary.draws ? `-${s.report.summary.draws}D` : ''}</td>
        <td>${escapeHtml(winRateLabel(s.report.summary))}</td>
        <td>${s.report.summary.kd}</td>
        <td>${s.report.advanced ? `${s.report.advanced.detailGames} detailed` : 'summary'}</td>
        <td>${escapeHtml(new Date(s.createdAt).toISOString().slice(0, 19).replace('T', ' '))}</td>
        <td><a href="/dashboard/${encodeURIComponent(s.riotId)}.png${tokenQuery}">PNG</a> · <a href="/okf/${encodeURIComponent(s.riotId)}">OKF</a></td>
      </tr>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Coach Pool</title><style>
body{margin:0;background:#0b141c;color:#f4f7fb;font-family:Inter,system-ui,sans-serif;padding:32px}
a{color:#ff4655;text-decoration:none}a:hover{text-decoration:underline}
h1{margin:0 0 6px;font-size:30px}p{color:#93a4b3;font-size:13px}
table{width:100%;border-collapse:collapse;margin-top:20px;background:#0f1c26;border:1px solid rgba(255,255,255,.08);border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:11px 12px;border-top:1px solid rgba(255,255,255,.07);font-size:13px}
th{font-size:10px;text-transform:uppercase;letter-spacing:.1em;color:#93a4b3;background:rgba(255,255,255,.025)}
.empty{padding:18px;color:#93a4b3}
</style></head><body>
<h1>Coach Pool</h1>
<p>Data-first Valorant analysis. Standard modes only. Draws stay draws.</p>
<p>Health: <a href="/healthz">/healthz</a> · OKF: <a href="/okf">/okf</a> · Generated dashboards are listed below.</p>
${
  snapshots.length
    ? `<table><thead><tr><th>Riot ID</th><th>Record</th><th>WR</th><th>K/D</th><th>Sample</th><th>Generated</th><th>Links</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<div class="empty">No dashboards generated yet this session. Open /dashboard/Name%23TAG and one is generated on demand, or link an account in Discord.</div>'
}
</body></html>`;
}

const dashboardInFlight = new Map<string, Promise<DashboardSnapshot>>();

/**
 * Generate a dashboard snapshot on demand. The in-memory store is empty after
 * every restart, so serving only pre-generated snapshots made /dashboard look
 * "empty" until someone happened to link the account in Discord first.
 */
async function generateSnapshot(riotId: string): Promise<DashboardSnapshot> {
  const key = riotId.trim().toLowerCase();
  const existing = dashboardInFlight.get(key);
  if (existing) return existing;
  const promise = (async (): Promise<DashboardSnapshot> => {
    const [name, tag] = riotId.split('#');
    if (!name?.trim() || !tag?.trim()) {
      throw new HenrikError('not_found', `Expected a Riot ID like Name#TAG, got "${riotId}".`);
    }
    const res = isDemoId(name, tag)
      ? demoFetch('DEMO#1234', 20)
      : await fetchRecentMatches(name.trim(), tag.trim(), 20, { detailLimit: config.detailMatches });
    const summary = summarize(res.matches);
    const advanced = buildAdvanced(res.matches);
    const plan = buildCoachPlan(summary, advanced);
    const report = buildDashboard(res, summary, advanced, plan);
    try {
      putOkf(res.riotId, [
        ...res.matches.map((m) => okfFromMatch(m, res)),
        okfFromSummary(res, summary, advanced),
        okfFromCoachPlan(res, plan),
        ...plan.insights.map((i) => okfFromClaim(res, i))
      ]);
    } catch (error) {
      console.warn('[okf] emit failed', error);
    }
    return saveSnapshot({ riotId: res.riotId, res, report, advanced, plan });
  })();
  dashboardInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    dashboardInFlight.delete(key);
  }
}

async function serveDashboard(pathname: string, res: ServerResponse, shareToken?: string | null): Promise<void> {
  let raw = pathname.replace(/^\/dashboard\/?/, '');
  const wantsPng = raw.toLowerCase().endsWith('.png');
  if (wantsPng) raw = raw.slice(0, -4);
  let riotId: string;
  try {
    riotId = decodeURIComponent(raw);
  } catch {
    sendText(res, 400, 'Invalid Riot ID encoding.');
    return;
  }
  if (!riotId) {
    sendHtml(res, 200, indexPage());
    return;
  }
  let snapshot = getSnapshot(riotId);
  if (!snapshot) {
    try {
      snapshot = await generateSnapshot(riotId);
    } catch (error) {
      const rateLimited = error instanceof HenrikError && error.code === 'rate_limit';
      const message =
        error instanceof HenrikError
          ? error.message
          : 'The data provider could not be reached right now. Try again in a moment.';
      sendHtml(
        res,
        rateLimited ? 429 : error instanceof HenrikError && error.code === 'not_found' ? 404 : 502,
        `<!doctype html><html><body style="font-family:system-ui;background:#0b141c;color:#f4f7fb;padding:32px">
      <h1>Could not load ${escapeHtml(riotId)}</h1>
      <p style="color:#93a4b3">${escapeHtml(message)}</p>
      <p style="color:#93a4b3">You can also tag the bot in Discord: <code>@Coach Pool my valo id is ${escapeHtml(
        riotId
      )}</code></p>
      <p><a style="color:#ff4655" href="/">All dashboards</a> · <a style="color:#ff4655" href="/dashboard/${encodeURIComponent(
        riotId
      )}">Retry</a></p></body></html>`
      );
      return;
    }
  }
  if (config.dashboardTokens && snapshot.shareToken && !tokenMatches(snapshot.shareToken, shareToken)) {
    sendHtml(
      res,
      403,
      `<!doctype html><html><body style="font-family:system-ui;background:#0b141c;color:#f4f7fb;padding:32px">
      <h1>Private dashboard</h1>
      <p style="color:#93a4b3">This dashboard needs its private link token. Open it via the link the bot sent you, or regenerate it in Discord.</p>
      <p><a style="color:#ff4655" href="/">All dashboards</a></p></body></html>`
    );
    return;
  }
  if (wantsPng) {
    try {
      const png = snapshot.png ?? (await renderDashboard(snapshot.res, snapshot.report));
      if (!snapshot.png) {
        snapshot.png = png;
        saveSnapshot({
          riotId: snapshot.riotId,
          res: snapshot.res,
          report: snapshot.report,
          advanced: snapshot.advanced,
          plan: snapshot.plan,
          html: snapshot.html,
          png
        });
      }
      sendPng(res, png);
    } catch (error) {
      console.error('[http] png render failed', error);
      sendJson(res, 500, { error: 'Could not render dashboard image.' });
    }
    return;
  }
  try {
    const html = snapshot.html ?? (await renderDashboardHtml(snapshot.res, snapshot.report));
    if (!snapshot.html) {
      snapshot.html = html;
      saveSnapshot({
        riotId: snapshot.riotId,
        res: snapshot.res,
        report: snapshot.report,
        advanced: snapshot.advanced,
        plan: snapshot.plan,
        html,
        png: snapshot.png
      });
    }
    sendHtml(res, 200, html);
  } catch (error) {
    console.error('[http] html render failed', error);
    sendJson(res, 500, { error: 'Could not render dashboard.' });
  }
}

function startHealthServer(): void {
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname === '/healthz') {
        sendJson(res, 200, {
          ok: true,
          ready: discordReady,
          uptimeSec: Math.round(process.uptime()),
          snapshots: listSnapshots().length,
          cache: cacheStats(),
          memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
        });
        return;
      }
      if (url.pathname === '/api/snapshots') {
        sendJson(
          res,
          200,
          listSnapshots().map((s) => ({
            riotId: s.riotId,
            games: s.report.summary.games,
            wins: s.report.summary.wins,
            losses: s.report.summary.losses,
            draws: s.report.summary.draws,
            winRate: s.report.summary.winRate,
            kd: s.report.summary.kd,
            detailGames: s.report.advanced?.detailGames ?? 0,
            generatedAt: new Date(s.createdAt).toISOString()
          }))
        );
        return;
      }
      if (url.pathname === '/okf' || url.pathname.startsWith('/okf/')) {
        const raw = url.pathname.replace(/^\/okf\/?/, '');
        if (!raw) {
          sendJson(res, 200, getAllOkf());
          return;
        }
        let riotId: string;
        try {
          riotId = decodeURIComponent(raw);
        } catch {
          sendJson(res, 400, { error: 'Invalid Riot ID encoding.' });
          return;
        }
        const data = getOkf(riotId);
        if (!data) {
          sendJson(res, 404, { error: 'No OKF records for that Riot ID yet.' });
          return;
        }
        sendJson(res, 200, data);
        return;
      }
      if (url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')) {
        await serveDashboard(url.pathname, res, url.searchParams.get('k'));
        return;
      }
      if (url.pathname === '/') {
        sendHtml(res, 200, indexPage());
        return;
      }
      sendText(res, 404, 'Not found. Try /healthz, /okf, or /dashboard/:riotId');
    } catch (error) {
      console.error('[http] error', error);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error.' });
      else res.end();
    }
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[http] port ${config.port} is already in use; health server disabled (Discord still runs)`);
    } else {
      console.error('[http] server error', error);
    }
  });

  server.listen(config.port, () => {
    console.log(`[http] listening on :${config.port} (+ /healthz, /dashboard/:riotId, /okf/:riotId)`);
  });
  httpServer = server;
}

function toDiscordPayload(payload: ReplyPayload | string): any {
  if (typeof payload === 'string') return { content: payload, allowedMentions: { parse: [] } };
  return {
    content: payload.content,
    embeds: payload.embeds,
    files: payload.files?.map((f) => new AttachmentBuilder(f.attachment, { name: f.name })),
    components: payload.components,
    allowedMentions: { parse: [] }
  };
}

function messageContext(msg: Message): ReplyContext {
  let placeholder: Message | null = null;
  return {
    guildId: msg.guildId ?? null,
    edit: async (payload) => {
      const discordPayload = toDiscordPayload(payload);
      if (placeholder) {
        await placeholder.edit(discordPayload);
      } else {
        placeholder = await msg.reply(discordPayload);
      }
    },
    send: async (payload) => {
      if (!('send' in msg.channel)) throw new Error('This channel cannot receive messages.');
      await msg.channel.send(toDiscordPayload(payload));
    }
  };
}

function interactionContext(interaction: Interaction): ReplyContext {
  return {
    guildId: interaction.guildId ?? null,
    edit: async (payload) => {
      if (!interaction.isRepliable()) throw new Error('Interaction is not repliable.');
      await interaction.editReply(toDiscordPayload(payload));
    },
    send: async (payload) => {
      if (!interaction.isRepliable()) throw new Error('Interaction is not repliable.');
      await interaction.followUp(toDiscordPayload(payload));
    }
  };
}

function slashCommands(): any[] {
  return [
    new SlashCommandBuilder().setName('help').setDescription('How to use Coach Pool'),
    new SlashCommandBuilder()
      .setName('link')
      .setDescription('Load your recent standard Valorant games')
      .addStringOption((o) =>
        o.setName('riot_id').setDescription('NAME#TAG, for example Player#1234 or DEMO#1234').setRequired(true)
      )
      .addIntegerOption((o) =>
        o.setName('matches').setDescription('Number of standard matches (1-100, default 20)').setMinValue(1).setMaxValue(100)
      )
      .addBooleanOption((o) => o.setName('analyse').setDescription('Also render the full dashboard and death maps')),
    new SlashCommandBuilder()
      .setName('analyse')
      .setDescription('Full analysis with dashboard and death maps')
      .addStringOption((o) => o.setName('riot_id').setDescription('NAME#TAG').setRequired(true))
      .addIntegerOption((o) =>
        o.setName('matches').setDescription('Number of standard matches (1-100, default 20)').setMinValue(1).setMaxValue(100)
      ),
    new SlashCommandBuilder()
      .setName('dashboard')
      .setDescription('Render the latest dashboard image')
      .addStringOption((o) => o.setName('riot_id').setDescription('Optional: load this account first')),
    new SlashCommandBuilder()
      .setName('heatmap')
      .setDescription('Render death maps from the loaded sample')
      .addStringOption((o) => o.setName('map').setDescription('Optional map name, for example Lotus')),
    new SlashCommandBuilder().setName('wake').setDescription('Wake the bot after idle sleep'),
    new SlashCommandBuilder()
      .setName('invite')
      .setDescription('Get the invite link for Coach Pool (minimum permissions)'),
    new SlashCommandBuilder()
      .setName('setup')
      .setDescription('Check bot configuration and channel permissions'),
    new SlashCommandBuilder().setName('glossary').setDescription('What the stats in your cards mean'),
    new SlashCommandBuilder()
      .setName('unlink')
      .setDescription('Forget your linked account and loaded sample on this bot')
  ].map((command) => command.toJSON());
}

async function registerSlashCommands(client: Client): Promise<void> {
  try {
    if (config.discordGuildId) {
      await client.application!.commands.set(slashCommands(), config.discordGuildId);
      console.log(`[slash] registered ${slashCommands().length} commands in guild ${config.discordGuildId}`);
    } else {
      await client.application!.commands.set(slashCommands());
      console.log(`[slash] registered ${slashCommands().length} global commands`);
    }
  } catch (error) {
    console.error('[slash] registration failed', error);
  }
}

async function notifyLogChannel(client: Client, text: string): Promise<void> {
  if (!config.logChannelId) return;
  try {
    const channel = await client.channels.fetch(config.logChannelId).catch(() => null);
    if (channel && 'send' in channel) await channel.send({ content: text.slice(0, 1500), allowedMentions: { parse: [] } });
  } catch {
    // logging must never crash the bot
  }
}

function setupReport(client: Client, guildId: string | null): string {
  const lines: string[] = ['Coach Pool setup check'];
  lines.push(`discord token: ${config.discordToken ? 'set' : 'MISSING'}`);
  lines.push(`client id: ${config.discordClientId ? 'set' : 'MISSING (invite links need it)'}`);
  lines.push(`henrik api key: ${config.henrikApiKey ? 'set (26 req/min cap)' : 'not set (24 req/min cap, smaller detail sample)'}`);
  lines.push(`gemini key: ${config.geminiApiKey ? 'set' : 'not set (deterministic cards only)'}`);
  lines.push(`persistence DATA_FILE: ${config.dataFile ? 'on' : 'off (in-memory only)'}`);
  lines.push(`dashboard tokens: ${config.dashboardTokens ? 'on' : 'off (public links)'}`);
  lines.push(`guild allowlist: ${config.allowedGuildIds.length ? `${config.allowedGuildIds.length} guild(s)` : 'all guilds'}`);
  lines.push(`snapshots this session: ${listSnapshots().length}`);
  const botId = client.user?.id;
  const checkChannel = (label: string, channel: any) => {
    if (!channel) {
      lines.push(`${label}: NOT FOUND or not visible to the bot`);
      return;
    }
    if (!botId || typeof channel.permissionsFor !== 'function') {
      lines.push(`${label}: found (${channel.name ?? 'unknown channel'})`);
      return;
    }
    const perms = channel.permissionsFor(botId);
    if (!perms) {
      lines.push(`${label}: found (${channel.name ?? 'unknown channel'}), permissions unavailable`);
      return;
    }
    const missing = missingPermissions(BigInt(perms.bitfield.toString()));
    lines.push(
      missing.length
        ? `${label}: found (${channel.name}), MISSING permissions: ${missing.join(', ')}`
        : `${label}: found (${channel.name}), all required permissions present`
    );
  };
  if (config.analysisChannelId) {
    checkChannel('analysis channel', client.channels.cache.get(config.analysisChannelId) ?? null);
  } else {
    lines.push('analysis channel: not configured (bot replies in-channel instead)');
  }
  if (guildId) {
    const guild = client.guilds.cache.get(guildId);
    if (guild && !config.analysisChannelId) {
      const me = guild.members.me;
      const ch = guild.channels.cache.find(
        (c: any) => c?.isTextBased?.() && me && c.permissionsFor(me)?.has?.('ViewChannel')
      );
      checkChannel('this server sample channel', ch ?? null);
    }
  }
  return lines.join('\n');
}

function attachHandlers(client: Client): void {
  client.once(Events.ClientReady, async (ready) => {
    discordReady = true;
    console.log(`[discord] logged in as ${ready.user.tag}`);
    console.log(`[discord] member of ${ready.guilds.cache.size} server(s)`);
    ready.user.setPresence({
      activities: [{ name: 'the data, not the vibes', type: ActivityType.Watching }],
      status: 'online'
    });
    if (config.analysisChannelId) {
      const channel = ready.channels.cache.get(config.analysisChannelId);
      console.log(
        `[config] analysis channel ${config.analysisChannelId}: ${channel ? `found (${(channel as any).name})` : 'NOT VISIBLE'}`
      );
      if (channel && typeof (channel as any).permissionsFor === 'function') {
        const perms = (channel as any).permissionsFor(ready.user.id);
        if (perms) {
          const missing = missingPermissions(BigInt(perms.bitfield.toString()));
          if (missing.length) {
            console.warn(`[config] analysis channel missing permissions: ${missing.join(', ')}`);
          }
        }
      }
    }
    await registerSlashCommands(ready);
  });

  client.on(Events.Error, (error) => console.error('[discord] error', error));

  client.on(Events.GuildCreate, async (guild) => {
    try {
      log('info', 'joined guild', { guild: guild.name, id: guild.id });
      try {
        await client.application!.commands.set(slashCommands(), guild.id);
      } catch {
        // global commands still apply; guild registration is a nice-to-have
      }
      const me = guild.members.me;
      const channel =
        (guild.systemChannel && me && guild.systemChannel.permissionsFor(me)?.has('SendMessages')
          ? guild.systemChannel
          : null) ??
        guild.channels.cache.find(
          (c: any) =>
            c?.isTextBased?.() &&
            me &&
            c.permissionsFor(me)?.has?.('ViewChannel') &&
            c.permissionsFor(me)?.has?.('SendMessages') &&
            c.permissionsFor(me)?.has?.('EmbedLinks')
        );
      if (channel && 'send' in channel) {
        const invite = config.discordClientId ? buildInviteUrl(config.discordClientId, guild.id) : null;
        await channel.send({ embeds: [welcomeEmbed(invite)], allowedMentions: { parse: [] } }).catch(() => undefined);
      }
    } catch (error) {
      console.warn('[guild] welcome failed', error);
    }
  });

  const digestTimer = setInterval(async () => {
    try {
      for (const due of linkedUsersForDigest()) {
        const text = digestTextFor(due.userId);
        if (!text) continue;
        const user = await client.users.fetch(due.userId).catch(() => null);
        if (!user) continue;
        await user.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => undefined);
        markDigestSent(due.userId);
      }
    } catch (error) {
      console.warn('[digest] sweep failed', error);
    }
  }, 60 * 60 * 1000);
  digestTimer.unref?.();

  const seen = new Set<string>();
  const startedAt = Date.now();
  client.on(Events.MessageCreate, async (msg) => {
    if (seen.has(msg.id)) return;
    seen.add(msg.id);
    if (seen.size > 800) {
      const first = seen.values().next().value as string | undefined;
      if (first) seen.delete(first);
    }
    if (msg.createdTimestamp < startedAt - 5000) return;
    if (!shouldRespondMessage(msg, client)) return;

    const typing = setInterval(() => {
      if ('sendTyping' in msg.channel) void msg.channel.sendTyping().catch(() => {});
    }, 8000);
    void msg.channel.sendTyping().catch(() => {});
    try {
      await handleText(msg.author.id, msg.content, messageContext(msg), client);
    } catch (error) {
      console.error('[message] error', error);
      void notifyLogChannel(client, `message handler error: ${String((error as any)?.message ?? error).slice(0, 300)}`);
      try {
        await msg.reply({ content: 'Something broke on my side. Try again.', allowedMentions: { parse: [] } });
      } catch {}
    } finally {
      clearInterval(typing);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (interaction.isButton()) {
      try {
        const userId = interaction.user.id;
        if (interaction.customId === 'cp:link') {
          const modal = new ModalBuilder().setCustomId('cp:link-modal').setTitle('Link your Valorant account');
          const input = new TextInputBuilder()
            .setCustomId('riot_id')
            .setLabel('Riot ID')
            .setPlaceholder('Wick#aim or DEMO#1234')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);
          modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
          await interaction.showModal(modal);
          return;
        }
        if (interaction.customId === 'cp:demo') {
          await interaction.deferReply({ ephemeral: true });
          const ctx = interactionContext(interaction);
          await handleText(userId, 'analyse DEMO#1234 last 20', ctx, client);
          return;
        }
        const contentByButton: Record<string, string> = {
          'cp:heatmap': 'show heatmap',
          'cp:dashboard': 'dashboard',
          'cp:why': 'why?',
          'cp:next': 'next check',
          'cp:matches': 'last 10 matches'
        };
        const content = contentByButton[interaction.customId];
        if (content) {
          await interaction.deferReply({ ephemeral: true });
          const ctx = interactionContext(interaction);
          await handleText(userId, content, ctx, client);
          return;
        }
      } catch (error) {
        console.error('[button] error', error);
        try {
          if (interaction.deferred || interaction.replied) await interaction.editReply('Something broke. Try again.');
          else await interaction.reply({ content: 'Something broke. Try again.', ephemeral: true });
        } catch {}
      }
      return;
    }
    if (interaction.isModalSubmit() && interaction.customId === 'cp:link-modal') {
      try {
        await interaction.deferReply({ ephemeral: true });
        const value = interaction.fields.getTextInputValue('riot_id').trim();
        const ctx = interactionContext(interaction);
        await handleText(interaction.user.id, `my valo id is ${value}`, ctx, client);
      } catch (error) {
        console.error('[modal] error', error);
        try {
          if (interaction.deferred || interaction.replied) await interaction.editReply('Something broke. Try again.');
          else await interaction.reply({ content: 'Something broke. Try again.', ephemeral: true });
        } catch {}
      }
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    try {
      await interaction.deferReply();
      const ctx = interactionContext(interaction);
      const userId = interaction.user.id;
      if (interaction.commandName === 'help') {
        await ctx.edit({ embeds: [helpEmbed()] });
        return;
      }
      if (interaction.commandName === 'wake') {
        await ctx.edit(wakeText());
        return;
      }
      if (interaction.commandName === 'link') {
        const riotId = interaction.options.getString('riot_id', true);
        const matches = interaction.options.getInteger('matches') ?? 20;
        const analyse = interaction.options.getBoolean('analyse') ?? false;
        await handleText(
          userId,
          `my valo id is ${riotId} last ${matches}${analyse ? ' analyse' : ''}`,
          ctx,
          client
        );
        return;
      }
      if (interaction.commandName === 'analyse') {
        const riotId = interaction.options.getString('riot_id', true);
        const matches = interaction.options.getInteger('matches') ?? 20;
        await handleText(userId, `analyse ${riotId} last ${matches}`, ctx, client);
        return;
      }
      if (interaction.commandName === 'dashboard') {
        const riotId = interaction.options.getString('riot_id');
        if (riotId) await handleText(userId, `analyse ${riotId} last 20`, ctx, client);
        else await handleText(userId, 'dashboard', ctx, client);
        return;
      }
      if (interaction.commandName === 'heatmap') {
        const map = interaction.options.getString('map');
        await handleText(userId, map ? `show heatmap ${map}` : 'show heatmap', ctx, client);
        return;
      }
      if (interaction.commandName === 'invite') {
        const clientId = config.discordClientId || client.user?.id || '';
        if (!clientId) {
          await ctx.edit('invite link needs DISCORD_CLIENT_ID set on the bot host first.');
          return;
        }
        const url = buildInviteUrl(clientId, interaction.guildId ?? undefined);
        await ctx.edit(
          `invite Coach Pool (minimum permissions, no Administrator):\n${url}\n\npick the server, approve the permissions, then tag me there with your Riot ID.`
        );
        return;
      }
      if (interaction.commandName === 'setup') {
        await ctx.edit(`\`\`\`\n${setupReport(client, interaction.guildId ?? null)}\n\`\`\``);
        return;
      }
      if (interaction.commandName === 'glossary') {
        await ctx.edit({ embeds: [glossaryEmbed()] });
        return;
      }
      if (interaction.commandName === 'unlink') {
        clearUserState(userId);
        await ctx.edit('done, forgotten. your link and sample are cleared on this bot. use /link anytime to start over.');
        return;
      }
      await ctx.edit('Unknown command.');
    } catch (error) {
      console.error('[interaction] error', error);
      try {
        if (interaction.deferred || interaction.replied) await interaction.editReply('Something broke. Try again.');
        else await interaction.reply({ content: 'Something broke. Try again.', ephemeral: true });
      } catch {}
    }
  });
}

function makeClient(withMessageContent: boolean): Client {
  return new Client({
    intents: withMessageContent
      ? [
          GatewayIntentBits.Guilds,
          GatewayIntentBits.GuildMessages,
          GatewayIntentBits.MessageContent,
          GatewayIntentBits.DirectMessages
        ]
      : [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages],
    partials: withMessageContent ? [Partials.Channel] : [Partials.Channel]
  });
}

async function loginClient(): Promise<Client> {
  const withContent = makeClient(true);
  attachHandlers(withContent);
  try {
    await withContent.login(config.discordToken);
    return withContent;
  } catch (error: any) {
    const message = String(error?.message ?? error);
    if (message.includes('disallowed intents') || String(error?.code) === 'DisallowedIntents') {
      console.error(
        '[fatal] MESSAGE CONTENT INTENT is disabled for this Discord app. Enable it in the developer portal to use text commands.'
      );
      console.error('[fallback] Starting without MessageContent. Slash commands still work; text mentions will not.');
      try {
        withContent.destroy();
      } catch {}
      const fallback = makeClient(false);
      attachHandlers(fallback);
      await fallback.login(config.discordToken);
      return fallback;
    }
    throw error;
  }
}

async function shutdown(signal: string): Promise<void> {
  log('info', 'shutdown received', { signal });
  discordReady = false;
  if (discordClient) {
    try {
      discordClient.destroy();
    } catch {}
  }
  if (httpServer) {
    await new Promise<void>((resolve) => {
      const server = httpServer!;
      if (typeof (server as any).closeAllConnections === 'function') (server as any).closeAllConnections();
      server.close(() => resolve());
      setTimeout(resolve, 3000);
    });
  }
  process.exit(0);
}

async function main(): Promise<void> {
  assertDiscordConfig();
  for (const warning of configWarnings()) console.warn(`[config] ${warning}`);
  if (config.dataFile) {
    const snaps = hydrateSnapshotsFromDisk();
    const links = hydrateLinksFromDisk();
    log('info', 'persistence hydrated', { file: config.dataFile, snapshots: snaps, links });
  }
  startHealthServer();
  const client = await loginClient();
  discordClient = client;
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[fatal]', error);
  process.exit(1);
});

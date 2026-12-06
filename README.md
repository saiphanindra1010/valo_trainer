# Coach Pool: Valorant Discord Analyst

A data-first Valorant coaching bot for Discord. It pulls real match data from
the HenrikDev v4 API, reconciles every derived number against the provider's
official aggregates before publishing, and only then phrases coaching. All
statistics are computed deterministically in TypeScript. The LLM (when a
Gemini key is configured) rewrites precomputed facts into natural chat; it
never calculates, estimates, or invents a number.

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard-wick.png" alt="Coach Pool performance report for Wick#aim showing K/D, ACS, ADR, map win rates, round shape, and the primary coaching focus" width="880">
</p>

<p align="center">
  <sub><b>Performance report</b> for a real verified sample (Wick#aim, 20 standard games): exact stat cards, per-map win rates, and one evidence-ranked focus.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/discord-analysis.png" alt="Discord chat: a user tags Coach Pool to analyse DEMO#1234, the bot replies with summary and coach embeds plus action buttons, then sends the Lotus death map image attachment" width="780">
</p>

<p align="center">
  <sub><b>In Discord:</b> one tagged command returns the summary card, the ranked coach fix with buttons, and the actual death-map image as a follow-up attachment.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/deathzones-abyss.png" alt="Abyss death zones heatmap: death markers on the official minimap with callout counts, deaths-by-area ranking, and killed-by weapon breakdown" width="49%">
  <img src="docs/screenshots/dashboard-saber.png" alt="Coach Pool performance report for Saber#Gold showing a different primary focus and different secondary checks" width="49%">
</p>

<p align="center">
  <sub><b>Death zones</b> on the official minimap (left) and a second player's report (right). Note the secondary checks differ per player: economy and reset discipline instead of the same trade advice repeated.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/discord-nextcheck.png" alt="Discord chat: a user asks for the next check and the bot replies with a different-family insight embed about a weak map" width="640">
</p>

<p align="center">
  <sub><b>Next check:</b> secondary insights come from different families (here, a map leak) rather than repeating the main fix. Discord shots are rendered from the bot's real embed output on demo data.</sub>
</p>

<p align="center">
  <sub>Screenshots from live verification runs (Dec 2026). Numbers move as players play more games; the layout and metrics are the shipped ones.</sub>
</p>

## Table of contents

- [Screenshots](#screenshots)
- [Behaviour contract](#behaviour-contract)
- [Architecture](#architecture)
- [Data pipeline](#data-pipeline)
- [Accuracy invariants](#accuracy-invariants)
- [Metrics reference](#metrics-reference)
- [Coaching engine](#coaching-engine)
- [Commands and HTTP API](#commands-and-http-api)
- [Configuration](#configuration)
- [Setup and deployment](#setup-and-deployment)
- [Verification](#verification)
- [Repository layout](#repository-layout)
- [Limitations](#limitations)

## Behaviour contract

Enforced in code (`src/discord/router.ts`) and covered by tests
(`test/discord.test.js`):

1. **Tag-only in guild channels.** Plain messages are ignored, including in
   `ANALYSIS_CHANNEL_ID`. That variable is a post destination, not a reply
   trigger. Guild replies require a bot mention or a reply to the bot. DMs and
   slash commands always work.
2. **No unsolicited statistics.** A casual tagged message gets a short reply.
   Summary and coach cards are sent only on explicit stats/coaching requests.
3. **Linked accounts persist in memory.** After linking, an expired sample
   refreshes automatically from the provider instead of asking for the Riot ID
   again.
4. **Forgiving Riot ID parsing.** Filler words are stripped, so
   `its Wick#aim try`, `try Wick#aim`, and `here is Wick#aim` all resolve to
   the same account.
5. **Natural chat voice.** AI replies are short, casual Discord messages with
   exact numbers woven in. The model may only state match counts that appear
   in verified context, and with no sample loaded it mentions no counts.

## Architecture

```
Discord / HTTP client
        |
        v
src/index.ts ................ process entry: Discord gateway + HTTP server
src/discord/router.ts ....... intent routing, link state, reply policy
src/discord/formatter.ts .... Discord embeds (summary, coach, help)
        |
        v
src/data/henrik.ts .......... Henrik stored-matches + v4 detail fetching,
                              rate limiter, strict parser, invariants
src/data/valorantApi.ts ..... maps/callouts, agents+roles, weapons, tiers
src/data/demo.ts ............ deterministic offline sample generator
        |
        v
src/analytics/lite.ts ....... PlayerSummary + AdvancedStats aggregation
src/analytics/insights.ts ... evidence-ranked insights, coach plan
        |
        +--> src/dashboard/html.ts .... full HTML report (with heatmaps)
        +--> src/dashboard/renderer.ts  PNG coach card (SVG via sharp)
        +--> src/map/renderer.ts ..... per-map death heatmaps
        +--> src/okf/emit.ts ......... vendor-neutral OKF JSON records
        +--> src/ai/gemini.ts ........ natural-language phrasing only
```

Everything is in-memory by design: no database. Link state, snapshots, caches,
and OKF records reset on restart. Dashboards regenerate on demand (see HTTP
API), so a restart never serves an empty page.

## Data pipeline

1. **List pull.** `GET /valorant/v1/stored-matches/{affinity}/{name}/{tag}`
   pages through affinities (`ap, eu, na, kr, latam, br`) until the requested
   number of standard matches is collected or the provider total is covered.
   Short pages do not stop paging early.
2. **Filtering.** Only Competitive and Unrated survive (`src/data/modes.ts`).
   Deathmatch, Swiftplay, custom modes, and remakes are excluded and counted
   in `FetchResult.excluded` before any metric runs.
3. **Outcome parsing.** Round scores are compared before any `has_won` flag,
   so object-shaped draws cannot become losses. Draws are `won: null`.
4. **Detail enrichment.** Up to `DETAIL_MATCHES` matches are fetched from
   `GET /valorant/v4/match/{affinity}/{id}` with 3 concurrent workers behind
   a token-bucket limiter that stays under the provider ceiling
   (26 req/min with a key, 24 without; provider `x-ratelimit-*` headers clamp
   the bucket). Map metadata and agent role are resolved from valorant-api.
5. **Strict parsing.** `parseV4Match` filters self/team-kill rows out of
   kills and deaths, drops surrender placeholder rounds, reconciles
   round-feed K/D/A and deaths (including counted self/environment deaths,
   tracked separately in `selfDeaths`) against official aggregates, and
   throws on any mismatch. Rejected detail is discarded; the summary stands.
6. **Aggregation.** `summarize` (exact totals, splits, streaks) and
   `buildAdvanced` (round-level stats) feed the insight engine.

## Accuracy invariants

Verified on every pull, in tests, and by `scripts/verify-live.js`:

- Win rate is `wins / (wins + losses)`. Draws and unknowns never count as
  losses. Zero decided games yields `null` ("no decided games"), never
  `0%` or `null%`.
- Official v4 aggregates are canonical for K/D/A, combat score, and damage.
  Derived per-round kills, deaths, assists, and round wins must sum exactly
  to those totals, or the detail is rejected.
- Counted self/environment deaths count toward survival, KAST, and trade
  denominators, but never appear as enemy-death heatmap markers.
- Round scores are always displayed from the player's team perspective
  (`scoreFromTeam` in `src/dashboard/report.ts`).
- Rank comes from the newest match, resolved through valorant-api's live
  competitive-tier set (no local rank table).
- No per-death headshot metric exists: v4 exposes hit distribution only, and
  every insight respects that boundary.

## Metrics reference

All metrics use only Competitive/Unrated, draws excluded from win rate.

| Metric | Definition | Source |
|---|---|---|
| Win rate | wins / (wins + losses) | stored matches |
| K/D, KDA | kills/deaths, (kills+assists)/deaths | official aggregates |
| ACS | total combat score / total rounds | official aggregates |
| ADR | official damage dealt / detailed rounds | v4 detail |
| HS hit rate | headshot hits / all recorded hits | v4 hit distribution |
| Damage per kill | damage dealt / kills | detail sample |
| Damage ratio | damage dealt / damage received | detail sample |
| KAST | rounds with kill, assist, survival, or traded death | round feed |
| Survival | rounds with zero deaths / detailed rounds | round feed |
| Opening duels | first bloods vs first deaths; round win% after each | kill feed |
| Trades | death avenged by a teammate kill within `TRADE_WINDOW_MS` | kill feed |
| Team trades | same, for the whole team and for teammates only | kill feed |
| Support range | living teammate within `SUPPORT_RADIUS` world units at the kill snapshot | `player_locations` |
| Isolated deaths | deaths with no living teammate in support range | snapshots |
| Kill-then-die | rounds with a kill and a death in the same round | round feed |
| Late deaths | deaths after 60s in the round | kill timestamps |
| Post-plant deaths | deaths after `plant.round_time_in_ms` | plant data |
| Ahead deaths | deaths while teammates alive > enemies alive | snapshots |
| Weapon classes | kill shares: rifle / Operator / pistol / ability / other | kill weapons |
| Ability casts | aggregate casts per detailed round (no per-round timing in v4) | player aggregate |
| Lobby percentile | player's K/D and ACS rank vs the other 9 in each match | lobby stats |
| Form trend | K/D in newest half vs older half of detailed matches | detail sample |
| Economy | pistol/eco/force/full round records by team loadout | round economy |
| Clutches / aces | derived 1vX wins (last alive, survived) / 5+ kill rounds | kill feed |

Kill-feed snapshots contain alive players only (the victim is excluded), so
no view-angle metric is computed. Positions are snapshot-based, never
continuous tracking.

## Coaching engine

`src/analytics/insights.ts` produces evidence-ranked insights with exact
numbers, labelled inference, one drill, and one measurable metric each.

- **Evidence scoring** combines effect size, sample size, and consistency.
  Minimum sample gates apply per insight (for example 8+ opening duels,
  12+ supported deaths, 8+ eco/force rounds).
- **Family caps** prevent tunnel vision: entry, trades, team trades, and
  timing count as one "spacing" family. A coach card shows at most one
  spacing insight; secondary checks come from other families (economy,
  positioning, map, aim, survivability).
- **Role awareness:** opening-duel expectations adjust for the player's main
  agent role (Duelist vs Sentinel/Controller), resolved from valorant-api.
- **Lobby normalization:** percentiles against the other nine players in the
  same matches separate personal leaks from lobby-wide patterns.
- **VOD references:** timing and positioning evidence cites concrete
  `Map round Xs` death examples.
- **Balance:** when no leak clears the bar, the coach says so and recommends
  holding the pool steady instead of inventing a problem.

Insight families: spacing (entry/trade/team/timing), economy (full-buy,
eco-leak, pistol), side, map, agent, positioning (callout, reset),
survivability, aim, strength, sample.

## Commands and HTTP API

Discord (mention, reply, or DM):

| Input | Result |
|---|---|
| `my valo id is Name#TAG` | link + pull sample |
| `analyse Name#TAG last 20` | summary card + coach card (+ heatmaps) |
| `what am i doing wrong?` / `coach me` | primary focus card |
| `why?` | follow-up in chat voice |
| `compare Name#TAG vs Name2#TAG2` | side-by-side stat embed for two players |
| `next check` | secondary insights from other families |
| `set matches 50` | per-user default pull size |
| `ai off` / `ai on` | toggle natural-language phrasing |
| `digest on` / `digest off` | opt-in weekly DM check-in (off by default) |
| `glossary` | plain-English metric definitions |
| `unlink` | delete linked account, sample, and settings held by the bot |
| `show heatmap [Map]` | per-map death heatmaps |
| `dashboard` | PNG coach card |
| `last 10 matches` | match list |
| `DEMO#1234` | deterministic synthetic sample (offline) |

Coach cards carry buttons (heatmap, dashboard, next check, why, last
matches); first-run replies carry a link button that opens a Riot ID modal.

Slash commands: `/link`, `/analyse`, `/dashboard`, `/heatmap`, `/wake`,
`/invite`, `/setup`, `/glossary`, `/unlink`.

## Installation

Fastest path for a server owner:

1. Create the Discord application and bot (see Setup below).
2. Invite with minimum permissions via `/invite` in any server the bot is
   already in, or build the URL directly:
   `https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=2147601408&scope=bot%20applications.commands`
   (permissions are View Channel, Send Messages, Embed Links, Attach Files,
   Read Message History, and Use Application Commands; never Administrator).
3. The bot posts a welcome embed on joining a server and registers slash
   commands for that guild immediately.
4. Run `/setup` in Discord to verify token, client ID, API keys, channel
   permissions, persistence, and token settings. The same checks run at
   startup and log warnings for missing channel permissions.

Local installers:

```bash
bash scripts/setup.sh        # interactive .env creation (mode 600)
docker compose up -d --build # or: npm install && npm run build && npm start
```

Optional persistence (`DATA_FILE`) stores linked accounts and dashboard
snapshots in one JSON file (atomic write via temp file and rename), plus a
sibling `<file>.details/` directory caching provider match detail across
restarts. With the compose file, set `DATA_FILE=/data/coach-pool.json` to use
the mounted volume. Leave it empty for fully in-memory operation.

Privacy and scale controls (all env-driven, off by default):

- `DASHBOARD_TOKENS=1` requires the per-snapshot share token (`?k=...`) on
  `/dashboard` pages; Discord-sent links carry it automatically.
- `ALLOWED_GUILD_IDS=id1,id2` restricts the instance to listed guilds (DMs
  always allowed).
- `GUILD_PULL_LIMIT_PER_HOUR` caps data pulls per guild per rolling hour.
- `LOG_CHANNEL_ID` receives owner error notifications;
  `LOG_FORMAT=json` switches to structured one-line logs.
- Weekly digests are per-user opt-in (`digest on`) and only send when a
  sample is already loaded; the bot never pulls data just to send one.

HTTP (`src/index.ts`):

| Route | Behaviour |
|---|---|
| `GET /healthz` | readiness, uptime, cache sizes |
| `GET /` | index of generated dashboards this session |
| `GET /dashboard/:riotId` | HTML report; generates on demand, then cached |
| `GET /dashboard/:riotId.png` | PNG coach card, same generation path |
| `GET /okf/:riotId` | OKF records, also generated on demand |

First dashboard generation for a real account takes up to a minute (20 detail
pulls plus heatmap rendering). Subsequent hits serve the cached snapshot.

## Configuration

See `.env.example` for the full list. Defaults are tuned for the provider
ceiling; every knob is environment-driven.

| Variable | Default | Meaning |
|---|---|---|
| `DISCORD_TOKEN` | required | bot token |
| `DISCORD_CLIENT_ID` | required | application id |
| `DISCORD_GUILD_ID` | empty | instant guild slash registration |
| `ANALYSIS_CHANNEL_ID` | empty | optional post destination only |
| `HENRIK_API_KEY` | empty | raises provider budget; local cap 26/min (24 without) |
| `GEMINI_API_KEY` | empty | optional phrasing model key |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | phrasing model (fallback chain in code) |
| `PUBLIC_BASE_URL` | empty | public URL for dashboard/OKF links |
| `PORT` | `3000` | HTTP port |
| `DETAIL_MATCHES` | 20 with key, else 10 | v4 detail matches per pull (max 20) |
| `MAX_MATCHES` | 100 | max standard matches per analysis |
| `REQUEST_TIMEOUT_MS` | 20000 | per-request timeout |
| `LIST_CACHE_TTL_MS` | 600000 | stored-match list cache |
| `SUPPORT_RADIUS` | 1500 | world units for support-range spacing |
| `TRADE_WINDOW_MS` | 5000 | trade window after a death |
| `DATA_FILE` | empty | opt-in JSON persistence for links, snapshots, detail cache |
| `DASHBOARD_TOKENS` | off | require per-dashboard share tokens on HTTP pages |
| `ALLOWED_GUILD_IDS` | empty | guild allowlist for public installs |
| `GUILD_PULL_LIMIT_PER_HOUR` | 60 | per-guild pull budget (0 disables) |
| `LOG_CHANNEL_ID` | empty | owner error notification channel |
| `LOG_FORMAT` | text | set `json` for structured logs |

## Setup and deployment

Local:

```bash
npm install
npm run build
npm start
```

Docker (multi-stage, distroless-style runtime layer):

```bash
docker build -t coach-pool .
docker run --env-file .env -p 3000:3000 coach-pool
```

Render: push to GitHub, create a Blueprint from `render.yaml` (Docker
runtime, `/healthz` health check), set the env vars, and invite the bot with
the `bot` and `applications.commands` scopes.

Discord setup: create the application, reset the bot token, enable the
Message Content Intent, and copy the application ID into the env file.

## Verification

```bash
npm test                                # build + node:test (36 tests)
npm run verify:demo                     # offline invariants on synthetic data
npm run verify:live                     # Wick#aim, 20 matches, real v4 data
npm run verify:live -- Name#TAG 20      # any account
npm run render -- Wick#aim 20           # dashboard/heatmaps/OKF bundle
```

`verify:live` pulls through the exact production pipeline and asserts:
standard modes only, official death/win/KDA reconciliation, draw handling,
side accounting, trade and support totals, team-first-flag sums, plant
times, lobby percentile ranges, and full detail coverage. It prints the
record, round shape, team context, and per-match lines, exiting nonzero on
any failed invariant.

Example passing run (Dec 2026, `Wick#aim`): 20/20 detail, 12W-7L-1D, 63% WR
(draws excluded), K/D 1.13, ACS 212, ADR 140, KAST 74%, survival 33%, team
trade rate 19%, supported-death trade rate 36%. Numbers move as new games
are played; the invariants do not.

## Repository layout

```
src/
  index.ts               Discord gateway + HTTP server + slash commands
  config.ts              env configuration and validation
  discord/
    router.ts            intents, link state, reply policy, handlers
    formatter.ts         embeds (summary, coach, help)
  data/
    henrik.ts            provider client, limiter, parser, invariants
    valorantApi.ts       maps, agents/roles, weapons, competitive tiers
    demo.ts              deterministic synthetic data (DEMO#1234)
    modes.ts             queue classification
    types.ts             shared data types
    mapTypes.ts          map metadata types
  analytics/
    lite.ts              summary + advanced aggregation
    insights.ts          insight rules, scoring, coach plan
    types.ts             analytics types and empty-state factories
  dashboard/
    report.ts            report model, map reports, score perspective
    html.ts              HTML dashboard renderer
    renderer.ts          PNG coach card renderer (SVG + sharp)
    store.ts             in-memory snapshot store (24h TTL)
  map/renderer.ts        death heatmaps on official minimaps
  ai/
    prompt.ts            chat voice and accuracy prompt
    gemini.ts            context builder + model fallback chain
  okf/
    types.ts, emit.ts, store.ts   OKF records and in-memory store
scripts/
  verify-live.js         live/demo invariant harness
  render.js              offline/live render bundle
test/
  parser.test.js         fixture-backed parser and invariant tests
  analytics.test.js      win-rate, dashboard, context, and insight tests
  maps.test.js           callout labels and minimap projection tests
  discord.test.js        tag gating, ID parsing, link refresh tests
  fixtures/              captured v4 provider responses for regression tests
  helpers.js             fixture loaders and synthetic match builders
docs/
  screenshots/           README screenshots (regenerate with npm run render)
```

Generated artifacts (`renders/`, `dashboard-*.html`, `heatmap-*.png`) are
gitignored and regenerated on demand. Test fixtures are captured provider
responses; they are the regression baseline and are intentionally committed.

## Limitations

- Data quality is bounded by the HenrikDev v4 responses. Older matches may
  lack v4 detail and appear as summary-only, clearly labelled.
- Positions are kill-moment snapshots of alive players. There is no
  continuous tracking, no victim snapshot, and therefore no view-angle or
  movement-path metric.
- Per-round ability cast timing is null in v4 fixtures; ability use is an
  aggregate rate only.
- v4 exposes hit distribution, not per-death headshots, first-bullet
  accuracy, reaction time, comms, or intent (including "baiting"). The coach
  reports measurable spacing and trade outcomes and labels interpretation as
  inference.
- Provider rate limits can truncate detail enrichment; the summary remains
  complete and the response notes the coverage.
- All state is in-memory. Restarts clear links, snapshots, and caches;
  dashboards regenerate on demand and linked Discord users simply re-link.

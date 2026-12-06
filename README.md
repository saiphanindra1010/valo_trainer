# Coach Pool — Valorant Discord Analyst

Data-first Valorant coach for Discord. It pulls real Henrik v4 match data,
verifies every number against the provider's official aggregates, and only
then phrases coaching. The LLM never computes stats.

## Behaviour rules (enforced in code, covered by tests)

- **Tag-only in guilds.** Plain channel messages are ignored — including in
  `ANALYSIS_CHANNEL_ID`, which is only a destination for analysis posts, not
  an auto-reply trigger. The bot replies in guilds only when mentioned or
  replied to. DMs and slash commands work too.
- **No unsolicited stats.** A tagged casual message ("hello") gets a short
  reply, never a stat dump. Summary/coach cards are sent only when the user
  actually asks for stats or coaching.
- **Linked accounts persist.** After `/link` or `my valo id is Name#TAG`, the
  Riot ID is kept in memory; when the cached sample expires it refreshes
  automatically instead of asking for the Riot ID again.
- **Forgiving ID parsing.** Filler words around the ID are stripped, so
  `its Wick#aim try`, `try Wick#aim`, `here is Wick#aim` all resolve correctly.
- **Natural chat voice.** AI replies are written like a person in Discord
  (short, casual, no report labels like "Evidence:/Inference:"), with exact
  numbers woven in. The model may only state match counts that appear in the
  verified context; with no sample loaded it mentions no counts at all.

## Accuracy contract

- Only **Competitive and Unrated** count. Deathmatch, Swiftplay, custom
  modes and remakes are excluded before any metric is computed.
- **Draws stay draws** (`won: null`), excluded from win rate. No decided
  games ⇒ win rate is `null` ("no decided games"), never `0%` or `null%`.
- Official v4 player aggregates are canonical for K/D/A, score and damage.
  Parsed round detail must reconcile exactly (kills, deaths, assists, round
  wins) or the detail is dropped and the summary kept.
- **Counted self/environment deaths** (Riot includes them in official deaths)
  are tracked separately from enemy deaths: they count for survival/KAST/trade
  denominators but never become "killed by enemy" heatmap markers.
- No invented per-death headshot metric — v4 exposes hit distribution only.
- Minimum-correctness checks run on every pull (`npm run verify:live`).

## Team context (not just your stats)

The v4 kill feed includes a position snapshot (`player_locations`) at every
kill. From those snapshots the parser derives, per death:

- living teammates/enemies, nearest living teammate (name, agent, distance,
  callout) and how many teammates were inside **support range**
  (`SUPPORT_RADIUS`, default 1500 world units ≈ one swing/trade distance)
- whether the death was traded within `TRADE_WINDOW_MS` (default 5s)

Aggregated, this separates three different problems that used to be blamed on
the player alone:

1. **Isolated deaths** — you died with nobody close enough to trade.
2. **Supported but untraded deaths** — a teammate was in range but the killer
   survived: a team spacing/swing-timing leak.
3. **Your nearby teammate deaths** — deaths you were positioned to trade, and
   whether you did.

The coach insights use the team numbers first: if the whole team's trade rate
is low, the advice is about group timing, not "you are rushing". Positions are
kill-feed snapshots only — there is no continuous tracking in the provider data,
and the bot says so instead of guessing intent (e.g. it reports "teammate was
in support range but did not trade", never "your teammate baited you").

Map art, callouts, agents and weapons come from **valorant-api.com**
(top-down `displayIcon` minimaps, official transforms, combined
super-region + region callout labels like "A Site" / "Mid Window"). Rank names
are resolved from valorant-api's live competitive-tier set, not a local table.

## Holistic analysis (not just trades)

Insights are ranked by evidence strength (effect × sample × consistency
across games) and **family-capped**: entry/trade/team/timing all count as one
"spacing" family, so a coach card shows at most one spacing insight plus
checks from different families (economy, positioning, map, aim…). The primary
fix is the strongest proven leak for *that* player — verified live on both
`Wick#aim` and `Saber#Gold`, whose cards now surface different secondary leaks
(eco/force rounds, kill-then-die resets).

Dimensions measured from v4 detail:

- **Aim/impact:** damage per kill, dealt/received ratio, weapon-class kill
  shares (rifle/Operator/pistol/ability), headshot-hit distribution.
- **Movement/positioning:** kill-then-die reset rounds, late deaths (>60s),
  post-plant deaths, repeated death callouts, early-death timing.
- **Game sense/decisions:** team first-blood/first-death round conversion,
  deaths while numerically ahead, side splits, pistol conversion.
- **Economy:** full-buy conversion, eco/force leak, pistol rounds, loadouts
  vs team/opponent averages.
- **Teamplay:** personal/team/supported trade rates, isolated deaths,
  teammate-specific trade context (see above).
- **Ability use:** aggregate casts per round only. Fixture audit showed
  per-round cast fields are null in v4, so no per-round timing is claimed.
- **Context normalizers:** agent role (from valorant-api) adjusts
  opening-duel expectations; lobby percentiles rank the player against the
  other nine in the same matches; a form trend compares newest vs older
  detailed games.
- **VOD references:** evidence cites concrete `Map round Xs` death examples
  so claims can be checked in a replay.

Known data limits, stated rather than faked: kill-feed snapshots exclude the
victim (so no view-angle metric is computed), positions are snapshots not
continuous tracking, and there is no comms/reaction-time/per-death-headshot
data in v4.

## Commands

Discord (mention/reply/DM):

- `my valo id is Name#TAG`
- `analyse Name#TAG last 20` (also `50`, `100`)
- `what am i doing wrong?` / `why?` — deterministic coach card; the LLM only
  phrases precomputed numbers when a Gemini key is configured
- `show heatmap [Map]`, `dashboard`, `last 10 matches`
- `DEMO#1234` — deterministic synthetic data (offline, no account)

Slash: `/link`, `/wake`, `/help` (see `src/index.ts`).

HTTP:

- `GET /healthz`
- `GET /dashboard/:riotId` (HTML) and `.png` coach card
- `GET /okf/:riotId` (OKF JSON envelope, incl. full detail/team context)

## Setup

1. Discord app → Bot → token → `DISCORD_TOKEN`; enable **Message Content Intent**.
2. Application ID → `DISCORD_CLIENT_ID` (optional `DISCORD_GUILD_ID` for instant guild slash commands).
3. Copy `.env.example` → `.env` and fill values.

```bash
npm install
npm run build
npm start            # node dist/index.js
```

Health: `http://localhost:3000/healthz`

## Verify

```bash
npm test                          # builds, then node:test (36 tests)
npm run verify:demo               # offline synthetic invariants
npm run verify:live               # Wick#aim 20 — real Henrik v4, 20/20 detail expected
npm run verify:live -- Name#TAG 20
npm run render -- Wick#aim 20     # offline/live dashboard + heatmaps + OKF into renders/
```

Example passing live run for `Wick#aim` (Dec 2026; numbers move as new games
are played): 20/20 detail, 12W-7L-1D, 63% WR (draws excluded), K/D 1.13,
ACS 212, ADR 140, KAST 74%, survival 33%, team trade rate 19% /
supported-death trade rate 36%.

## Deploy (Render / Docker)

Push to GitHub → Render Blueprint (`render.yaml`, Docker runtime) → set env
vars → invite the bot with `bot` + `applications.commands` scopes.
`ANALYSIS_CHANNEL_ID` is optional and only used as a post destination.

```bash
docker build -t coach-pool .
docker run --env-file .env -p 3000:3000 coach-pool
```

## Configuration

See `.env.example`. Notable tuning knobs (all env, no hardcoding):

| Var | Default | Meaning |
|---|---|---|
| `HENRIK_API_KEY` | — | Raises provider budget; bot stays at 26 req/min locally (24 without key) |
| `DETAIL_MATCHES` | 20 (key) / 10 | v4 detail matches per pull |
| `MAX_MATCHES` | 100 | Max standard matches per analysis |
| `SUPPORT_RADIUS` | 1500 | World units within which a living teammate counts as "in support range" |
| `TRADE_WINDOW_MS` | 5000 | Window after a death in which a kill counts as the trade |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | — | Optional phrasing only; deterministic cards are the fallback |

## Data sources & limits

- HenrikDev API: `stored-matches` (summaries) + `v4/match` (rounds, kill feed
  with positions, economy). 30 req/min unauthenticated; local limiter stays
  under the provider ceiling.
- valorant-api.com: maps/callouts, agents (incl. roles), weapons, competitive tiers.
- Everything is in-memory (no DB) by design; state resets on restart and
  linked accounts are re-asked for after a restart, then auto-refreshed.


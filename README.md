# VALO Analyst — Coach Pool

Discord-based Valorant performance analyst. Tag the bot with your Riot ID to receive accurate match summaries, real map heatmaps, and focused improvement recommendations.

## What it does

- **Tag-only** `src/discord/router.ts:43`: replies only when `@Coach Pool` is mentioned — no spam in `#valorant-coach-playground`
- `my valo id is Player#1234` / `@Coach Pool analyse Wick#aim last 20` / `50` / `100` → probes Henrik `ap→eu→na→kr` (`src/data/henrik.ts:188`), enriched with `v4/match` exact deaths (`weapon @callout rX time`, `headshot`, `ability`) — `src/data/henrik.ts:110`
- **Accurate** `18/18 audit` vs tracker (`7W-12L`, Haven `0W-3L`, K/D `1.07`) via `teams {red:15 blue:13} → won` fix (`src/data/henrik.ts:52`), callout `>4000` threshold (`src/data/valorantApi.ts:47`)
- `DEMO#1234` → deterministic synthetic data (offline, no account)
- **Context-accurate insights** `src/analytics/lite.ts:48` — not random: distinguishes `fragging but losing (K/D 1.79, 1.71 in losses, 40% WR, 3 close losses)` vs map leak (`Haven 0W-3L`) vs early peek (`37-59% <30s`) vs HS (`≥55%`). `src/dashboard/report.ts:49` + `src/ai/prompt.ts:30` team-vs-individual rules
- **Real map heatmaps** `src/map/renderer.ts:1` — `valorant-api.com` splash composited with `sharp`, accurate dot placement via callout bounds, callout + weapon labels. `dashboard-Wick-aim` PNG `~93KB`
- **Performance dashboard** `src/dashboard/html.ts:1` + `src/dashboard/renderer.ts:1` — `1240×700` PNG + HTML at `GET /dashboard/:riotId` (`src/index.ts:24`) with map splashes, agent/weapon icons, win-rate bars, `perMap {avgDeathSec, earlyPct, topWeapon, tip}`, and a single prioritized action item
- **OKF** vendor-neutral envelope `src/okf/` at `GET /okf/:riotId` (`src/index.ts:10`)
- `what am i doing wrong?` / `why?` → ONE highest-EV fix with evidence + 2-game drill + metric, history-aware (`src/ai/gemini.ts:12` rich `OBSERVED DATA` context)
- `@Coach Pool show map` / `heatmaps` → `1-5` real heatmaps as follow-up files (`src/discord/router.ts:300`)
- `analyse Wick#aim 20` auto-sends dashboard + `3×` real heatmaps (`src/discord/router.ts:179` Option 2)
- `/help`, `/link NAME#TAG`, `/wake` slash commands + `coach wakeup` for Render sleep

## Setup

1. **Discord app**: [discord.com/developers/applications](https://discord.com/developers/applications) → New Application
   - **Bot tab** → Reset Token → `.env` `DISCORD_TOKEN`
   - Enable **MESSAGE CONTENT INTENT** (`src/index.ts:95` fallback logs `The Tactical Idiot`)
   - General Information → Application ID → `.env` `DISCORD_CLIENT_ID`
2. **Channel ID**: Developer Mode ON → right-click channel → Copy ID → `.env` `ANALYSIS_CHANNEL_ID`
3. Copy `.env.example` → `.env`:
   ```
   DISCORD_TOKEN=
   DISCORD_CLIENT_ID=
   ANALYSIS_CHANNEL_ID=
   HENRIK_API_KEY=HDEV-... # 90/min vs 30/min
   GEMINI_API_KEY= # for NLP (optional, templates fallback)
   PORT=3000
   ```

## Run locally

```bash
npm install
npm run build   # tsc
npm start       # node dist/index.js
```

Health: `http://localhost:3000` (`src/index.ts:70`)
Endpoints: `GET /dashboard/:riotId` HTML (`src/dashboard/html.ts:1`), `GET /okf/:riotId` JSON (`src/okf/store.ts:1`)

## Deploy to Render (free)

1. Push this repo to GitHub
2. render.com → New → Blueprint → select repo (uses `render.yaml`)
3. Fill env vars when prompted → Deploy
4. Invite the bot:
   ```
   https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=274877916032&scope=bot%20applications.commands
   ```
5. In your channel: if idle >15 min say `coach wakeup` first, then `my valo id is DEMO#1234`

## Data source

[HenrikDev unofficial Valorant API](https://docs.henrikdev.xyz) — `stored-matches` + `v4/match` (`src/data/henrik.ts:86`). Free `30/min`, cached `5m` (`CACHE_TTL_MS`), `HENRIK_API_KEY` → `90/min` and `20×500ms` throttle. `valorant-api.com` for maps/weapons/agents (`src/data/valorantApi.ts:1`).

## Verified

- `Wick#aim 5: 3W-2L K/D1.32` → `Form is strong` | `20: 7W-12L K/D1.07 kdWins1.39 kdLoss0.9 WR35% early39%` → `Haven 0W-3L leak` `MEDIUM` (`src/analytics/lite.ts:48`)
- Dashboard `53KB` + heatmap `~1MB` real Haven splash `src/map/renderer.ts:1` — `npm run build` clean

## Limitations

- Data from Henrik `stored-matches`; full round-by-round economy and utility requires the official Riot API (OKF-ready)
- Render free tier sleeps after ~15 minutes of inactivity — use `coach wakeup` / `/wake`
- Heatmaps require `v4` enriched matches (needs `puuid`); older matches display a fallback card

#!/usr/bin/env bash
# Interactive Coach Pool installer: creates .env from prompts, then prints
# the next step (docker compose or npm). Safe to re-run; existing .env
# values are offered as defaults where present.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${ENV_FILE:-.env}"
if [[ -f "$ENV_FILE" ]]; then
  echo "Found existing $ENV_FILE. Values below will be prefilled."
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE" 2>/dev/null || true; set +a
fi

ask() {
  local var="$1" prompt="$2" current="${3:-}" secret="${4:-}"
  local value=""
  if [[ -n "$secret" ]]; then
    read -r -s -p "$prompt ${current:+[kept if blank]}: " value || true
    echo
  else
    read -r -p "$prompt ${current:+[$current]}: " value || true
  fi
  printf '%s' "${value:-$current}"
}

DISCORD_TOKEN="$(ask DISCORD_TOKEN 'Discord bot token (developers portal, Bot tab, Reset Token)' "${DISCORD_TOKEN:-}" secret)"
DISCORD_CLIENT_ID="$(ask DISCORD_CLIENT_ID 'Discord application ID (General Information)' "${DISCORD_CLIENT_ID:-}")"
DISCORD_GUILD_ID="$(ask DISCORD_GUILD_ID 'Guild ID for instant slash commands (optional, blank for global)' "${DISCORD_GUILD_ID:-}")"
ANALYSIS_CHANNEL_ID="$(ask ANALYSIS_CHANNEL_ID 'Analysis channel ID (optional, destination only)' "${ANALYSIS_CHANNEL_ID:-}")"
HENRIK_API_KEY="$(ask HENRIK_API_KEY 'Henrik API key (optional, higher rate limits)' "${HENRIK_API_KEY:-}")"
GEMINI_API_KEY="$(ask GEMINI_API_KEY 'Gemini API key (optional, natural replies)' "${GEMINI_API_KEY:-}" secret)"
DATA_FILE="$(ask DATA_FILE 'Persistence file (optional, e.g. /data/coach-pool.json in Docker)' "${DATA_FILE:-}")"

umask 077
cat > "$ENV_FILE" <<EOF
DISCORD_TOKEN=$DISCORD_TOKEN
DISCORD_CLIENT_ID=$DISCORD_CLIENT_ID
DISCORD_GUILD_ID=$DISCORD_GUILD_ID
ANALYSIS_CHANNEL_ID=$ANALYSIS_CHANNEL_ID
HENRIK_API_KEY=$HENRIK_API_KEY
GEMINI_API_KEY=$GEMINI_API_KEY
DATA_FILE=$DATA_FILE
PORT=${PORT:-3000}
EOF
chmod 600 "$ENV_FILE"
echo "Wrote $ENV_FILE (mode 600)."

if [[ -n "${DISCORD_CLIENT_ID}" ]]; then
  PERMS=$((1024 + 2048 + 16384 + 32768 + 65536 + 2147483648))
  echo "Invite URL (minimum permissions, no Administrator):"
  echo "https://discord.com/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&permissions=${PERMS}&scope=bot%20applications.commands"
fi

if command -v docker >/dev/null 2>&1; then
  echo "Next: docker compose up -d --build"
else
  echo "Next: npm install && npm run build && npm start"
fi

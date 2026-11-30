#!/usr/bin/env bash
# Publica el frontend en Cloudflare Pages (egreso sin coste). La API sigue en un
# contenedor con ffmpeg: Pages sólo sirve estáticos.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
PROJECT="${CF_PAGES_PROJECT:-flac-play}"
BRANCH="${CF_PAGES_BRANCH:-main}"
API_BASE="${VITE_API_BASE:-https://flac-play.onrender.com}"

: "${CLOUDFLARE_API_TOKEN:?falta CLOUDFLARE_API_TOKEN (Pages:Edit)}"
: "${CLOUDFLARE_ACCOUNT_ID:?falta CLOUDFLARE_ACCOUNT_ID}"

echo "Publicando FLAC Play $VERSION en Cloudflare Pages ($PROJECT, API $API_BASE)"

VITE_BASE=/ VITE_API_BASE="$API_BASE" npm run build

# Pages sirve 404.html para rutas desconocidas; es la copia del index para el SPA.
cp dist/index.html dist/404.html

npx --yes wrangler@4 pages project create "$PROJECT" --production-branch "$BRANCH" >/dev/null 2>&1 || true
npx --yes wrangler@4 pages deploy dist \
  --project-name "$PROJECT" \
  --branch "$BRANCH" \
  --commit-dirty=true

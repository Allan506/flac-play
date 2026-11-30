#!/usr/bin/env bash
# Primer despliegue: crea el proyecto y publica en producción.
# Requiere VERCEL_TOKEN (https://vercel.com/account/tokens); no pide tarjeta.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${VERCEL_TOKEN:-}" ]]; then
  echo "Falta VERCEL_TOKEN. Genera uno en https://vercel.com/account/tokens" >&2
  exit 1
fi

npx --yes vercel@latest deploy --prod --yes --token "$VERCEL_TOKEN" "$@"

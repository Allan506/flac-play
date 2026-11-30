#!/usr/bin/env bash
# Publica el backend en un Space Docker de Hugging Face (gratis: 2 vCPU, 16 GB).
# Uso: HF_TOKEN=hf_... HF_SPACE=usuario/flac-play npm run deploy:hf
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

: "${HF_TOKEN:?falta HF_TOKEN (token de Hugging Face con permiso write)}"
: "${HF_SPACE:?falta HF_SPACE (usuario/nombre-del-space)}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Publicando FLAC Play $(node -p "require('./package.json').version") en hf.co/spaces/$HF_SPACE"
tar --exclude=.git --exclude=node_modules --exclude=dist --exclude=.wrangler -cf - . | tar -xf - -C "$TMP"

TMP="$TMP" python3 - <<'PY'
import os
from pathlib import Path
root = Path(os.environ['TMP'])
front = (root / 'deploy/huggingface/README.frontmatter.md').read_text()
(root / 'README.md').write_text(front.rstrip() + '\n\n' + (root / 'README.md').read_text())
PY

cd "$TMP"
git init -q -b main
git config user.name "flac-play-bot"
git config user.email "bot@users.noreply.github.com"
git add -A
git commit -qm "Deploy $(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo local)"
git push --force "https://user:${HF_TOKEN}@huggingface.co/spaces/${HF_SPACE}" main

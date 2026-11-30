#!/usr/bin/env bash
# Copia sólo los binarios de Linux que la función necesita: los paquetes
# completos traen todas las plataformas y superan el límite de 250 MB.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$ROOT/bin"

cp "$ROOT/node_modules/ffmpeg-static/ffmpeg" "$ROOT/bin/ffmpeg"
cp "$ROOT/node_modules/ffprobe-static/bin/linux/x64/ffprobe" "$ROOT/bin/ffprobe"
chmod +x "$ROOT/bin/ffmpeg" "$ROOT/bin/ffprobe"

du -sh "$ROOT/bin"

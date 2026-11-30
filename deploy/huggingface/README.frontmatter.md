---
title: FLAC Play API
emoji: 🎧
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 12000
pinned: false
---

# FLAC Play API

Backend de [FLAC Play](https://github.com/Allan506/flac-play): busca en Kuwo y NetEase,
verifica el FLAC con `ffprobe` y prepara la descarga con metadatos y portada.

Este Space es sólo la API; la interfaz vive en GitHub Pages o Cloudflare Pages y apunta
aquí con `VITE_API_BASE`.

Variables que puedes definir en *Settings → Variables and secrets*: `UPSTREAM_API`,
`NETEASE_COOKIE`, `DOWNLOAD_TOKEN`, `DOWNLOAD_DAILY_LIMIT`, `CORS_ORIGINS` y
`TRUST_PROXY` (2 detrás del proxy de Spaces).

# AGENTS.md

## Commands

- `npm run dev` — Vite frontend on 12000, API on 12001.
- `npm run build` — typecheck and build `dist/`.
- `npm test` — Vitest (`tests/**/*.test.ts`).
- `npm start` — production server under `scripts/serve-prod.sh` (supervisor + health watchdog).
- `npm run start:once` — plain `node server/index.mjs` for debugging.
- `VERIFY_PLATFORMS=kuwo,wyy npm run verify:sources [base] [keyword]` — hits a running API and checks search, resolve, ffprobe and download per catalog.
- `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run publish:cloudflare` — static frontend on Cloudflare Pages.
- `NORTHFLANK_TOKEN=… npm run deploy:northflank` — creates the project and the combined service (Dockerfile build) on Northflank, waits for the build and checks `/api/health`.

`ffmpeg`/`ffprobe` are resolved in this order: `FFMPEG_PATH`/`FFPROBE_PATH`, the static package binaries, then `./bin` and the `PATH` (`/usr/local/bin`, `/usr/bin`, `/bin`, `/opt/homebrew/bin`, `/snap/bin`). `server/tools.mjs` implements the lookup and `server/config.mjs` runs it once at import.

## Hosting

- The same app runs three ways: `npm start` (Node process + supervisor), Docker, and Vercel serverless. On Vercel `VERCEL=1` skips `app.listen()`, temp files go to `/tmp`, and binaries are looked up in `./bin` (filled by `scripts/vercel-prepare.sh` during `build:vercel`, because the full `ffmpeg-static` + `ffprobe-static` packages are 413 MB and the per-function limit is 250 MB). `vercel.json` routes `/api/:path*` to `api/index.mjs`; the frontend is served from the same domain, so there is no CORS. Production API: `https://flac-play.vercel.app` (GitHub Pages publishes against it; Render stays as fallback). `res.redirect()` from Express throws inside the Vercel runtime — set `Location` and `res.end()` by hand there. Hobby gives 100 GB/month and 300 s per function, and streamed responses bypass the 4.5 MB body limit.

## Format verification

- `server/audio-format.mjs` sniffs magic bytes (`fLaC`, `ID3`/MPEG, `ftyp`, `OggS`) and maps ffprobe codecs.
- `server/download.mjs` always probes the downloaded file with ffprobe and probes the final output again.
- Never rename or transcode MP3/AAC to FLAC to satisfy a FLAC request. Return `422 SOURCE_FORMAT_MISMATCH` instead.
- The upstream can return a `.flac` URL whose content is MP3, or a `.mp3` URL whose content is FLAC. Trust the bytes, not the URL or `Content-Type`.
- FLAC downloads retry the resolve up to three times because the upstream alternates variants between requests.
- `evaluateFlacDelivery(analysis)` in `server/lossless.mjs` is the only gate for `.flac` output and it has no override: `verdict === 'lossless'` plus `integrityOk !== false`. `downloadAndPrepare` runs it on the source and again on the prepared file; `streamDirect` refuses any FLAC whose remote probe is not `lossless`. Do not add a "download anyway" flag — a lossy file labelled `.flac` is the one thing the project promises never to ship.
- Muestreo en dos pasos (2.7.1): `probeSource()` mide la muestra normal (8 MB vía `analyzeRemote`) y, si el veredicto no es `lossless`, repite con `DEEP_SAMPLE_BYTES` (24 MB) antes de barrer copias o rechazar. El caché de `analyzeRemote` va indexado por `maxBytes:url`, si no la muestra ampliada devolvería el resultado de la corta. Un `high-cut` medido sólo sobre la intro es un falso negativo: no lo uses como prueba definitiva.
- Banda de duda (2.7.1): en `probeSource()`, si el corte muestreado queda entre `MUESTRA_DUDOSA` (0.94) y `LOSSLESS_RATIO` (0.98), la calidad se marca `sampled: true`, se reescribe `spectrum.label` con "Muestra parcial…" y **no** se barre el catálogo. Motivo: un FLAC real con intro tranquila mide 94-98 % en los primeros megabytes (caso real: `bad guy` 21.544 Hz, Shape of You 20.898 Hz en muestra y 21.754 Hz en el archivo completo) y barrer ahí producía rescates falsos y mensajes contradictorios. Por debajo de 0.94 la muestra sí es prueba de recodificación y se barre como siempre.
- La copia que pasa el análisis se recuerda en `server/verified-cache.mjs` (clave `platform:songid:duracion`, TTL 30 min, máximo 400 entradas) y `downloadAndPrepare()` la usa en el primer intento. `findVerifiedTwin()` y el rescate de la descarga la escriben; la descarga la borra con `forgetVerifiedCopy()` si al bajar el archivo ya no se sostiene. Sin esto, `/api/check` y `/api/download` resuelven por su cuenta y pueden contradecirse (visto en producción: check decía 20.397/22.050 Hz y la descarga entregaba 22.045 Hz).
- The spectrum check decodes at the file's **native sample rate** (no resampling to 44.1) and samples up to three 12 s windows (15/50/85 % of the audio actually present, computed from the prefix size vs `Content-Range`) and keeps the maximum cutoff; `lossless` needs ≥ 98 % of the real Nyquist (`LOSSLESS_RATIO` in `server/lossless.mjs`; `sampleRate / 2`, no 22.05 kHz cap). LAME MP3 192-320 and AAC 320 measure 92-95 % here, so the margin is >0.7 kHz. The ratio was 99.5 % until 2.7.0 and rejected genuine masters whose gentle treble filter cuts at 21.7-21.9 kHz (the reported symptom: 21.8 kHz of 22.1 kHz). `tests/flac-lossless-enforcement.test.ts` builds real MP3-in-FLAC fixtures with ffmpeg and asserts they are rejected.
- `server/audio-format.d.mts` provides TypeScript types for the `.mjs` module used by tests.
- `server/covers.mjs` upgrades covers to the largest available source: Kuwo 1200px with 500/300/original fallbacks, NetEase original without `?param=`.

## Catalogs

- Two platforms only: `kuwo` and `wyy` (via `UPSTREAM_API`). `server/sources/` was deleted with the open catalogs (archive, jamendo, commons); do not reintroduce `nativeSource`/`NATIVE_CATALOGS`.
- `server/validation.mjs` accepts only `kuwo`/`wyy` and requires numeric IDs (zero-only IDs are rejected).
- `audioRequestHeaders(url)` in `server/utils.mjs` is the single place for per-host headers. Kuwo/NetEase need their referers.
- `fetchWithRetry(url, options, { attempts })` in `server/http.mjs` retries `429`/`503` with backoff. Use it for every new remote call instead of raw `fetch`.
- Each `.mjs` module has a hand-written `.d.mts` sibling because `tsc` type-checks `tests/`. Adding an export without updating the `.d.mts` breaks `npm run build`.
- The frontend mirrors the server: `Platform` union in `src/types.ts`, `src/lib/platforms.ts` for names/overline/lyrics gating, and `catalogs` from `/api/config` (which carries `lyrics` and `albums` flags). `FALLBACK_CONFIG` in `App.tsx` must list both catalogs.
- `server/rescue.mjs` ranks alternative copies (`rankTwinCandidates`) and builds the query catalog (`rescueQueries`: artist+title, title+artist, base title without `(Live)`/`- Remastered`; `feat.` is kept because it changes the recording). `server/download.mjs` (`rescueCandidates`, `findVerifiedTwin`) sweeps both catalogs, pages 1-2 of every query, dedupes by `platform:id`, and tries up to `FLAC_RESCUE_ATTEMPTS` (10) copies within `FLAC_RESCUE_BUDGET_MS` (45 s) before giving up. `rescueKeyword` is gone — do not reintroduce a single-query rescue. Chinese titles must survive normalization — `normalizeRescueTitle` keeps CJK, and `normalizeTitle` in `upstream.mjs` now aliases it (the old ASCII-only regex emptied every CJK title and killed the NetEase→Kuwo fallback).
- NetEase quality ladder is `jymaster` → `hires` → `lossless` (`levelChain` in `server/netease.mjs`); each level can come back without a URL, so keep the loop. The NetEase→Kuwo twin resolver iterates up to 3 ranked matches because search often advertises FLAC that the resolver does not serve.
- Tema visual desde 2.7.0: negro + oro con interfaz neón. Todo sale de los tokens de `src/styles.css` (`--bg`, `--accent` `#f7c948`, `--accent-bright` `#ffe6a3`, `--accent-deep` `#b8860b`, `--neon`, `--neon-soft`, `--neon-line`) y de una capa final "Capa neón dorada" que sobreescribe los componentes. No introduzcas verdes (`#c8f751`, `#7cf3d0`) ni violetas (`#a78bfa`): los estados de éxito usan oro y los avisos cobre (`rgba(255, 157, 60, …)`). El fondo lleva rejilla de 44 px con `rgba(255, 206, 84, 0.028)`; el color del navegador está en `index.html` (`theme-color` `#050403`).

- FLAC delivery also requires bit-exact audio: `audioDigest()` hashes the decoded PCM as `s32le` with SHA-256 and source/delivered hashes must match (`422 LOSSLESS_AUDIO_CHANGED`). Do not use `-f md5`/`-f framemd5` for this: both silently force `pcm_s16le` and hide 24→16 bit changes. A catalog FLAC that fails the spectrum test gets `422 LOSSLESS_NOT_VERIFIED` after the rescue pass — expected, not a bug.

## Protección de bandwidth

- `DOWNLOAD_TOKEN` activa una clave compartida: `/api/download` la exige en `X-Download-Token` (comparación con `timingSafeEqual` en `server/download-guard.mjs`). `/api/config` publica `downloadProtected`, y sólo entonces `SettingsModal` muestra el campo «Clave de descarga»; el valor vive en `localStorage` (`flacplay:download-token`) y `readDownloadToken()` en `src/api.ts` acepta el JSON de `useLocalStorage` o un valor crudo.
- `GET /api/direct` es la descarga sin coste de ancho de banda: valida la petición, verifica la copia con `probeSource()` (muestra) y, si el veredicto no es concluyente, baja el archivo completo con `downloadAndPrepare()` —eso es tráfico de entrada, gratis— para decidir con el análisis real; luego responde `302` a `sourceUrl`. El navegador baja el archivo del CDN, así que el hosting no sirve los megabytes. `DIRECT_DAILY_LIMIT` (100 por defecto) es su cuota. No lo conviertas en un proxy: si el servidor devuelve los bytes, vuelve el problema del tope mensual.
- `DOWNLOAD_DAILY_LIMIT` (25 por defecto, `0` lo apaga) cuenta descargas por `req.ip` y día. Se comprueba al entrar y se consume justo antes de enviar bytes, para que un `422` de verificación no gaste cuota.
- `CORS_ORIGINS` ya no acepta cualquier origen por defecto: sin la variable sólo se permite `https://allan506.github.io`. Definirla vacía vuelve al comodín.
- Nada de esto reduce el egreso de una descarga FLAC verificada (~47 MB). Es un freno al abuso, no un ahorro.

## Incident notes

- **La app se quedaba en blanco en el preview del workspace (2.7.1).** `package.json` declara `vite: ^6.0.7` y una instalación limpia trae 6.4.x, que desde el parche de seguridad rechaza peticiones con un `Host` que no sea local. El preview llega por `*.all-hands.dev`, así que Vite respondía `Blocked request. This host is not allowed.` y no cargaba nada. Fix: `allowedHosts: ['.all-hands.dev', 'all-hands.dev']` en `server` y `preview` de `vite.config.ts`. Si se añade otro dominio de preview, hay que sumarlo ahí (o pasar `VITE_ALLOWED_HOSTS`). No se debe volver a fijar Vite a 6.0.7: el bloqueo de Host es un parche de seguridad.
- **Los access logs no registraban las respuestas correctas.** El listener de `finish` leía `req.path` cuando Express ya había montado el router en `/api`, así que veía `/config` en vez de `/api/config` y descartaba la línea. Ahora la ruta se captura antes de `next()`; sólo se registraban los errores porque el manejador de errores corre fuera del router.
- **`https://flac-play.onrender.com` está caído por cuota, no por un bug (30/11/2026).** El panel de Render dice *Workspace suspended: You've used the 5 GB of free bandwidth in your Hobby workspace*, y el servicio responde `503 This service has been suspended by its owner.` El sitio de GitHub Pages está compilado con `VITE_API_BASE=https://flac-play.onrender.com`, así que carga la interfaz pero ninguna búsqueda funciona. Para volver a publicarlo: añadir tarjeta en Render (0,15 USD/GB), subir a Pro (25 GB) o desplegar el Dockerfile en otro host con más egreso y republicar con `VITE_API_BASE`. El egreso lo consumen casi sólo las descargas: un FLAC 24 bits son ~47 MB, así que 5 GB son ~106 descargas (~550 en MP3 320). La reproducción no pasa por el servidor (el reproductor usa `resolved.url` del CDN de Kuwo), y `/api/check` sólo ingresa muestras de 8 MB (24 MB en la muestra profunda), no el archivo completo. No hay forma de recortar el egreso de una descarga FLAC verificada sin romper la promesa del proyecto.
- **Downloads returned `502 PREPARATION_FAILED`.** npm 12 blocks dependency install scripts unless they are listed in `allowScripts`, so `ffmpeg-static`'s install script never ran and the binary was missing while `npm install` still exited 0. Every download embeds metadata or a cover, so it always passes through `transcode` and failed. Fix: `allowScripts` in `package.json`, runtime tool resolution with system/PATH fallbacks, `503 TOOLS_UNAVAILABLE` instead of a misleading 502, `tools`/`degraded` in `/api/health`, `transcode_failed` logs with ffmpeg `stderr`, and the Docker runtime installs distro `ffmpeg` with `FFMPEG_PATH`/`FFPROBE_PATH` set.
- **Intermittent `504` on Kuwo downloads.** Node's built-in fetch aborts a TCP connect after 10 s, and some Kuwo CDN addresses are slow, so 3 attempts died at ~12 s each. `server/http.mjs` uses an `undici` Agent with a 20 s connect timeout and socket reuse; MP3 downloads went from ~50 % failures to 3/3 successes.
- **A native catalog client is not viable without the Manus service.** Probed from the workspace: Kuwo metadata works (`search.kuwo.cn/r.s` returns `MINFO` with real sizes; `m.kuwo.cn/newh5/singles/songinfoandlrc` returns LRC; `stype=albuminfo` returns albums), but Kuwo audio is blocked: `antiserver.kuwo.cn/anti.s` answers with 5-11 s trial clips for every rid and `www.kuwo.cn/api/v1/www/music/playUrl` rejects requests with `The request is illegal!` unless the JS-generated `Secret` header is present. NetEase metadata works (`api/search/get`, `api/song/lyric`, `api/v1/album/<id>`), but `api/song/enhance/player/url` returns `url: null` for every track without a `MUSIC_U` cookie. Conclusion: keep `UPSTREAM_API`; it is the only working resolver.
- `UPSTREAM_API` sleeps when idle. `requestUpstream` retries three times (700 ms, 1800 ms) and turns a connection failure into "El catálogo no respondió. Puede estar despertando…" so the first search after a pause explains itself.
- The reported 404 was not a missing frontend route. The upstream answers unknown/renamed paths with HTML 404 (`Cannot POST /api/...`), and stale results could send an album ID from the previous catalog after a failed search/platform switch. Both paths are now handled.
- The server stop was a `SIGTERM` followed by a full workspace restart: PID 1 (agent server) had a later start time than the app. A single `nohup node` process cannot survive that. Use `npm start` (supervisor) for process crashes/health failures; use Docker Compose or the platform's service manager for full container restarts.
- Logs now include ISO timestamps, `X-Request-Id`, `api_not_found`, `upstream_not_found`, `upstream_rate_limited`, `request_failed`, `unhandled_rejection`, and `uncaught_exception`.
- `scripts/serve-prod.sh` is the supervisor behind `npm start`; it restarts the child with exponential backoff and has a three-strike health watchdog.
- After a workspace/container restart, run `npm start` again (or `docker compose up -d --build` when Docker is available). Nothing inside the workspace can survive a full container restart by itself.

## Search and album robustness

- `performSearch` clears the previous result set before every request. This prevents stale tracks from being acted on with the newly selected catalog (wrong album IDs, wrong resolve calls).
- `ResultsList` distinguishes an empty upstream response from an empty filtered view. Artist-only searches can return `total > 0` with an empty list; show the source-empty message instead of "no filters match".
- The upstream sometimes answers unknown routes with HTML 404. `server/upstream.mjs` maps 404 to a Spanish `502` and retries; 429 maps to `503` and retries. Never surface a raw "404 Not Found" to the UI.
- `albumSchema` rejects zero-only album IDs. `AlbumModal` also guards empty/`0` IDs and shows a clear message without making a request.
- Run the production server under a supervisor if the preview process can be terminated; the API is stateless and safe to restart.

## Verification recipe

Use a Kuwo track with FLAC/MP3 320 (MP3 128 no longer exists in the app). Check `/api/check`, then POST `/api/download` and verify the saved file:

```bash
node_modules/ffprobe-static/bin/linux/x64/ffprobe -v error \
  -show_entries format=format_name,duration,bit_rate:stream=codec_name \
  -of json /tmp/file
```

Response headers `X-FLACPlay-Requested-Format`, `X-FLACPlay-Source-Format`, `X-FLACPlay-Output-Format` and `X-FLACPlay-Verified` confirm the delivered format. `X-FLACPlay-Cover-Resolution` should be `1200x1200` for Kuwo covers and the original size (for example `2000x2000`) for NetEase.

## Kuwo artist queries

- Kuwo answers artist-style queries (`jay chou`, `周杰伦`) with `total > 0` and an empty `list`, because it matches an artist card instead of songs. `server/upstream.mjs` keeps `fallbackKeywords()` and `fetchSearchPage()`: when the first page is empty but `total > 0`, it retries the individual words (longest first, 1-character tokens and duplicates dropped, original case preserved). `tests/search-fallback.test.ts` covers the keyword builder.

## UI conventions that already bit us

- Modal titles live in `.modal-heading`, which owns its horizontal padding (`1.15rem`). Anything rendered as a direct child of `.modal-card` needs that padding itself, or the text hits the card edge on mobile.
- `useFocusTrap` guarda `onClose` en un ref y su efecto depende sólo de `active`. Con `onClose` en las dependencias, cada tecla re-renderizaba el padre (la lambda de `onClose` es nueva), el efecto se re-ejecutaba y el foco saltaba al botón de cerrar: un campo de texto sólo aceptaba el primer carácter. Apareció con el campo «Clave de descarga» de Ajustes.
- Long upstream text (Kuwo album blurbs are Chinese and ~2 400 characters) is clamped with `.album-desc` (`-webkit-line-clamp: 4`) plus a "Ver descripción completa" toggle; `.album-hero` uses `align-items: start` so the cover stays visible next to tall copy.
- Anchor scrolling goes through `scrollToId()`, so `#search` and `#catalog` carry `scroll-margin-top: 84px`; without it the sticky `.topbar` covers the section heading.
- Checkboxes inside `.toggle-row` are sized and coloured with `accent-color: var(--accent)`; the row is `align-items: flex-start` so multi-line copy stays aligned with the box.
- The displayed version has a single source: `package.json` → `/api/config` → `Footer`/`SettingsModal`. `vite.config.ts` also inyecta `__APP_VERSION__` (misma `package.json`) para que el pie diga la versión correcta aunque `/api/config` no responda; `Footer` tenía un `'2.3.0'` escrito a mano que se veía justo cuando la API estaba caída. Do not hardcode it in a component again.
- Si la API no responde, `src/api.ts` distingue el caso: sin red dice «revisa tu conexión», con red y sin respuesta dice «La API no respondió. Puede estar suspendida o sin cuota» (y un 5xx sin JSON añade el código HTTP). No vuelvas a mandar al usuario a revisar su conexión cuando el problema es el servidor.
- `.toast` wraps long messages: it uses `border-radius: 20px` (not `--pill`) and `.toast p { flex: 1 1 auto; min-width: 0 }`. Without that, a long Spanish message collapses into a narrow column on mobile.

## Mobile checks

- Mobile download and playback were verified with puppeteer-core driving `/usr/bin/chromium` at 390×844 with an iPhone UA: `Page.setDownloadBehavior` captures the blob download, then check magic bytes (`ID3` for MP3, `fLaC` for FLAC) and run ffprobe. Playback is checked through `#player-seek` (value = currentTime, max = duration) plus a `206` audio response, because the player creates `new Audio()` and never puts it in the DOM.

- Emulate with CDP: `Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true })`, then compare `document.documentElement.scrollWidth` with `innerWidth` (both must be 390) and screenshot the sheet, lyrics, album and download modals.
- El rescate de la descarga pre-filtra cada candidata con `measureSource()` (muestra remota) y sólo baja el archivo completo cuando ya midió `lossless`; antes se descargaban 30 MB por intento fallido, lo que en Render agotaba el presupuesto de 45 s a los 5 intentos.
- Downloads were verified with iPhone/Android user agents (and a real Pixel 8 + 390 px Chromium emulation in 2.7.0) for FLAC (with and without metadata) and MP3 320. The payload needs `songid`, `time`, `sign` and `expectedDurationSeconds` from the same search result; a hardcoded id fails with `400 UPSTREAM_UNAVAILABLE` because the duration check rejects it.

## Publishing the frontend

- GitHub Pages serves this repository from the `gh-pages` branch (Settings → Pages → *Deploy from a branch*, `/ (root)`), not from Actions. `npm run publish:pages` builds with `VITE_BASE=/flac-play/` and `VITE_API_BASE=https://flac-play.onrender.com`, copies `index.html` to `404.html`, adds `.nojekyll` and force-pushes `dist/` to `gh-pages`.
- Hosts para la API, todos construyendo el `Dockerfile` del repo con autodespliegue desde GitHub: **Northflank Sandbox** (20 USD/mes de recursos: 0,5 vCPU/1 GB 24/7 ≈ 12 USD y el resto cubre egreso a 0,06 USD/GB; no duerme) y **Koyeb free** (0,1 vCPU/512 MB, 100 GB de egreso, nunca se factura). Los Spaces Docker de Hugging Face ya no valen como opción gratuita: crear un Space Docker exige PRO (9 USD/mes), aunque el hardware CPU Basic figure como gratis.
- Detrás de cualquier proxy propio (Northflank, Koyeb) hay que definir `TRUST_PROXY=2`, o `req.ip` es el del proxy y la cuota diaria cae entera en un mismo cubo. El `HEALTHCHECK` del `Dockerfile` usa `$PORT`, porque estas plataformas lo inyectan.
- Medido con un FLAC de 4 min: transcode completo 709 ms y análisis de espectro (36 s) 42 ms a una CPU entera, 23 MB de RSS. A 0,1 vCPU (Koyeb free, Render free) son ~7 s y ~0,4 s: el coste real es la descarga de 47 MB, no ffmpeg. No descartes hosts de 0,1 vCPU por su CPU.
- Render free suspende el servicio al pasar los 5 GB mensuales de egreso; un FLAC son ~47 MB, así que la cuota de descargas y el frontend en Cloudflare Pages son la defensa. No vuelvas a asumir que el plan free de Render aguanta.
- Cloudflare Pages es la alternativa sin coste de egreso (estáticos gratis e ilimitados; Cloudflare no cobra bandwidth). `npm run publish:cloudflare` compila con `VITE_BASE=/`, copia `index.html` a `404.html` y despliega con `wrangler pages deploy` en el proyecto `flac-play` (`wrangler.jsonc`, `public/_headers`). Necesita `CLOUDFLARE_API_TOKEN` (Pages:Edit) y `CLOUDFLARE_ACCOUNT_ID`; `VITE_API_BASE` elige la API.
- Pages **no** puede hospedar la API: `server/download.mjs` necesita `ffmpeg`/`ffprobe` (espectro, metadatos, portada, digest s32le) y Workers no tiene procesos, sistema de archivos ni memoria para un FLAC de 47 MB. La API va en un contenedor con el `Dockerfile` (Render, Fly, Railway, Koyeb o Cloudflare Containers con Workers Paid).
- `CORS_ORIGINS` acepta `*` en un subdominio: por defecto `https://allan506.github.io,https://flac-play.pages.dev,https://*.flac-play.pages.dev`. `originMatches()` en `server/cors.mjs` traduce cada `*` a una o más etiquetas de host, así `https://evil-flac-play.pages.dev` sigue rechazado.
- `.github/workflows/pages.yml` repeats that on every push to `main`. Committing a workflow file needs a token with the `workflow` scope, and the job needs *Settings* → *Actions* → *General* → *Workflow permissions* set to read and write; without both, publish from a workstation with `npm run publish:pages`.
- Pushing to `main` also redeploys the Render API (auto-deploy in `render.yaml`), which is where `/api/config` reads the version the footer shows.
- Los pushes desde este workspace necesitan un PAT propio con permiso de escritura sobre `Allan506/flac-play`, guardado en `~/.openhands/git-credentials/github-pat-flac-play.token` (permisos 600). El token de plataforma (`GITHUB_TOKEN`) y las credenciales de `~/.openhands/git-credentials/*.token` son de solo lectura para este repo: git responde `403 Permission to Allan506/flac-play.git denied to Allan506` y la API `403` al crear una ref, aunque `/repos/...` informe `push: true`. No pierdas tiempo reintentando con ellos.
- El contenedor se recrea y borra ese archivo: si no existe, pide un PAT nuevo al usuario y guárdalo antes de publicar. Para `gh` en una sesión: `GH_TOKEN="$(cat ~/.openhands/git-credentials/github-pat-flac-play.token)" gh <comando>`.
- En este contenedor no hay identidad de git global: `publish:pages` falla con `unable to auto-detect email address` al commitear en el directorio temporal. Expórtala antes: `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL` y `GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL` (o `git config --global`).

Para empujar con la credencial sin helper (por ejemplo `publish:pages`, que empuja desde un directorio temporal): `GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0='credential.https://github.com.helper' GIT_CONFIG_VALUE_0='' GIT_CONFIG_KEY_1='credential.https://github.com.helper' GIT_CONFIG_VALUE_1='!f() { test "$1" = get && printf "username=x-access-token\npassword=%s\n" "$(cat ~/.openhands/git-credentials/github-pat-flac-play.token)"; }; f' bash scripts/publish-pages.sh`. El valor vacío primero es obligatorio: sin él git se queda con el helper de plataforma.

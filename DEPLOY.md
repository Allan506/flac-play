# Despliegue

## El catálogo vive fuera: no lo apagues

La búsqueda, la resolución de audio, las letras y los datos de álbum se piden a `UPSTREAM_API`
(por defecto `https://flacplay-ik32bcxq.manus.space`). Este servidor solo descarga, verifica,
convierte y prepara el archivo.

Si `UPSTREAM_API` no responde, la app contesta:

```json
{"error":{"code":"UPSTREAM_UNAVAILABLE","message":"El catálogo no respondió. Puede estar despertando; vuelve a intentarlo en unos segundos."}}
```

Ese servicio se suspende por inactividad y tarda unos segundos en despertar. El servidor reintenta
tres veces con espera creciente, así que la primera búsqueda tras una pausa puede tardar pero suele
resolver. Si vas a desplegar la app en otro sitio, mantén el catálogo encendido o apunta
`UPSTREAM_API` a un reemplazo que devuelva el mismo contrato (`/api/search`, `/api/resolve`,
`/api/lyrics`, `/api/album`).

## Qué opción elegir

| Host | Gratis | CPU / RAM | Egreso incluido | Duerme | Autodespliegue |
| --- | --- | --- | --- | --- | --- |
| **Northflank (Sandbox)** | 20 USD/mes de recursos | 0,5 vCPU / 1 GB | ~130 GB (lo que sobre del crédito) | no | GitHub nativo |
| **Koyeb (instancia free)** | sí, nunca se factura | 0,1 vCPU / 512 MB | 100 GB/mes | no | GitHub nativo |
| Oracle Cloud Always Free | sí (pide tarjeta) | 4 OCPU / 24 GB ARM | 10 TB/mes | no | Actions + SSH |
| Render (plan free) | sí | 0,1 vCPU / 512 MB | 5 GB/mes → suspensión | 15 min | GitHub nativo |
| Hugging Face Spaces (Docker) | requiere PRO (9 USD/mes) | 2 vCPU / 16 GB | incluido | 48 h | Action que empuja al Space |

Render suspendió el servicio al gastar los 5 GB del plan gratuito. Un FLAC son ~47 MB, así que
5 GB son unas 100 descargas al mes: cualquier alternativa con 100 GB o más multiplica el margen.

**Recomendación:** Northflank si aceptas verificar una tarjeta (no cobra dentro del Sandbox) y
quieres CPU de sobra; Koyeb si prefieres cero riesgo de cobro aunque ffmpeg vaya lento.

## Opción A: Render (Docker, plan gratuito)

1. Entra en Render → **New** → **Blueprint** y elige este repositorio.
2. Render lee `render.yaml`, construye con el `Dockerfile` (incluye ffmpeg y ffprobe) y publica
   en un `https://<servicio>.onrender.com`.
3. En el panel del servicio, define `UPSTREAM_API` con la URL del catálogo.
4. Comprueba `https://<servicio>.onrender.com/api/health`: debe devolver
   `"tools": {"ffmpeg": true, "ffprobe": true}` y `"degraded": false`.

El plan gratuito duerme el servicio tras un rato sin tráfico; la primera petición tras la pausa
tarda unos segundos, pero no aparece el error de "no available server" de Manus.

## Opción B: cualquier VPS con Docker

```bash
git clone https://github.com/Allan506/flac-play.git
cd flac-play
UPSTREAM_API=https://tu-catalogo docker compose up -d --build
curl http://127.0.0.1:12000/api/health
```

`docker-compose.yml` ya trae `restart: unless-stopped`, `init: true` y un healthcheck contra
`/api/health`, así que el servicio vuelve solo tras un reinicio del servidor.

## Opción C: Fly.io

```bash
fly launch --no-deploy --dockerfile Dockerfile
fly secrets set UPSTREAM_API=https://tu-catalogo
fly deploy
```

## Variables de entorno

| Variable | Por defecto | Uso |
| --- | --- | --- |
| `PORT` | `12000` | Puerto HTTP. Render y Fly lo inyectan solos. |
| `UPSTREAM_API` | `https://flacplay-ik32bcxq.manus.space` | Catálogo de búsqueda y resolución. |
| `TEMP_DIR` | `.tmp/downloads` | Archivos temporales de cada descarga. |
| `FFMPEG_PATH` / `FFPROBE_PATH` | autodetectado | Fuerza un binario concreto. |
| `CONNECT_TIMEOUT_MS` | `20000` | Tiempo máximo para abrir conexión con el CDN. |
| `UPSTREAM_TIMEOUT_MS` | `25000` | Tiempo máximo por intento contra el catálogo. |
| `DOWNLOAD_TIMEOUT_MS` | `180000` | Tiempo máximo de descarga por intento. |
| `CORS_ORIGINS` | GitHub Pages, `flac-play.pages.dev` y sus previews | Orígenes autorizados a llamar a la API desde el navegador. Admite `*` en un subdominio; vacía permite cualquiera. |
| `TRUST_PROXY` | `1` | Saltos de proxy de confianza para `req.ip`. Detrás de un proxy propio (Northflank, Koyeb) usa `2`; si no, la cuota diaria cuenta a todos los usuarios en el mismo cubo. |
| `DOWNLOAD_TOKEN` | vacío | Clave compartida que `/api/download` exige en `X-Download-Token`. |
| `DOWNLOAD_DAILY_LIMIT` | `25` | Descargas por IP y día (`0` desactiva el tope). |
| `DIRECT_DAILY_LIMIT` | `100` | Descargas directas por IP y día; no consumen bandwidth del servidor. |

## Opción D: frontend en GitHub Pages, API en Render

GitHub Pages solo sirve archivos estáticos, así que publica la interfaz y deja la API donde ya está.

1. En el repositorio, *Settings* → *Pages* → *Source*: **Deploy from a branch**, rama `gh-pages`, carpeta `/ (root)`.
2. Publica con `npm run publish:pages`: compila con `VITE_BASE=/flac-play/` y `VITE_API_BASE=https://flac-play.onrender.com`, copia `index.html` como `404.html` y fuerza la rama `gh-pages` con el contenido de `dist/`. Pages sirve el resultado en `https://<usuario>.github.io/flac-play/`.
3. `.github/workflows/pages.yml` repite el paso 2 en cada push a `main`. Para añadirlo al repositorio hace falta un token con el permiso `workflow` y que *Settings* → *Actions* → *General* → *Workflow permissions* permita escribir. Mientras no esté, publica con `npm run publish:pages`.
4. El servidor debe enviar CORS. Con `CORS_ORIGINS` vacío se acepta cualquier origen; para restringirlo, define por ejemplo `CORS_ORIGINS=https://allan506.github.io`.

Si la interfaz carga pero las búsquedas fallan con error de red, el navegador está bloqueando la respuesta: falta el CORS en el servidor o el origen no está en `CORS_ORIGINS`. Compruébalo con:

```bash
curl -s -D - -o /dev/null -X OPTIONS https://<host>/api/search \
  -H 'Origin: https://<usuario>.github.io' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type' | grep -i access-control
```

## Opción E: Northflank (recomendada)

Sandbox gratuito con 20 USD/mes de recursos y **sin dormir el servicio**. Con 0,5 vCPU y 1 GB el
cómputo cuesta ~12 USD/mes; el resto del crédito cubre el egreso a 0,06 USD/GB, unos 130 GB al
mes (26 veces lo que aguantó Render). ffmpeg va cinco veces más rápido que en el plan free de
Render.

1. Crea la cuenta en <https://app.northflank.com/signup>. Pide tarjeta sólo para verificar; el
   Sandbox no cobra mientras no salgas de esos 20 USD.
2. **Create service** → **Build from repository** → autoriza GitHub y elige `Allan506/flac-play`.
   Build type **Dockerfile** (ruta `Dockerfile`) y puerto **12000**.
3. **Resources**: 0,5 vCPU y 1 GB. Si prefieres más tráfico y menos CPU, 0,2 vCPU / 512 MB deja
   ~240 GB de egreso dentro del crédito.
4. Variables: `TRUST_PROXY=2`, `DOWNLOAD_DAILY_LIMIT=25` y, si quieres, `DOWNLOAD_TOKEN` y
   `NETEASE_COOKIE`. `UPSTREAM_API` ya trae valor por defecto.
5. Cada push a `main` reconstruye y publica solo. La URL es
   `https://<puerto>--<servicio>--<proyecto>...code.run`.

Desde la terminal, con un token de *Account settings → API*, todo lo anterior se hace de una vez:

```bash
NORTHFLANK_TOKEN=... npm run deploy:northflank
```

El script crea el proyecto, hace un `PUT` del servicio combinado con el `Dockerfile`, espera el
build, saca el dominio público y comprueba `/api/health`. Admite `NF_PROJECT`, `NF_SERVICE`,
`NF_PLAN`, `NF_REGION`, `NF_BRANCH` y `NF_ACCOUNT`.

## Opción F: Koyeb (sin riesgo de cobro)

La instancia free es gratis para siempre y no se factura nunca: 0,1 vCPU, 512 MB y 100 GB de
egreso al mes. Es la misma CPU que el plan free de Render, con 20 veces más tráfico y sin
suspensión por cuota.

Los 0,1 vCPU dan para ffmpeg con holgura, medido en este repo con un FLAC de 4 minutos: el
transcode completo tarda 709 ms en una CPU entera, decodificar 36 s para el análisis de espectro
42 ms y `ffprobe` 4 ms, con 23 MB de RSS. A 0,1 vCPU son ~7 s de transcode y 0,4 s de análisis:
el cuello de botella es la descarga de 47 MB, no la CPU.

[![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?type=git&repository=github.com/Allan506/flac-play&branch=main&name=flac-play&builder=dockerfile&instance_type=free&regions=fra&ports=12000;http;/&env%5BTRUST_PROXY%5D=2&env%5BDOWNLOAD_DAILY_LIMIT%5D=25)

El botón abre Koyeb con todo relleno: repositorio, rama `main`, builder **Dockerfile**, puerto
**12000**, instancia **Free** en Frankfurt y las variables `TRUST_PROXY=2` y
`DOWNLOAD_DAILY_LIMIT=25`. Sólo hay que entrar con GitHub y confirmar.

A mano: <https://app.koyeb.com> → **Create Service** → **GitHub** → `Allan506/flac-play`, builder
**Dockerfile**, puerto **12000**, instancia **Free**. El autodespliegue viene activado: cada push a
`main` reconstruye el servicio.

## Opción G: Oracle Cloud Always Free (máxima potencia)

4 OCPU Ampere y 24 GB de RAM gratis para siempre, con 10 TB de egreso al mes. Es la opción más
holgada, pero la VM la mantienes tú:

1. Cuenta en <https://cloud.oracle.com> y una instancia **VM.Standard.A1.Flex** (ARM, Ubuntu)
   con 4 OCPU y 24 GB.
2. En la VM: `git clone https://github.com/Allan506/flac-play.git && cd flac-play &&
   docker compose up -d --build`.
3. Autodespliegue con un flujo de GitHub Actions que entre por SSH y repita `git pull &&
   docker compose up -d --build` (pídelo y se añade al repo).

## Comprobaciones tras desplegar

```bash
curl -s https://<host>/api/health
curl -s -X POST https://<host>/api/search -H 'Content-Type: application/json' \
  -d '{"platform":"kuwo","keyword":"adele","page":1}' | head -c 200
```

La segunda debe devolver `"code":0` con pistas. Si devuelve `UPSTREAM_UNAVAILABLE`, el problema
está en `UPSTREAM_API`, no en el despliegue.

## Vercel (plan Hobby: gratis, sin tarjeta, 100 GB/mes)

Vercel sirve la app entera —frontend estático y API— en un solo dominio, y su plan gratuito da
100 GB de transferencia al mes (20 veces los 5 GB de Render), 300 s de duración por función y
respuestas en `streaming` sin el tope de 4,5 MB. No pide tarjeta.

1. Crea el proyecto la primera vez:
   ```bash
   export VERCEL_TOKEN=...   # https://vercel.com/account/tokens
   npm run deploy:vercel
   ```
   (o importa `Allan506/flac-play` desde el panel; `vercel.json` ya trae build, rewrites y límites)
2. No hacen falta variables de entorno: con `VERCEL=1` la app usa `/tmp` para los archivos
   temporales y busca `ffmpeg`/`ffprobe` en `./bin`, que `scripts/vercel-prepare.sh` rellena
   durante el build (los paquetes completos pesan 413 MB y el límite de la función es 250 MB).
3. Comprueba `https://<proyecto>.vercel.app/api/health`: debe responder `tools.ffmpeg: true`.

Detalles que importan en serverless:

- `api/index.mjs` importa la misma app Express; `server/index.mjs` no abre puerto cuando existe
  `VERCEL`, así que una sola base de código sirve para Render, Docker y Vercel.
- El frontend se compila con base `/` y llama a `/api` en el mismo dominio: sin CORS ni
  `VITE_API_BASE`.
- `maxDuration` está en 300 s porque una descarga con rescate puede tardar ~60 s en verificar.
- El límite de 250 MB por función es el que obliga a copiar sólo los binarios de Linux.

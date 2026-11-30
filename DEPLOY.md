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

| Host | Gratis | Recursos | Egreso | Autodespliegue |
| --- | --- | --- | --- | --- |
| **Hugging Face Spaces** | sí | 2 vCPU, 16 GB | incluido | GitHub Action (`deploy-hf.yml`) |
| Render (plan free) | sí | 0,1 vCPU, 512 MB | 5 GB/mes → suspensión | nativo (Blueprint) |
| Koyeb (free) | sí | 0,1 vCPU, 512 MB | 100 GB/mes | nativo |
| Fly.io | no | elige tú | 100 GB gratis al mes | `fly deploy` |
| VPS propio | no | elige tú | depende | docker compose + Actions |

Render se quedó sin los 5 GB del plan gratuito y suspendió el servicio. Para el backend lo más
cómodo y gratis es **Hugging Face Spaces** (2 vCPU y 16 GB, con el egreso incluido); el frontend
gratis e ilimitado va en **Cloudflare Pages** o GitHub Pages.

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
| `TRUST_PROXY` | `1` | Saltos de proxy de confianza para `req.ip`. Con el proxy de Spaces usa `2`; si no, la cuota diaria cuenta a todos los usuarios en el mismo cubo. |
| `DOWNLOAD_TOKEN` | vacío | Clave compartida que `/api/download` exige en `X-Download-Token`. |
| `DOWNLOAD_DAILY_LIMIT` | `25` | Descargas por IP y día (`0` desactiva el tope). |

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

## Opción E: Hugging Face Spaces (gratis, 2 vCPU / 16 GB, autodespliegue)

Un Space Docker ejecuta el `Dockerfile` del repo tal cual: trae ffmpeg y ffprobe y no hay que
adaptar nada salvo el puerto, que ya se declara en `deploy/huggingface/README.frontmatter.md`
(`app_port: 12000`).

1. Crea el Space en <https://huggingface.co/new-space>: SDK **Docker**, plantilla *Blank*,
   hardware **CPU basic (gratis)**. Nombre sugerido: `flac-play`.
2. Crea un token con permiso *write* en <https://huggingface.co/settings/tokens>.
3. En el repo de GitHub, *Settings* → *Secrets and variables* → *Actions*: secreto `HF_TOKEN`
   y variable `HF_SPACE` con `usuario/flac-play`. El flujo `.github/workflows/deploy-hf.yml`
   empuja cada push a `main` al Space, que reconstruye la imagen solo.
4. Primera publicación manual (opcional):

   ```bash
   HF_TOKEN=hf_... HF_SPACE=usuario/flac-play npm run deploy:hf
   ```

5. En el Space, *Settings* → *Variables and secrets*: `TRUST_PROXY=2`, y si quieres
   `DOWNLOAD_TOKEN`, `DOWNLOAD_DAILY_LIMIT`, `NETEASE_COOKIE` o `UPSTREAM_API`.

La API queda en `https://<usuario>-<space>.hf.space`. Compila el frontend con
`VITE_API_BASE=https://<usuario>-<space>.hf.space` (`npm run publish:cloudflare` o
`npm run publish:pages`).

Los Spaces gratuitos se duermen tras 48 h sin visitas y despiertan en la primera petición
(unos 30 s), mucho menos agresivo que los 15 min de Render. El egreso va incluido en el plan.

## Comprobaciones tras desplegar

```bash
curl -s https://<host>/api/health
curl -s -X POST https://<host>/api/search -H 'Content-Type: application/json' \
  -d '{"platform":"kuwo","keyword":"adele","page":1}' | head -c 200
```

La segunda debe devolver `"code":0` con pistas. Si devuelve `UPSTREAM_UNAVAILABLE`, el problema
está en `UPSTREAM_API`, no en el despliegue.

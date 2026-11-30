#!/usr/bin/env bash
set -euo pipefail

API="https://api.northflank.com/v1"
TOKEN="${NORTHFLANK_TOKEN:-${NF_TOKEN:-}}"
PROJECT="${NF_PROJECT:-flac-play}"
SERVICE="${NF_SERVICE:-flac-play}"
PLAN="${NF_PLAN:-nf-compute-50}"
REGION="${NF_REGION:-europe-west}"
REPO="${NF_REPO:-https://github.com/Allan506/flac-play}"
BRANCH="${NF_BRANCH:-main}"
ACCOUNT="${NF_ACCOUNT:-Allan506}"
PORT="${NF_PORT:-12000}"

if [ -z "$TOKEN" ]; then
  echo "Falta NORTHFLANK_TOKEN. Crea un token en Northflank → Account settings → API." >&2
  exit 1
fi

api() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" -H "Authorization: Bearer $TOKEN" \
      -H 'Content-Type: application/json' --data "$body" "$API$path"
  else
    curl -sS -X "$method" -H "Authorization: Bearer $TOKEN" "$API$path"
  fi
}

status_code() {
  curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$API$1"
}

echo "== Proyecto $PROJECT"
if [ "$(status_code "/projects/$PROJECT")" != "200" ]; then
  api POST /projects "{\"name\":\"$PROJECT\",\"description\":\"FLAC Play API\",\"region\":\"$REGION\"}" \
    | jq -e '.data.id' >/dev/null || { echo "No se pudo crear el proyecto" >&2; exit 1; }
  echo "creado"
else
  echo "ya existe"
fi

echo "== Servicio $SERVICE (plan $PLAN)"
payload=$(jq -n \
  --arg name "$SERVICE" \
  --arg plan "$PLAN" \
  --arg repo "$REPO" \
  --arg branch "$BRANCH" \
  --arg account "$ACCOUNT" \
  --argjson port "$PORT" \
  '{
    name: $name,
    description: "FLAC Play API",
    billing: { deploymentPlan: $plan },
    deployment: { instances: 1, docker: { configType: "default" } },
    ports: [{ name: "http", internalPort: $port, public: true, protocol: "HTTP" }],
    buildSource: "git",
    vcsData: { projectUrl: $repo, projectType: "github", accountLogin: $account, projectBranch: $branch },
    buildSettings: {
      dockerfile: {
        buildEngine: "buildkit",
        dockerFilePath: "/Dockerfile",
        dockerWorkDir: "/",
        buildkit: { useCache: true, cacheStorageSize: 16384 }
      }
    },
    runtimeEnvironment: {
      NODE_ENV: "production",
      TRUST_PROXY: "2",
      DOWNLOAD_DAILY_LIMIT: "25"
    },
    healthChecks: [{
      protocol: "HTTP", type: "readinessProbe", path: "/api/health", port: $port,
      initialDelaySeconds: 20, periodSeconds: 30, timeoutSeconds: 5,
      failureThreshold: 3, successThreshold: 1
    }]
  }')

created=$(api PUT "/projects/$PROJECT/services/combined" "$payload")
if ! echo "$created" | jq -e '.data.id' >/dev/null 2>&1; then
  echo "$created" | jq -r '.error.message // .' >&2
  exit 1
fi
echo "servicio listo"

echo "== Build"
for _ in $(seq 1 120); do
  build=$(api GET "/projects/$PROJECT/services/$SERVICE/build")
  state=$(echo "$build" | jq -r '.data.build.status // "PENDING"')
  case "$state" in
    SUCCESS) echo "build SUCCESS"; break ;;
    FAILURE|ABORTED|CRASHED|SUBMISSION_FAILURE|UNSCHEDULABLE)
      echo "build $state" >&2
      echo "$build" | jq -r '.data.build.message // empty' >&2
      exit 1 ;;
    *) printf '.' ; sleep 10 ;;
  esac
done
[ "$state" = "SUCCESS" ] || { echo " el build no terminó a tiempo" >&2; exit 1; }

echo
echo "== Esperando despliegue"
url=""
for _ in $(seq 1 60); do
  url=$(api GET "/projects/$PROJECT/services/$SERVICE/ports" | jq -r '.data.ports[]? | select(.public == true) | .dns' | head -n1)
  [ -n "$url" ] && [ "$url" != "null" ] && break
  sleep 5
done
[ -n "$url" ] && [ "$url" != "null" ] || { echo "sin dominio público todavía" >&2; exit 1; }

echo "API: https://$url"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 10 "https://$url/api/health" | jq -e '.data.status == "ok"'; then
    echo "saludable"
    exit 0
  fi
  sleep 10
done
echo "el servicio no responde en /api/health" >&2
exit 1

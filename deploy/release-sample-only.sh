#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
COMPOSE_FILE="$ROOT/docker-compose.production.yml"
COMPOSE="docker compose -f $COMPOSE_FILE"
PUBLISHED=0

cleanup() {
  if [ "$PUBLISHED" -ne 1 ]; then
    $COMPOSE --profile public stop caddy >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

cd "$ROOT"
$COMPOSE config --quiet
$COMPOSE pull

# 先撤下公网入口，只启动私网应用和病毒扫描依赖。
$COMPOSE --profile public stop caddy >/dev/null 2>&1 || true
$COMPOSE up -d --no-build clamav clamav-http app
$COMPOSE exec -T app npm run db:migrate

# 正式证据、数据残留与外部依赖必须在 Caddy 启动前全部通过。
$COMPOSE exec -T app npm run prod:check:sample-only
$COMPOSE exec -T -e DEPLOY_CHECK_PHASE=prepublish app npm run deploy:check

$COMPOSE --profile public up -d --no-build caddy
$COMPOSE exec -T -e DEPLOY_CHECK_PHASE=published app npm run deploy:check
PUBLISHED=1

echo "sample-only release published after strict gates passed"

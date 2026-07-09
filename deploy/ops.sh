#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
COMMAND=${1:-}
if [ -f "$ROOT/.env" ]; then
  set -a
  . "$ROOT/.env"
  set +a
fi
: "${APP_IMAGE_DIGEST:?APP_IMAGE_DIGEST is required}"
IMAGE="${APP_IMAGE_REPOSITORY:-quchuang-invoice}@${APP_IMAGE_DIGEST}"
ENV_FILE="$ROOT/server/.env.production.local"
BACKUP_DIR="$ROOT/server/backups"

if [ ! -f "$ENV_FILE" ]; then
  echo "missing $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

case "$COMMAND" in
  backup)
    docker run --rm --user 0 \
      --env-file "$ENV_FILE" \
      -e BACKUP_DIR="$BACKUP_DIR" \
      -v /var/run/docker.sock:/var/run/docker.sock \
      -v "$BACKUP_DIR:$BACKUP_DIR" \
      "$IMAGE" npm run backup:production
    ;;
  cleanup)
    docker run --rm \
      --env-file "$ENV_FILE" \
      "$IMAGE" npm run hot-data:cleanup
    ;;
  restore)
    : "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"
    : "${RESTORE_OBJECT_PREFIX:?RESTORE_OBJECT_PREFIX is required}"
    if [ -n "${RESTORE_BACKUP_URI:-}" ]; then
      RESTORE_BACKUP_DIR=${RESTORE_BACKUP_DIR:-"$BACKUP_DIR/restore-$(date -u +%Y%m%dT%H%M%SZ)"}
      export RESTORE_BACKUP_DIR
      mkdir -p "$RESTORE_BACKUP_DIR"
      docker run --rm --user 0 \
        --env-file "$ENV_FILE" \
        -e RESTORE_BACKUP_URI \
        -e RESTORE_BACKUP_DIR \
        -e RESTORE_DATABASE_URL \
        -e RESTORE_OBJECT_PREFIX \
        -e RESTORE_CONFIRM_ISOLATED=1 \
        -v /var/run/docker.sock:/var/run/docker.sock \
        -v "$RESTORE_BACKUP_DIR:$RESTORE_BACKUP_DIR" \
        "$IMAGE" npm run restore:production
    else
      : "${RESTORE_BACKUP_DIR:?RESTORE_BACKUP_DIR or RESTORE_BACKUP_URI is required}"
      docker run --rm --user 0 \
        --env-file "$ENV_FILE" \
        -e RESTORE_BACKUP_DIR \
        -e RESTORE_DATABASE_URL \
        -e RESTORE_OBJECT_PREFIX \
        -e RESTORE_CONFIRM_ISOLATED=1 \
        -v /var/run/docker.sock:/var/run/docker.sock \
        -v "$RESTORE_BACKUP_DIR:$RESTORE_BACKUP_DIR:ro" \
        "$IMAGE" npm run restore:production
    fi
    ;;
  *)
    echo "usage: sh deploy/ops.sh backup|cleanup|restore" >&2
    exit 2
    ;;
esac

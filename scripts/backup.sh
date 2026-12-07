#!/usr/bin/env sh
# Backup lógico de Postgres. Programar en cron (03:00 recomendado).
# Uso: DATABASE_URL=postgres://... ./scripts/backup.sh [/ruta/destino]
set -eu

DEST="${1:-.}"
STAMP="$(date +%F-%H%M)"
OUT="${DEST}/sistema-hoteles-${STAMP}.dump"

pg_dump -Fc "${DATABASE_URL:?DATABASE_URL required}" -f "${OUT}"
echo "backup written: ${OUT}"

ls -1t "${DEST}"/sistema-hoteles-*.dump 2>/dev/null | tail -n +8 | xargs -r rm --
echo "retention: keeping last 7 dumps"

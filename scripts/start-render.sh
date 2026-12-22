#!/bin/sh
set -e
cd "$(dirname "$0")/.."
DB="${LNH_DB_PATH:-data/licitacoes.sqlite}"
mkdir -p "$(dirname "$DB")"
if [ ! -f "$DB" ] && [ -f data/seed.sqlite.gz ]; then
  gunzip -c data/seed.sqlite.gz > "$DB"
fi
export BETA_MODE=1 HOST=${HOST:-0.0.0.0} PORT=${PORT:-10000}
exec npx tsx src/web.ts

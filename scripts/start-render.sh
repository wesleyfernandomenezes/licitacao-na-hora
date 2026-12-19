#!/bin/sh
set -e
cd "$(dirname "$0")/.."
if [ ! -f data/licitacoes.sqlite ]; then gunzip -c data/seed.sqlite.gz > data/licitacoes.sqlite; fi
export BETA_MODE=1 HOST=${HOST:-0.0.0.0} PORT=${PORT:-10000}
exec npx tsx src/web.ts

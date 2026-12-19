#!/usr/bin/env bash
# Coleta diária do PNCP (dias úteis). Idempotente: o coletor faz upsert; flock evita sobreposição.
# Cron sugerido (UTC): 0 9 * * 1-5 /workspace/licitacoes/app/scripts/coleta-diaria.sh
set -euo pipefail
APP=/workspace/licitacoes/app
LOG="$APP/logs/coleta-diaria.log"
mkdir -p "$APP/logs"
exec 9>"$APP/logs/coleta-diaria.lock"
flock -n 9 || { echo "$(date -u +%FT%TZ) já em execução, saindo" >>"$LOG"; exit 0; }
export PATH="/usr/local/lib/nodejs/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
cd "$APP"
hoje=$(TZ=America/Sao_Paulo date +%F)
dow=$(TZ=America/Sao_Paulo date +%u)
hora=$(TZ=America/Sao_Paulo date +%H)
dias=()
# Manhã de dia útil: fecha também o dia anterior (publicações da tarde/noite).
if [ "$dow" -le 5 ] && [ "$hora" -lt 12 ]; then dias+=("$(TZ=America/Sao_Paulo date -d yesterday +%F)"); fi
dias+=("$hoje")
for d in "${dias[@]}"; do
  echo "$(date -u +%FT%TZ) início $d" >>"$LOG"
  if npm run --silent collect -- "$d" >>"$LOG" 2>&1; then echo "$(date -u +%FT%TZ) ok $d" >>"$LOG"
  else echo "$(date -u +%FT%TZ) FALHA $d" >>"$LOG"; fi
done

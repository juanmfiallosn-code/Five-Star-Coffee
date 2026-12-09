#!/usr/bin/env sh
# Genera env.js a partir de variables de entorno (local, Netlify, Vercel, CI…).
#   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_ANON_KEY=eyJ... ./scripts/generate-env.sh
# También lee un archivo .env en la raíz del proyecto si existe.
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
: "${SUPABASE_URL:?Falta la variable SUPABASE_URL}"
: "${SUPABASE_ANON_KEY:?Falta la variable SUPABASE_ANON_KEY}"
BUCKET="${SUPABASE_STORAGE_BUCKET:-insumos}"
cat > env.js <<JS
// Archivo generado por scripts/generate-env.sh — no editar ni versionar.
window.__ENV__ = {
  SUPABASE_URL: "${SUPABASE_URL}",
  SUPABASE_ANON_KEY: "${SUPABASE_ANON_KEY}",
  SUPABASE_STORAGE_BUCKET: "${BUCKET}"
};
JS
echo "env.js generado para ${SUPABASE_URL}"

#!/usr/bin/env bash
# Smoke test of the TypeScript app: start it, wait for /health and /, then stop.
#   packaging/smoke.sh ./AutonomousAgent
#   packaging/smoke.sh bun src/server.ts
set -euo pipefail
if [ "$#" -lt 1 ]; then
  echo "usage: packaging/smoke.sh <command> [args...]" >&2
  exit 2
fi
PORT="${SMOKE_PORT:-8799}"
HOME_DIR="$(mktemp -d)"
export PORT APP_PORT="$PORT"
export AGENT_STATE="${AGENT_STATE:-$HOME_DIR/state}"
unset AGENT_PROVIDER GROQ_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY || true
"$@" > "$HOME_DIR/launcher.log" 2>&1 &
PID=$!
ok=""
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$PORT/health" -o "$HOME_DIR/health.json" 2>/dev/null; then ok=1; break; fi
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 1
done
cat "$HOME_DIR/launcher.log" || true
stop() {
  kill "$PID" 2>/dev/null || true
  if command -v taskkill >/dev/null 2>&1; then taskkill //F //T //IM "$(basename "$1")" >/dev/null 2>&1 || true; fi
  wait "$PID" 2>/dev/null || true
}
if [ -z "$ok" ]; then stop "$1"; echo "FAIL: /health did not answer"; exit 1; fi
cat "$HOME_DIR/health.json"; echo
grep -Eq '"status": ?"ok"' "$HOME_DIR/health.json"
code="$(curl -s -o $HOME_DIR/index.html -w '%{http_code}' "http://127.0.0.1:$PORT/")"
if [ "$code" != 200 ]; then stop "$1"; echo "FAIL: / returned $code"; exit 1; fi
stop "$1"
echo "smoke OK"

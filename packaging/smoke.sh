#!/usr/bin/env bash
# Smoke test of the TypeScript app: start it, wait for /health and /, then stop.
#   packaging/smoke.sh ./AutonomousAgent
#   packaging/smoke.sh bun src/server.ts
# A compiled binary (first argument is a file) is run from an EMPTY folder, like the installed app with no skills/
# next to it, and /skills must list the built-in skills: they are inside the binary. SMOKE_SKILLS="a b" overrides the
# names; SMOKE_SKILLS="" turns the check off.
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
if [ -z "${SMOKE_SKILLS+x}" ] && [ -f "$1" ]; then SMOKE_SKILLS="whatsapp-recap code-review research release-notes"; fi
RUN_DIR="$PWD"
if [ -n "${SMOKE_SKILLS:-}" ]; then
  RUN_DIR="$HOME_DIR/empty"; mkdir -p "$RUN_DIR"
  BIN="$1"; shift
  case "$BIN" in */*) BIN="$(cd "$(dirname "$BIN")" && pwd)/$(basename "$BIN")" ;; esac
  set -- "$BIN" "$@"
fi
( cd "$RUN_DIR" && exec "$@" ) > "$HOME_DIR/launcher.log" 2>&1 &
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
if [ -n "${SMOKE_SKILLS:-}" ]; then
  curl -fsS "http://127.0.0.1:$PORT/skills" -o "$HOME_DIR/skills.json"
  for name in $SMOKE_SKILLS; do
    if ! grep -Eq "\"name\": ?\"$name\"" "$HOME_DIR/skills.json"; then
      stop "$1"; echo "FAIL: built-in skill '$name' is missing from /skills"; cat "$HOME_DIR/skills.json"; exit 1
    fi
  done
  echo "built-in skills OK: $SMOKE_SKILLS"
fi
stop "$1"
echo "smoke OK"

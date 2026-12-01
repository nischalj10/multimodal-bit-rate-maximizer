#!/bin/sh
set -eu
cd "$(dirname "$0")"
hosted_url='https://science.nisch.al'
usage() {
  echo "Usage: ./run.sh [--local [--gemini-api-key=KEY] | --hosted | --click-only]" >&2
  exit 2
}
launch_mode=''
local_api_key=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --local|--hosted|--click-only)
      [ -z "$launch_mode" ] || usage
      launch_mode=$1 ;;
    --gemini-api-key|--gemini-api-key=*)
      [ -z "$local_api_key" ] || usage
      if [ "$1" = --gemini-api-key ]; then
        shift
        case "${1:-}" in ''|--*) usage ;; esac
        local_api_key=$1
      else
        local_api_key=${1#*=}
        [ -n "$local_api_key" ] || usage
      fi ;;
    *) usage ;;
  esac
  shift
done
if [ -n "$local_api_key" ] && [ "$launch_mode" != --local ]; then usage; fi

case "$launch_mode" in
  --click-only) ;;
  --hosted)
    echo "Play at $hosted_url"
    if command -v open >/dev/null 2>&1; then open "$hosted_url" 2>/dev/null || true
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$hosted_url" 2>/dev/null || true
    fi
    exit 0 ;;
  ""|--local)
    if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
      echo "Local voice play requires Node.js 20 or newer. Use ./run.sh --hosted to play in your browser." >&2
      exit 1
    fi
    if [ "$launch_mode" != --local ]; then
      echo "Serving the game locally. Speech grading and session recordings use $hosted_url."
      exec node server/local.mjs --hosted-backend
    fi
    if [ -z "${local_api_key:-${GEMINI_API_KEY:-}}" ]; then
      echo "Supply --gemini-api-key=KEY or set GEMINI_API_KEY for local grading." >&2
      exit 1
    fi
    if [ ! -f dist/gridspeak.zip ] && command -v python3 >/dev/null 2>&1; then python3 server/build.py; fi
    if [ -n "$local_api_key" ]; then export GEMINI_API_KEY="$local_api_key"; fi
    exec node server/local.mjs ;;
esac
exec python3 - <<'PY'
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import webbrowser

public = Path.cwd() / "dist"
handler = partial(SimpleHTTPRequestHandler, directory=str(public))
with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    url = f"http://127.0.0.1:{server.server_port}/?mode=click"
    print(f"Open {url} to play. Press Ctrl+C to stop.", flush=True)
    try:
        webbrowser.open(url)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
PY

#!/bin/sh
set -eu
cd "$(dirname "$0")"
hosted_url='https://gridpoint-science.nischal-1fb.workers.dev'
case "${1:-}" in
  --click-only) ;;
  ""|--local)
    if [ "${1:-}" = --local ] && [ -n "${GEMINI_API_KEY:-}" ]; then
      if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
        echo "Local voice mode requires Node.js 20 or newer." >&2
        exit 1
      fi
      if [ ! -f dist/gridpoint.zip ] && command -v python3 >/dev/null 2>&1; then python3 server/build.py; fi
      exec node server/local.mjs
    fi
    if [ "${1:-}" = --local ]; then
      echo "Set GEMINI_API_KEY in your shell for local voice grading, or run ./run.sh to open the hosted game." >&2
      exit 1
    fi
    echo "Play at $hosted_url"
    if command -v open >/dev/null 2>&1; then open "$hosted_url" 2>/dev/null || true
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$hosted_url" 2>/dev/null || true
    fi
    exit 0 ;;
  *) echo "Usage: ./run.sh [--local | --click-only]" >&2; exit 2 ;;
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

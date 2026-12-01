from base64 import b64encode
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import json

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
types = {
    "index.html": "text/html; charset=utf-8", "style.css": "text/css; charset=utf-8",
    "game.js": "text/javascript", "engine.mjs": "text/javascript", "voice.mjs": "text/javascript",
    **{name: "text/javascript" for name in ("pcm.mjs", "pause-client.mjs", "pause-cuts.mjs", "pause-worker.mjs")},
    "audio-worklet.js": "text/javascript", "mark.svg": "image/svg+xml",
    "recording-file.mjs": "text/javascript", "recording-ui.mjs": "text/javascript",
}
images = ("guide-find.png", "guide-zero.png", "guide-next.png")
files = [f"dist/{name}" for name in (*types, *images)] + [
    "run.sh", "README.md", "image.png", "package.json", "server/decision.mjs", "server/http.mjs", "server/local.mjs", "server/hosted-api.mjs", "server/build.py",
    "server/recordings.mjs", "server/local-recordings.mjs", "server/vad-assets.json",
    "server/vendor-notices/onnxruntime.txt", "server/vendor-notices/silero.txt"
]
files.extend(str(path.relative_to(root)) for path in sorted((root / "tests").glob("*.test.mjs")))
with ZipFile(dist / "gridspeak.zip", "w") as bundle:
    for name in files:
        entry = ZipInfo("GridSpeak/" + name, (2026, 1, 1, 0, 0, 0))
        entry.external_attr = (0o100755 if name == "run.sh" else 0o100644) << 16
        bundle.writestr(entry, (root/name).read_bytes(), compress_type=ZIP_DEFLATED)

assets = {"/" + name: {"type": mime, "data": (dist/name).read_text()} for name, mime in types.items()}
for name in (*images, "gridspeak.zip"):
    mime = "application/zip" if name.endswith(".zip") else "image/png"
    assets["/" + name] = {"type": mime, "binary": True, "data": b64encode((dist/name).read_bytes()).decode()}
server = dist / "server"
server.mkdir(exist_ok=True)
modules = ["dist/recording-file.mjs", "server/decision.mjs", "server/recordings.mjs", "server/http.mjs"]
source = "\n".join(line for name in modules for line in (root/name).read_text().splitlines() if not line.startswith("import "))
(server/"index.js").write_text(source + "\nexport default gameServer(voiceAPI,recordingAPI,recordingMCP," + json.dumps(assets, ensure_ascii=True) + ");\n")

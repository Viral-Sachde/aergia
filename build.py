"""Builds Aergia from src/:
  extension/          Chrome, Edge, Brave (Manifest V3)
  extension-firefox/  Firefox (Manifest V2)
  site/app/           the web app for folders, served with the landing page
  dist/               zips for a GitHub release
Run `cargo build` first if engine/ changed: see README."""
import json
import shutil
import subprocess
import sys
import zipfile
import hashlib
import re
from pathlib import Path

ROOT = Path(__file__).parent
VERSION = "1.2.2"
WASM = ROOT / "engine/target/wasm32-unknown-unknown/release/aergia_engine.wasm"

if "--engine" in sys.argv:
    subprocess.run(["cargo", "build", "--release", "--target", "wasm32-unknown-unknown"], cwd=ROOT / "engine", check=True)
    shutil.copy(WASM, ROOT / "src/engine.wasm")

HOSTS = ["https://photos.google.com/*", "https://*.googleusercontent.com/*", "https://*.usercontent.google.com/*"]
CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
BASE = {"name": "Aergia", "short_name": "Aergia", "version": VERSION,
        "description": "Keep the one that matters. Clean up Google Photos or a folder of photos: compare similar shots, delete with undo, and compress."}
ICONS = {"48": "icon.svg", "96": "icon.svg"}
FIREFOX = dict(BASE, manifest_version=2, icons=ICONS, content_security_policy=CSP,
               browser_specific_settings={"gecko": {"id": "aergia@local", "strict_min_version": "140.0",
                                                   "data_collection_permissions": {"required": ["none"], "optional": ["technicalAndInteraction"]}}},
               permissions=["scripting", "storage"] + HOSTS, background={"scripts": ["background.js"]},
               browser_action={"default_title": "Open Aergia", "default_icon": ICONS, "default_area": "navbar"})
CHROME = dict(BASE, manifest_version=3, minimum_chrome_version="120", permissions=["scripting", "storage"],
              host_permissions=HOSTS, background={"service_worker": "background.js"}, action={"default_title": "Open Aergia"},
              content_security_policy={"extension_pages": CSP})

# Every file asks for the others by version, so a browser can never mix old and new ones it has kept.
STAMP = hashlib.sha256(b"".join(f.read_bytes() for f in sorted((ROOT / "src").rglob("*")) if f.is_file() and f.name != ".DS_Store")).hexdigest()[:8]


def stamp(folder):
    page = folder / "app.html"
    page.write_text(re.sub(r'((?:href|src)="[\w-]+\.(?:css|js))"', rf'\1?v={STAMP}"', page.read_text()))
    for f in folder.glob("*.js"):
        f.write_text(re.sub(r"((?:from |import\(|new URL\()'\./[\w-]+\.(?:js|wasm))'", rf"\1?v={STAMP}'", f.read_text()))


skip = shutil.ignore_patterns(".DS_Store")
dist = ROOT / "dist"
shutil.rmtree(dist, ignore_errors=True)
dist.mkdir()
for folder, manifest, zipname in (("extension-firefox", FIREFOX, "aergia-firefox.zip"), ("extension", CHROME, "aergia-chrome.zip")):
    out = ROOT / folder
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(ROOT / "src", out, ignore=skip)
    stamp(out)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    with zipfile.ZipFile(dist / zipname, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(out.rglob("*")):
            if f.is_file():
                z.write(f, f.relative_to(out))
    print("built", out, "and", dist / zipname)

app = ROOT / "site/app"
shutil.rmtree(app, ignore_errors=True)
shutil.copytree(ROOT / "src", app, ignore=shutil.ignore_patterns(".DS_Store", "background.js"))
stamp(app)
(app / "app.html").rename(app / "index.html")
print("built", app)

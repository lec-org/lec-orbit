"""python example-extensions/build.py desktop-pet (or floating-ball)"""
from pathlib import Path
from subprocess import run
from sys import argv
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json

root = Path(__file__).resolve().parent
for app in argv[1:] or sorted(path.name for path in root.iterdir() if (path / "orbit.manifest.json").is_file()):
    if app not in ("desktop-pet", "floating-ball"):
        raise SystemExit("Expected desktop-pet or floating-ball")
    source = root / app
    manifest = source / "orbit.manifest.json"
    package = json.loads(manifest.read_text(encoding="utf8"))
    dest = root / "dist" / app
    dest.mkdir(exist_ok=True, parents=True)
    run(["bun", "build", str(source / "app.js"), "--target=browser",
         "--minify", "--outfile", str(dest / "app.js")], check=True)
    with ZipFile(dest.parent / f"{package['id']}.lecapp", "w", ZIP_DEFLATED) as archive:
        files = [manifest, source / "index.html", root / "overlay.css", dest / "app.js"]
        for file in [*files, *sorted(source.glob("*.css"))]:
            data = file.read_bytes()
            if file.parent != dest:
                (dest / file.name).write_bytes(data)
            # Avoid embedding the build clock in the package hash.
            archive.writestr(ZipInfo(file.name), data, compress_type=ZIP_DEFLATED)

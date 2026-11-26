"""Stamp each local script/stylesheet URL in index.html with a hash of the file's contents.

GitHub Pages lets browsers cache files for 10 minutes, so after a deploy a browser can
mix a fresh index.html with a stale app.js or presets.js. With `app.js?v=<hash>` a
changed file gets a new URL. Run before committing (the check mode fails if stale):

    python tools/stamp-assets.py          # rewrite index.html
    python tools/stamp-assets.py --check  # exit 1 if index.html needs restamping
"""
import hashlib, pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent.parent
index = root / "index.html"
html = index.read_text(encoding="utf-8")

def stamp(m):
    attr, path = m.group(1), m.group(2)
    f = root / path
    if not f.is_file():
        return m.group(0)
    h = hashlib.sha256(f.read_bytes()).hexdigest()[:10]
    return f'{attr}="{path}?v={h}"'

new = re.sub(r'\b(src|href)="((?!https?:|//|#)[^"?]+\.(?:js|css|svg|png))(?:\?v=[^"]*)?"', stamp, html)
if "--check" in sys.argv:
    sys.exit(0 if new == html else 1)
if new != html:
    index.write_text(new, encoding="utf-8")
    print("index.html restamped")
else:
    print("index.html already current")

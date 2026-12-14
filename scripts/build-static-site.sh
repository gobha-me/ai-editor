#!/bin/sh
# Assemble the self-contained static web root (no CDN, no runtime npm).
# Usage: sh scripts/build-static-site.sh OUTPUT_DIR
# Requires: vendor/node_modules from "npm ci --ignore-scripts" in vendor/.
# The HTML files stay pristine templates, so the result can be served as-is
# (python3 -m http.server, busybox httpd, nginx) or fed to
# deploy/gitlab-pages/prepare.sh for a CSP-locked intranet Pages site.
set -eu
[ "$#" -eq 1 ] || { echo 'Usage: build-static-site.sh OUTPUT_DIR' >&2; exit 2; }
root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
out=$1
[ ! -e "$out" ] || [ -z "$(ls -A "$out" 2>/dev/null)" ] || { echo "Refusing to write into non-empty $out" >&2; exit 2; }
nm="$root/vendor/node_modules"
[ -x "$nm/.bin/esbuild" ] || { echo 'Run: (cd vendor && npm ci --ignore-scripts) first' >&2; exit 2; }

mkdir -p "$out/vendor"
for d in assets css docs html js plugins swaggers; do cp -R "$root/$d" "$out/$d"; done
cp "$root/CHANGELOG.md" "$out/"
cp "$root/index.html" "$out/classic.html"
cp "$root/workbench.html" "$out/workbench.html"
cp "$root/workbench.html" "$out/index.html"

# Same bundling as the Dockerfile vendor-build stage.
for entry in codemirror preact-htm; do
    "$nm/.bin/esbuild" "$root/vendor/$entry-entry.mjs" --bundle --format=esm --minify \
        --outfile="$out/vendor/$entry-bundle.js" --target=es2020 --tree-shaking=true --log-level=warning
done
cp "$nm/marked/lib/marked.umd.js" "$out/vendor/marked.min.js"
cp "$nm/dompurify/dist/purify.min.js" "$out/vendor/purify.min.js"
cp "$nm/jszip/dist/jszip.min.js" "$out/vendor/jszip.min.js"
cp "$nm/htmx.org/dist/htmx.min.js" "$out/vendor/htmx.min.js"
for f in codemirror-bundle.js preact-htm-bundle.js marked.min.js purify.min.js jszip.min.js htmx.min.js; do
    test -s "$out/vendor/$f" || { echo "Missing vendor asset $f" >&2; exit 1; }
done
echo "Static site written to $out"

#!/bin/sh
# Publish a previous static build. The legacy HTML stays available, but
# Workbench is the root for both unique domains and project subpaths.
set -eu
[ "$#" -eq 1 ] || { echo 'Usage: prepare.sh STATIC_WEBROOT' >&2; exit 2; }
root=$1
here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d "${root%/}/.pages-XXXXXX")
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
test -s "$root/workbench.html" && test -s "$root/classic.html"
for vendor in codemirror-bundle.js preact-htm-bundle.js marked.min.js purify.min.js jszip.min.js htmx.min.js; do
    test -s "$root/vendor/$vendor" || { echo "Missing bundled vendor asset: $vendor" >&2; exit 2; }
done
template() {
    # Require original templates: reusing rendered HTML can leave a stale CSP.
    grep -Fq '<!-- deployment-policy -->' "$root/$1.html" ||
        { echo "Expected pristine $1.html template" >&2; exit 2; }
    INTRANET_ONLY=1 sh "$here/../../render-deployment-index.sh" "$root/$1.html" "$tmp/$1.html" ./
}
template workbench
template classic
cp "$tmp/workbench.html" "$tmp/index.html"
for page in workbench classic index; do mv "$tmp/$page.html" "$root/$page.html"; done

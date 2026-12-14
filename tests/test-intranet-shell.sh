#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
render() { sh render-deployment-index.sh index.html "$1" "$2"; }

INTRANET_ONLY=0 render "$d/default" /tool/
grep -q 'data-deployment="standard"' "$d/default"
grep -q '<base href="/tool/">' "$d/default"
if grep -q 'Content-Security-Policy' "$d/default"; then
    echo 'Unexpected intranet policy in standard mode.' >&2
    exit 1
fi

GITLAB_ORIGIN=https://gitlab.intra LLM_ORIGIN=https://llm.intra:8443 INTRANET_ONLY=1 render "$d/internal" /
grep -q 'data-deployment="intranet"' "$d/internal"
grep -Fq "connect-src 'self' https://gitlab.intra https://llm.intra:8443" "$d/internal"
GITLAB_ORIGIN=https://gitlab.intra LLM_ORIGIN=https://llm.intra:8443 INTRANET_ONLY=1 render "$d/repeat" /
cmp "$d/internal" "$d/repeat"

for invalid in '' 'https://llm.intra/v1' 'https://*.intra' 'https://user@llm.intra' 'https://llm.intra;'; do
    if GITLAB_ORIGIN=https://gitlab.intra LLM_ORIGIN="$invalid" INTRANET_ONLY=1 render "$d/bad" / 2>/dev/null; then
        echo "Accepted invalid LLM origin: $invalid" >&2
        exit 1
    fi
done
test ! -e "$d/bad"
INTRANET_ONLY=0 render "$d/relative" ./
grep -Fq '<base href="./">' "$d/relative"
echo 'Intranet rendering: standard mode, strict origins and repeatability passed.'

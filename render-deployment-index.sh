#!/bin/sh
# Render the immutable app shell for this deployment. Never modify the template.
set -eu
if [ "$#" -ne 3 ]; then
    echo "usage: $0 TEMPLATE OUTPUT BASE_HREF" >&2
    exit 2
fi
template=$1
output=$2
base=$3
case "${INTRANET_ONLY:-0}" in
    0) deployment=standard; policy= ;;
    1)
        deployment=intranet
        # CSP source expressions must be explicit origins: no paths, credentials,
        # wildcards, or characters that could change the policy or HTML.
        for origin in "${GITLAB_ORIGIN:-}" "${LLM_ORIGIN:-}"; do
            if [ -z "$origin" ]; then
                echo 'Intranet mode requires GITLAB_ORIGIN and LLM_ORIGIN.' >&2
                exit 2
            fi
            case "$origin" in *[!a-zA-Z0-9:./-]*) echo 'Invalid service origin.' >&2; exit 2 ;; esac
            if ! printf '%s\n' "$origin" | LC_ALL=C grep -Eq '^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'; then
                echo 'Service origin must be http(s)://hostname[:port] without a path.' >&2
                exit 2
            fi
        done
        policy="<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' $GITLAB_ORIGIN $LLM_ORIGIN; form-action 'self'\">"
        ;;
    *) echo 'INTRANET_ONLY must be 0 or 1.' >&2; exit 2 ;;
esac
case "$base" in ./) ;; /*/) ;; /) ;; *) echo 'Invalid base path.' >&2; exit 2 ;; esac
case "$base" in *[!a-zA-Z0-9/_.-]*) echo 'Invalid base path.' >&2; exit 2 ;; esac

# Only touch the two template markers. Write a separate file so restart is idempotent.
awk -v base="$base" -v mode="$deployment" -v policy="$policy" '
    /^<html lang="en">$/ { print "<html lang=\"en\" data-deployment=\"" mode "\">"; next }
    /<!-- deployment-policy -->/ {
        if (policy != "") print "    " policy
        print "    <base href=\"" base "\">"
        next
    }
    { print }
' "$template" > "$output"

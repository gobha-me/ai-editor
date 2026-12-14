#!/bin/sh
set -e

raw="${BASE_PATH:-/}"
BASE_PATH=$(echo "$raw" | sed 's|/*$||; s|^/*|/|')

if [ "$BASE_PATH" = "/" ]; then
    LOCATION_PATH="/"
    BASE_HREF="/"
    TRY_FALLBACK="/index.html"
    REDIRECT_BLOCK="# root deployment - no redirect needed"
else
    LOCATION_PATH="${BASE_PATH}/"
    BASE_HREF="${BASE_PATH}/"
    TRY_FALLBACK="${BASE_PATH}/index.html"
    REDIRECT_BLOCK="location = ${BASE_PATH} { return 301 ${BASE_PATH}/; }"
fi

case "${WORKBENCH_FIRST:-1}" in
    1) LANDING="workbench.html index.html" ;;
    0) LANDING="index.html workbench.html" ;;
    *) echo 'WORKBENCH_FIRST must be 0 or 1.' >&2; exit 2 ;;
esac

echo "[base-path] BASE_PATH=${BASE_PATH}"
echo "[base-path] BASE_HREF=${BASE_HREF}"

# Render from the pristine template before serving or generating nginx config.
sh /opt/ai-editor/render-deployment-index.sh \
    /opt/ai-editor/index.template.html /usr/share/nginx/html/index.html "$BASE_HREF"
sh /opt/ai-editor/render-deployment-index.sh \
    /opt/ai-editor/workbench.template.html /usr/share/nginx/html/workbench.html "$BASE_HREF"

cp /usr/share/nginx/html/index.html /usr/share/nginx/html/classic.html

# ── 1. Generate nginx config ──
cat > /etc/nginx/conf.d/default.conf <<ENDOFCONF
server {
    listen 8000;
    server_name _;

    gzip on;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml text/markdown;
    gzip_min_length 256;
    gzip_vary on;

    location ${LOCATION_PATH}vendor/ {
        alias /usr/share/nginx/html/vendor/;
        expires 7d;
        add_header Cache-Control "public, immutable";
        add_header X-Content-Type-Options "nosniff" always;
    }

    # Serve docs as text/markdown (not SPA fallback)
    location ${LOCATION_PATH}docs/ {
        alias /usr/share/nginx/html/docs/;
        default_type text/markdown;
        add_header Cache-Control "no-cache, must-revalidate";
        add_header X-Content-Type-Options "nosniff" always;
    }

    location ${LOCATION_PATH} {
        alias /usr/share/nginx/html/;
        index ${LANDING};

        # 1.22.0 — Static assets must NOT fall through to /index.html.
        # The SPA fallback below (\`try_files\` last token) sends every
        # missing path to the welcome HTML, so a missing JS / CSS / SVG
        # resource is served with Content-Type: text/html. Browsers then
        # refuse to register Service Workers ("unsupported MIME type
        # 'text/html'") and silently swap broken assets for the welcome
        # page. The fix is a nested location matching common static
        # extensions that returns 404 cleanly when the file is genuinely
        # missing — diagnosable upstream and doesn't poison the asset
        # contract. See gitea#338 dogfood (Firefox + Chrome) for the
        # incident this resolves.
        location ~* \.(js|mjs|css|svg|png|jpg|jpeg|gif|ico|webp|woff2?|ttf|eot|wasm|map|json)\$ {
            try_files \$uri =404;
            expires -1;
            add_header Cache-Control "no-cache, must-revalidate";
            add_header X-Content-Type-Options "nosniff" always;
        }

        try_files \$uri \$uri/ ${TRY_FALLBACK};
        expires -1;
        add_header Cache-Control "no-cache, must-revalidate";
        add_header X-Frame-Options "SAMEORIGIN" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "strict-origin-when-cross-origin" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    }

    ${REDIRECT_BLOCK}
}
ENDOFCONF

echo "[base-path] nginx config:"
cat /etc/nginx/conf.d/default.conf

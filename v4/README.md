# AI Editor Workbench

Serve this directory with any static HTTP server. From the repository root, `python3 -m http.server --bind 127.0.0.1 8000` serves the shell at `http://127.0.0.1:8000/v4/`. Every asset is bundled here and addressed relative to the shell, so the same files can be mounted under another path without rebuilding them.

At 900px and wider, drag either divider or focus it and use the arrow keys to resize. Home and End move to the limits. Enter or a double-click restores the default widths. The two toolbar buttons toggle the side panels. Below 900px, use the bottom tabs or their Left and Right Arrow keys to switch panels.

Run the source checks with `node --test tests/test-v4-offline-shell.mjs`. Run the nested-path browser checks with `node --test tests/browser-v4-shell.mjs` using the repository's Playwright dependency and an installed Chromium browser.

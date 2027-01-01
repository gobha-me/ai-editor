# AI Editor Workbench

Serve this directory with any static HTTP server. From the repository root, `python3 -m http.server --bind 127.0.0.1 8000` serves the shell at `http://127.0.0.1:8000/v4/`. Every asset is bundled here and addressed relative to the shell, so the same files can be mounted under another path without rebuilding them.

At 900px and wider, drag either divider or focus it and use the arrow keys to resize. Home and End move to the limits. Enter or a double-click restores the default widths. The two toolbar buttons toggle the side panels. Below 900px, use the bottom tabs or their Left and Right Arrow keys to switch panels.

In **Files**, choose **Open workspace**. Browsers with a native folder picker offer **Open folder** with read/write access. Only **Save file** writes an edit back to the selected folder. **Open folder read-only** uses the browser's folder input and shows only folders that contain files. **Import ZIP** opens an editable copy in memory. **Save file** updates that copy, and **Workspace options → Export ZIP** starts a download to keep the changes. You can also export either kind of local folder. Export preserves binary files and any empty directories exposed by the native picker or present in the imported ZIP. The chooser asks before replacing a workspace with unsaved edits or changes saved to a ZIP copy, even after starting a download. Check that your ZIP has downloaded before replacing the workspace or reloading the page.

Folder saves take turns checking the file's bytes and closing the write. A stale save leaves the draft and its previous snapshot available in the editor. Web Locks coordinate participating Editor tabs that share an origin and browser storage partition. Where Web Locks are absent, the Editor queues saves within the current page only. If the browser denies a lock request, the save reports the error. Other origins and external programs are outside this coordination.

The same chooser offers **Open GitHub read-only**, **Open GitLab read-only**, and **Open Gitea read-only**. Enter the provider's API base and a personal access token, then choose **Review destination** and approve it to list repositories or projects. Choose a repository or project and a branch, then open it. The workspace pins the selected branch to its commit, loads the tree, and reads files for preview on demand at that commit. The chooser sends read-only GET requests to the approved API base and keeps connection details in memory. File editing and ZIP export are unavailable for Git workspaces.

Use Tab to reach workspace actions and files, Enter or Space to activate them, and Escape to close the workspace dialog. Opening a file moves focus to its editor or preview heading. **Back to files** returns focus to the selected file.

ZIP import supports single-volume ZIP32 archives with UTF-8 paths and stored or DEFLATE entries. DEFLATE uses the browser's raw decoder. Export writes stored ZIP entries. The workspace accepts up to 1,000 entries and 32 MiB of file data, with an 8 MiB limit per file and a 34 MiB limit on the ZIP itself. Text preview and editing support UTF-8 files up to 1 MiB.

In **Settings → Git Connection**, **Test Connection** displays the validated provider and base. **Approve and test** sends one read-only identity request. Closing Settings clears the draft. For a deployment with a same-origin Git proxy, set the `git-connection-route-prefix` meta tag in `index.html` to its root-relative mount, such as `/intranet/tools/editor/git`. Both relative and absolute same-origin bases must stay under that mount. An empty setting disables same-origin proxy destinations.

From the repository root, run the offline v4 checks with Node 22.

```sh
node --test --test-concurrency=1 tests/test-v4-offline-shell.mjs \
  tests/test-v4-local-workspace.mjs tests/test-v4-git-*.mjs tests/test-v4-workspace-*.mjs
```

On a host that can launch Chromium and bind to loopback, install the locked Playwright dependency and run the nested-path browser checks. The folder save test uses two same-origin tabs, native Web Locks, and synthetic file handles.

```sh
npm ci --prefix vendor --ignore-scripts
./vendor/node_modules/.bin/playwright install chromium
node --test --test-concurrency=1 tests/browser-v4-shell.mjs \
  tests/browser-v4-git-connection.mjs tests/browser-v4-connections.mjs
node --test tests/test-v4-connections.mjs
```

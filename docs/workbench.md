# AI Editor Workbench

The workbench is a static browser app. It does not execute repository code or run a shell, Python, a compiler, or a test process on behalf of a model. The assistant receives text evidence, not a machine. The classic editor still has its own entry point.

## Try it

- **Standalone offline preview:** open `AI-Editor-Offline-Preview.html` directly in Chromium or Edge. No HTTP server or account is needed. Try “What happens if we have zero attempts?” in Review, then open Epic to issues and draft and download the sample issue. Responses are scripted; publishing and network access are disabled by design.
- **Model-only check:** serve the static app from your approved HTTPS web origin. Open **Connections → Sample project (model test)** and enter your OpenAI-compatible base URL (including its version path, often `/v1`) and model ID. Enter a test key directly in the app when needed, not in chat or a PR. This sends built-in sample data, not a private repository. A successful request here tests inference, not GitLab.
- **Local source folder:** select a directory from the browser, then mark the individual files to send to your configured model. A local folder is not a pinned GitLab commit. The app does not open a shell, run the source, or write to the directory.
- **GitLab default branch:** connect the review project and model, then choose source files. Reads use the pinned commit; reconnect to review a newer commit. The epic group is the first segment of the review project path: a review of `org/platform/service` loads epic `42` from `org`, not `org/platform`. Paste requirements if there is no epic to load. Choose the issue’s project within that same top-level group and enter a whole-number weight on each draft. No scale or units are assumed. Review the title, body, weight, destination and optional loaded parent before confirming. GitLab receives the weight and parent in the issue-create request. If the parent cannot be resolved, no issue is submitted. Check any returned verification warning in GitLab rather than retrying the issue.


Paste requirements to draft up to 12 issues. Source files are optional. Review and edit the suggested weights, then use **Copy all as GitLab Markdown** or **Download all (.md)** to take the edited drafts to GitLab without a connection. Paste each issue’s body and any `/weight` quick action into its own GitLab issue.

To review an excerpt, select a file and enter **From line** and **To line**, or use **Find function/table** and **Find** to fill the range from the first matching definition. Select **Include lines** to add the excerpt to model context with its original line numbers. Use **Include file** for whole-file context. Files and excerpts share the four-item limit, and you can remove either using its context chip.

## Intranet deployment

Workbench opens by default in the container. Use **Classic editor** in the header or bookmark `classic.html`. Set `WORKBENCH_FIRST=0` in the container to restore the old landing page.

Use the intranet runtime profile in [INTRANET.md](INTRANET.md), or configure the prebuilt static web root equivalently. The browser needs access to the static origin and the configured GitLab and inference origins only. Trust the internal TLS certificates; both APIs must accept browser requests from the app origin. Allow only the headers they need: GitLab `PRIVATE-TOKEN` and JSON; inference `Authorization` when a key is set and JSON. No public reverse proxy is needed or provided. If off-origin requests are not allowed in your environment, have your intranet administrator set up an approved route; do not weaken the browser or pass the tokens to a public proxy.

Do not point a work instance at an external model without approval. No files are sent merely by opening the app or selecting a folder. Marked excerpts, the prompt, and recent review turns go to the selected model endpoint. Tokens, drafts and review conversation are tab-memory only. Save drafts before closing or switching sources. The offline preview cannot be used to test a live provider.

## GitLab Pages

The optional prebuilt distribution ZIP contains `.gitlab-ci.yml` and `public/`. See [the Pages guide](../deploy/gitlab-pages/README.md). GitLab Pages serves the browser app; it does not proxy either API.

## Maintainer checks

`node scripts/build-workbench-preview.mjs /path/to/AI-Editor-Offline-Preview.html` builds the single-file preview using the already-vendored build toolchain. It is an authoring step, not a runtime dependency. The Playwright fixture covers pinned GitLab reads, epic loading, cancel/confirm behavior, model-only and local-folder flows, and Markdown export in the actual standalone HTML with networking disabled. Fixture endpoints are not real GitLab or model compatibility certifications.

# AI Editor Workbench

The workbench is a static browser app. It does not execute repository code or run a shell, Python, a compiler, or a test process on behalf of a model. The assistant receives text evidence, not a machine. The classic editor still has its own entry point.

## Try it

- **Standalone offline preview:** open `AI-Editor-Offline-Preview.html` directly in Chromium or Edge. No HTTP server or account is needed. Try “What happens if we have zero attempts?” in Review, then open Epic to issues and draft and download the sample issue. Responses are scripted; publishing and network access are disabled by design.
- **Model-only check:** serve the static app from your approved HTTPS web origin. Open **Connections → Sample project (model test)** and enter your OpenAI-compatible base URL (including its version path, often `/v1`) and model ID. Enter a test key directly in the app when needed, not in chat or a PR. This sends built-in sample data, not a private repository. A successful request here tests inference, not GitLab.
- **Local source folder:** select a directory from the browser, then mark the individual files to send to your configured model. A local folder is not a pinned GitLab commit. The app does not open a shell, run the source, or write to the directory.
- **GitLab default branch:** connect the review project and model. Choose source for Review or use Epic to issues to find relevant files. Reads use the pinned commit; reconnect to review a newer commit. The epic group is the first segment of the review project path: a review of `org/platform/service` loads epic `42` from `org`, not `org/platform`. Paste requirements if there is no epic to load. Choose the issue’s project within that same top-level group and enter a whole Fibonacci weight (1, 2, 3, 5, 8 or 13) on each draft. One point is half a workday (2 = one workday; 13 = 6½ workdays). Work over 13 points must be split into meaningful dependent issues, never capped or minimized. Review the title, body, weight, destination and optional loaded parent before confirming. GitLab receives the weight and parent in the issue-create request. If the parent cannot be resolved, no issue is submitted. Check any returned verification warning in GitLab rather than retrying the issue.


Paste requirements to draft up to 12 issues. Source files are optional. Missing or invalid model weights leave the draft editable and unsized, with the original suggestion and correction/split guidance visible. Every draft needs a valid weight before creation or Markdown export. Review and edit the suggested weights, then use **Copy all as GitLab Markdown** or **Download all (.md)** to take the edited drafts to GitLab without a connection. Paste each issue’s body and any `/weight` quick action into its own GitLab issue.

To review an excerpt, select a file and enter **From line** and **To line**, or use **Find function/table** and **Find** to fill the range from the first matching definition. Select **Include lines** to add the excerpt to model context with its original line numbers. Use **Include file** for whole-file context. Files and excerpts share the four-item limit, and you can remove either using its context chip.

Optional **Draft instructions / notes** are separate from Requirements, limited to 2,000 characters, and sent as `operatorNotes` only to Draft. They stay in the current tab, are not saved, and reset on loading another epic, changing/detaching its reference, or switching workspaces. Editing requirements for the same epic preserves notes. Changing notes during Draft or its implicit lookup discards that pending result; submit Draft again. Notes guide decomposition (such as a testing split) but cannot override sizing, scope, evidence boundaries or authorize writes. Ranking and Review never receive this field.

## Epic evidence

In a connected GitLab workspace, the Epic tab shows the project, pinned revision, model and inference endpoint. Connecting or switching workspaces makes no inference request. A typical load and draft uses two calls to the same configured OpenAI-compatible endpoint.

1. **Load epic** reads the top-level group epic and immediately asks the model to choose implementation and test files. **Find relevant files** repeats that step, replacing Epic selections, or works directly with pasted requirements. The request contains the requirements and up to 96 exact candidate paths (12 KiB for the path list). It excludes source contents and Review history.
2. **Draft issues** sends the requirements, pinned SHA, selected paths and numbered text, plus coverage information when lookup ran. With fresh requirements and no selections, Draft can run lookup first. Use Find to inspect the results before sending code. No draft is generated just by loading or finding files.

The browser ranks paths from the existing listing by term overlap. Filters skip hidden files, common credential names, dependency and generated trees, and unsupported extensions. Filenames alone cannot identify all secrets. Only an exact match to an offered path can be selected by the model. Workbench reads up to eight raw prefixes of 12 KiB each at the pinned SHA and keeps up to four automatic excerpts of 2 KiB each. A model pick with no matching line can contribute a short opening, labeled separately. Neither a path nor a partial excerpt establishes that a feature exists or is missing.

If selection times out (20 seconds), fails, or returns unusable JSON, the visible deterministic fallback requires matches in both the path and the prefix. It makes no second selection call. An empty selection, unavailable evidence or an authorization failure leaves the draft without automatic source. The coverage message distinguishes eligible paths, the shortlist and successful prefix reads.

- Expand a path to inspect exactly what Draft will send. Remove individual entries or choose **Clear evidence**. Removing the last entry also stops implicit lookup. Use Find to restart it, or add files or lines manually. Check **Use requirements only** before loading to skip selection and reads, and leave it checked to exclude all source from Draft.
- Before the first GitLab epic or lookup, the manual workspace selection is shared with pasted requirements. Once an epic is loaded or lookup starts, **Include file** and **Include lines** in the Epic tab affect only that workflow. Review retains its own selections and conversation. Each selection is limited to four entries. Manual files use the first 16,000 characters and manual ranges allow up to 16,000 characters.
- Loading another epic, changing its reference, or editing the requirements clears scoped evidence and old drafts. Clear the reference to detach a loaded parent before pasting unrelated text. Review each draft separately. Only confirming **Create this issue** submits that issue.

## Intranet deployment

Workbench opens by default in the container. Use **Classic editor** in the header or bookmark `classic.html`. Set `WORKBENCH_FIRST=0` in the container to restore the old landing page.

Use the intranet runtime profile in [INTRANET.md](INTRANET.md), or configure the prebuilt static web root equivalently. The browser needs access to the static origin and the configured GitLab and inference origins only. Trust the internal TLS certificates; both APIs must accept browser requests from the app origin. Allow only the headers they need: GitLab `PRIVATE-TOKEN` and JSON; inference `Authorization` when a key is set and JSON. No public reverse proxy is needed or provided. If off-origin requests are not allowed in your environment, have your intranet administrator set up an approved route; do not weaken the browser or pass the tokens to a public proxy.

Do not point a work instance at an external model without approval. No files are sent merely by opening the app or selecting a folder. Review sends marked excerpts, the prompt and recent review turns to the selected model endpoint. Epic selection and drafting use the separate requests described above. Tokens, drafts and review conversation are tab-memory only. Save drafts before closing or switching sources. The offline preview cannot be used to test a live provider.

## GitLab Pages

The optional prebuilt distribution ZIP contains `.gitlab-ci.yml` and `public/`. See [the Pages guide](../deploy/gitlab-pages/README.md). GitLab Pages serves the browser app; it does not proxy either API.

## Maintainer checks

`node scripts/build-workbench-preview.mjs /path/to/AI-Editor-Offline-Preview.html` builds the single-file preview using the already-vendored build toolchain. It is an authoring step, not a runtime dependency. The Playwright fixture covers pinned GitLab reads, epic loading, cancel/confirm behavior, model-only and local-folder flows, and Markdown export in the actual standalone HTML with networking disabled. Fixture endpoints are not real GitLab or model compatibility certifications.

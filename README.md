# AI Editor

A static, browser-only LLM workbench: a role-based chat (the role picks the
prompt) next to a source viewer/editor. Bring your own OpenAI-compatible
endpoint and key. No backend, no accounts, and no runtime CDN: every
JavaScript, CSS and font asset is vendored, so it runs fully disconnected
against an LLM on your LAN (Ollama, llama.cpp server, vLLM, ...).

The app root opens **Workbench**. The original three-panel editor is still
available as **Classic editor** (`classic.html`).

## What it is for

| Use case | Where |
|---|---|
| Review the default branch one file, one function, or one SQL table at a time | Workbench → *Review*. GitLab sources are pinned to the default branch's commit SHA. Use *Include file*, or *Find function/table* / *From line–To line* → *Include lines*. |
| Work with no internet | All assets are local. Point *Connections* at a LAN model URL. `INTRANET_ONLY=1` additionally disables every CDN fallback and locks `connect-src` to your two origins. |
| Decompose an epic into weighted issues | Workbench → *Epic to issues*. Load a GitLab epic or paste requirements; the model proposes issues with weights; edit, then create in GitLab or copy/download GitLab Markdown (with `/weight N` quick actions). |
| Host it as a GitLab Page | [deploy/gitlab-pages/README.md](deploy/gitlab-pages/README.md) |

More detail: [docs/workbench.md](docs/workbench.md), [docs/INTRANET.md](docs/INTRANET.md).

### Source for issue drafts

In a pinned GitLab workspace, **Load epic** starts the first of two calls to
your configured model. It sends requirements and up to 96 eligible paths.
Workbench reads bounded prefixes at the pinned commit and shows the selected
files and numbered excerpts. **Find relevant files** reruns selection or
starts it for pasted requirements. Expand each path to inspect the excerpt,
remove individual choices, or **Clear evidence** to keep the next draft
source-free. Use **Include file** or **Include lines** to add your own evidence.

**Draft issues** makes the second call with the requirements and selected
evidence. For fresh text with no selection, Draft can run both steps.
Check **Use requirements only** before loading to skip lookup and send no
source when drafting. Review keeps its manual selections when you load
an epic. Local folders and samples use manual source only. See the
[coverage limits and fallback behavior](docs/workbench.md#epic-evidence).
Nothing is published without confirmation for each issue.

## Run it

Container (amd64 and arm64):

```sh
docker pull docker.io/gobha/ai-editor:latest      # or ghcr.io/gobha-me/ai-editor:latest
docker run --rm -p 8080:8000 docker.io/gobha/ai-editor:latest
# strict intranet mode:
docker run --rm -p 8080:8000 -e INTRANET_ONLY=1 \
  -e GITLAB_ORIGIN=https://gitlab.intra.example -e LLM_ORIGIN=http://llm.lan:11434 \
  docker.io/gobha/ai-editor:latest
```

No registry (fully disconnected): download `ai-editor-site-vX.Y.Z.tar.gz` from
the GitHub release, copy it over, then:

```sh
tar xzf ai-editor-site-vX.Y.Z.tar.gz
cd ai-editor-site-vX.Y.Z && python3 -m http.server 8080   # or: busybox httpd -f -p 8080
```

Open `http://localhost:8080`, choose **Connections**, and enter the model base
URL including its version path, e.g. `http://llm.lan:11434/v1` for Ollama
(start Ollama with `OLLAMA_ORIGINS=http://localhost:8080` so the browser may
call it), plus the model ID. Keys and tokens live only in the tab's memory.

Opening the HTML from `file://` does not work (browsers block ES modules
there); use any static HTTP server.

## Develop

Plain ES modules; there is no app build step. Third-party code is bundled from
the locked `vendor/package-lock.json`.

```sh
(cd vendor && npm ci --ignore-scripts)
node --test tests/test-*.mjs          # unit tests
node scripts/ci/validate.mjs          # version/changelog + source policy
sh scripts/build-static-site.sh /tmp/site && python3 -m http.server -d /tmp/site 8080
```

## Release

Bump `js/version.js` and add the matching `CHANGELOG.md` heading, open a PR,
and once the three required checks (*Node and policy*, *Browser*,
*Container*) are green on the commit, push tag `vX.Y.Z` on it.
`.github/workflows/publish-image.yml` then publishes the multi-arch image to
GHCR and Docker Hub and uploads the static-site tarball artifact.

## License

MIT, see [LICENSE](LICENSE).

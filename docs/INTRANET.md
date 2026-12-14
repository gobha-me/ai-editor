# Intranet pilot

Build a complete image in an approved staging environment using the existing
pinned Dockerfile, then move the image through the approved import process.
Starting the resulting image does not run npm or pull base images. Building it
without public internet is a different requirement: mirror the pinned base
images, package tarballs and approved audit inputs internally.

Run the imported image by its approved digest. Example (replace the image and
origins with deployment values):

```sh
docker run --rm -p 8080:8000 \
  -e INTRANET_ONLY=1 \
  -e GITLAB_ORIGIN=https://gitlab.intra.example \
  -e LLM_ORIGIN=https://llm.intra.example \
  ai-editor:intranet
```

Both service values are origins (scheme, hostname, optional port). Set the
full OpenAI-compatible base URL, such as `https://llm.intra.example/v1`, in
Workbench Connections (or Settings in Classic); do not include `/v1` in `LLM_ORIGIN`. Use HTTPS with your internal
CA and configure the two services to allow the editor origin via CORS, or use
approved same-origin routing. Start with a clean browser profile, GitLab
read-only credentials and a dedicated model credential. No credentials belong
in the image or these deployment variables.

In intranet mode, missing bundled dependencies do not fall back to a CDN.
Browser-local embeddings are disabled because the current model-loading path
downloads weights. If embeddings are needed, either configure one of the
approved internal origins to serve them or leave them off. Public providers,
remote plugins and external preview dependencies are outside this pilot.
The page's content policy allows network connections to itself and the two
explicit origins; it is not a substitute for intranet egress controls or
GitLab permissions, and it does not prohibit top-level navigation.

## Open the Workbench

The app root opens Workbench. Choose **Classic editor** or open `classic.html`
for existing editing and general Git workflows; `WORKBENCH_FIRST=0` restores
the old landing page. Use **Connections** for URLs, model ID and credentials.
For a real inference-only test choose **Sample project (model test)**.

**Epic to issues** resolves epic numbers at the review project's top-level
group. Set a target project under that group and an explicit whole-number
weight before confirming an issue. The confirmed create request includes the
weight and, when selected, the loaded parent epic. Read-only tokens cannot
publish. See [Workbench workflows](workbench.md).

## Acceptance

1. Block public egress on the browser and serving host. Start the imported
   image and a clean browser; verify the editor, Markdown and settings load.
2. Configure the internal GitLab and OpenAI-compatible services. Check their
   TLS trust and browser CORS behavior, then open a small project with
   read-only credentials.
3. Resolve its default branch to a SHA. Check that file reads use that SHA
   rather than following a moving branch, then review a known finding against
   code and tests. Verify no unexpected outbound calls and no GitLab writes.
4. Confirm the image can be restarted without changing its generated policy.
   Repeat the review on the approved browser with public egress still blocked.

`sh tests/test-intranet-shell.sh` checks the entrypoint's HTML renderer.
`python tests/test-intranet-browser.py /path/to/staged-static-root` uses
Playwright Chromium with a clean context and loopback fixtures. The static
root must contain the runtime assets and six built vendor files from the
Dockerfile. The smoke test rewrites that test root's index. It exercises the
GitLab snapshot, assistant transport, and actual Workbench UI with fixture services. They do not validate the real intranet services.

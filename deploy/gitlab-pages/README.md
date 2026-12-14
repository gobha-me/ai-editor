# Deploy Workbench to disconnected GitLab Pages

Use the prebuilt distribution ZIP in a private, internal GitLab project for
publishing the application. This can be separate from the GitLab projects the
app reviews and files issues in.

1. Confirm your internal GitLab has Pages enabled and that access is restricted
   to the intended users. Turn on Pages Access Control when supported; don't
   treat a private source repository alone as proof of private Pages access.
2. Upload the ZIP's contents at the distribution repository root: the live
   pipeline file is `.gitlab-ci.yml`; `public/` contains the static assets.
3. Add CI/CD variables `GITLAB_ORIGIN` and `LLM_ORIGIN` with the exact approved
   HTTPS origins, no paths (for example `https://gitlab.intra.example` and
   `https://llm.intra.example`). These are not secrets. Never add model API
   keys, GitLab tokens, source repositories, or work data to this bundle.
4. Run the manual `publish-workbench` job on the default branch with an approved
   runner whose shell and standard utilities are already available. The job
   does not fetch npm packages, dependencies, or a container image. If your
   Docker executor requires an image, configure an approved internal image.
5. Open **Deploy → Pages**. The site root is Workbench, and **Classic editor**
   opens the retained editor. Configure endpoints per browser in **Connections**.

The job applies a CSP limited to the Pages origin and the two allowlisted
service origins. Pages serves static files only. The browser must reach both
services and trust their internal TLS certificates; the APIs must allow the
Pages origin for CORS, with `PRIVATE-TOKEN` and JSON for GitLab and
`Authorization` (if used) and JSON for inference. If the GitLab instance
does not allow the Pages origin, use approved same-origin routing through your
intranet web server or use the existing same-origin deployment. Do not proxy
credentials through an external service.

This bundle has local runtime assets; the disconnect does not require the
browser or runner to pull from public registries. Test the real integration
on the internal browser before relying on it.

Reference: [GitLab Pages](https://docs.gitlab.com/user/project/pages/) and
[Pages access control](https://docs.gitlab.com/user/project/pages/pages_access_control/).

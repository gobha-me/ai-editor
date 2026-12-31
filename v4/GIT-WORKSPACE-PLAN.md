# Remaining #78 Git workspace work

## Adapter contract

Add a read-only v4 adapter interface for connection testing, repository selection, and opening a tree and files at a selected commit. Use the normalized types in [the Git provider contract](../docs/DESIGN-git-providers.md) and the pinning pattern in [review-snapshot.js](../js/review-snapshot.js). Give the adapter an injected request transport. Keep v4 modules inside the standalone bundle. The classic [provider registry](../js/git-providers/registry.js) owns persistence and reachability state and is outside the v4 adapter boundary.

| Adapter | Current source | Routes to implement |
| --- | --- | --- |
| GitHub | [github.js](../js/git-providers/github.js) | GitHub API base or Enterprise `/api/v3`. Use `GET /user`, `/user/repos`, `/repos/{owner}/{repo}/branches`, `/repos/{owner}/{repo}/git/trees/{sha}` and `/repos/{owner}/{repo}/contents/{path}`. Handle a truncated tree with bounded directory reads or report it explicitly. |
| Gitea / Forgejo | [gitea.js](../js/git-providers/gitea.js) | Configured `/api/v1` base. Use `GET /user`, `/user/repos`, `/repos/{owner}/{repo}/branches`, `/repos/{owner}/{repo}/git/trees/{sha}` and `/repos/{owner}/{repo}/contents/{path}`. Keep the selected commit SHA on every tree page and file read. |
| GitLab | [gitlab.js](../js/git-providers/gitlab.js) | Configured `/api/v4` base. Use `GET /user`, `/projects`, `/projects/{project}/repository/branches`, `/projects/{project}/repository/tree` and `/projects/{project}/repository/files/{path}`. Support subgroup project names and paginated tree responses. |

Normalize branch responses to a commit SHA and pin all subsequent tree and file reads to it. Validate paths before they reach the workspace tree, handle binary responses as bytes, and report provider-specific limits and incomplete listings. Stage connection, repository and tree selection in the workspace chooser. Activate the Git workspace only after opening the tree succeeds, and label it read-only.

### GitLab listing slice

`listRepos` returns project records with their numeric ID and complete namespace path. `listBranches` accepts a project record returned by the same adapter and requests branches by that ID. `pinBranch` accepts a listed branch record and returns a frozen revision with the project ID, full commit SHA and selected names. Listings are capped at ten pages of 100 records. An exposed `X-Next-Page` must name the next sequential page or be empty at the end. When the header is unavailable, a full page or a `Link` next relation triggers a request for the next page at the approved API base. If the tenth page cannot establish completion, the adapter returns a pagination error.

The [Classic GitLab adapter](../js/git-providers/gitlab.js) establishes the project fields, membership filter, `commit.id` and the full-page continuation rule for tree reads. Its branch route uses an encoded project path. Numeric IDs on the branch route and pagination of the projects and branches endpoints are exercised with [in-memory fixtures](../tests/test-v4-git-gitlab.mjs). Server support for the numeric branch route, continuation headers on these endpoints, their visibility through browser CORS or a proxy, and naming and response variants across deployments remain verification gaps. The current fallback assumes that a short page without an exposed continuation signal ends the listing.

Run the listing fixtures with `node --test --test-concurrency=1 tests/test-v4-git-gitlab.mjs`.

### Gitea workspace slice

The chooser opens a read-only workspace at the selected branch's `commit.id`. Repository and branch listings use Gitea's `limit` and `page` parameters and check for an empty terminal page, so a server-side page size clamp cannot silently cut a listing short. Each listing is bounded to 20 requests. The repository's [Gitea 1.24.6 Swagger](../swaggers/gitea.json) documents the paginated recursive tree endpoint. The adapter requires consistent page numbers, tree SHA and `total_count` and checks `truncated` against the accumulated entry count. The Contents response supplies Base64 bytes and must match the pinned tree entry's path, blob SHA and size.

The [adapter fixtures](../tests/test-v4-git-gitea.mjs) and [chooser fixtures](../tests/test-v4-workspace-gitea.mjs) use in-memory responses. Instance verification remains for terminal listing pages, recursive tree metadata and pagination, Contents limits and responses, and browser access through CORS or a configured proxy. Forgejo and other Gitea versions also need route compatibility verification.

## Routing and Test Connection

Follow [the intranet routing model](../docs/INTRANET.md) for explicit approved origins or a configured same-origin route prefix. Parse and validate the raw configured base before URL normalization. Reject user-info, queries, fragments, dot segments including encoded forms, backslashes, and protocol-relative bases. Compose provider paths below the approved API prefix and keep the approved origin after URL resolution. Encode GitHub and Gitea owner, repo and file path components separately. For GitLab endpoints that use a project or file path, encode the entire path as a single route segment. Use URL search parameters for refs and pagination. Reject redirects and build subsequent pages from the original approved base and validated page values.

Use the transient test-before-save flow in [connections-tab.js](../js/settings/connections-tab.js) and the `GET /user` contract in [base.js](../js/git-providers/base.js). Make Test Connection a single cancellable, time-bounded, bodyless GET against the selected adapter. Require a valid identity response, show sanitized status for authorization, malformed payload, timeout and network errors, and retain keyboard focus through progress and completion. Keep draft connection settings and the current workspace intact. Transport accepts only GET operations for this workflow, omits ambient credentials, and requires an explicitly approved origin before attaching any configured authorization.

## Independent verification

- Add standalone table-driven route tests with an injected transport. Assert exact method, base prefix, path and query for spaces, Unicode, `#`, `?`, `%`, nested paths, and slash-containing branch names. Cover malformed bases, redirects, escaped path segments, and pagination escaping the configured prefix.
- Give each adapter independent synthetic provider responses for identity, repository, branch, tree, text and binary files. Exercise truncation, pagination and failures. Assert the resolved commit appears on every subsequent read, including fallback and later pages.
- Test the v4 chooser with a loopback or intercepted fixture at a nested mount. Exercise keyboard selection, focus recovery and live status, cancellation, error preservation of the current workspace, and the single GET made by Test Connection. Block all non-fixture traffic, use synthetic identity data without credentials, and assert zero write requests and zero persistence from the probe.
- Run focused checks with at most two test workers.

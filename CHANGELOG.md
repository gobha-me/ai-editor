# Changelog

This file tracks public releases from the GitHub-authoritative project. Older
release notes remain available in Git history, signed/tagged source history, the
GitHub Releases page, and the offline Gitea collaboration archive.

## [Unreleased]

## [3.0.1] - 2026-12-15

### Fixed

- Workbench Epic to issues: find relevant files in the selected GitLab project
  at its pinned revision, review the evidence, and draft weighted issues from
  requirements and bounded source excerpts instead of requirements alone.

- Epic Workbench: require Fibonacci weights 1–13 at half a workday per point;
  keep invalid suggestions unsized for correction or meaningful dependent splits.
  Add bounded, tab-only Draft notes separate from requirements and evidence.

## [3.0.0] - 2026-12-14

Intranet revival. The app root is now the Workbench; the previous editor
remains as Classic (`classic.html`).

### Added

- Workbench: review the default branch pinned to its commit SHA, one file,
  one function/class, or one SQL table/view at a time (name lookup or line
  range, sent with original line numbers).
- Epic to issues: GitLab epic or pasted requirements to model-proposed issues
  with weights; create in GitLab after confirmation, or copy/download GitLab
  Markdown with `/weight` quick actions.
- Intranet mode (`INTRANET_ONLY=1`, `GITLAB_ORIGIN`, `LLM_ORIGIN`): no CDN
  fallbacks, no browser-side model downloads, CSP-limited connections.
- GitLab Pages bundle instructions (`deploy/gitlab-pages/`).
- Release: multi-arch (amd64, arm64) images on GHCR and Docker Hub, plus a
  registry-free static-site tarball.

### Fixed

- Audit findings #61-#72: GitLab snapshot error masking, >10k-entry trees,
  stale epic parent after pasting requirements, token-limited replies shown
  as complete, 422 issue rejections not retryable, Classic link on a raw
  checkout, stalled remote plugin blocking startup, query-string endpoints,
  stream header timeout, `data:` without space, premature stream end, and
  reading past `[DONE]`.
- DOMPurify 3.5.1 (high-severity advisories in 3.4.14).

### Removed

- Obsolete agent/contributor instruction files and the retired Gitea CI.

## [2.94.0] - 2026-09-02

First GitHub-authoritative public release after `v2.93.0`. It includes all
source changes that passed the required Node, browser, and container gates.
The former 2.94–2.96 changelog headings were internal working labels: no matching
Git tags or GitHub Releases were published, so they are not public versions.

### Changed

- Established GitHub as the sole normal code writer with least-privilege PR and
  `main` validation.
- Added locked, reproducible container builds and approved-tag-only GHCR
  publication with no deployment authority.
- Reframed the product roadmap around the core repo-to-PR job and observed
  failures instead of release cadence.
- Consolidated implementation contracts and removed duplicate or historical
  planning context from the active tree.
- Made MCP transport handling fail closed on legacy HTTP+SSE and updated the
  bundled Firecrawl and Linear starters to their Streamable HTTP endpoints.
- Added a locked, offline Firefox integration suite as a required pull-request
  and `main` check with machine-readable failure results.
- Moved shared rate-limit pacing into the shipped runtime tree so the container
  no longer imports a module from the deliberately excluded evaluation tree.

## [2.93.0] - 2026-05-22

Last verified public release before the GitHub authority transition. See the
[GitHub Release](https://github.com/gobha-me/ai-editor/releases/tag/v2.93.0) and
tagged source for the complete contents.

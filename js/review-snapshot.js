/**
 * Read-only handle for a GitLab review of a single commit.
 * This does not switch the editor branch or give the reviewer edit tools.
 * Keep the handle in the review session, not in a persisted settings export.
 */
import GitLab from './git-providers/gitlab.js';

export async function openGitLabDefaultBranchSnapshot(connection, owner, repo) {
    // A settings change elsewhere in the app must not redirect this review.
    const auth = Object.freeze({
        id: connection.id,
        url: connection.url,
        token: connection.token,
    });
    if (!auth.url) throw new Error('An explicit GitLab instance URL is required for review.');
    const project = await GitLab.getRepo(auth, owner, repo);
    if (!project.defaultBranch) throw new Error('This project does not have a default branch.');
    const branch = await GitLab.getBranch(auth, owner, repo, project.defaultBranch);
    if (branch.name !== project.defaultBranch || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(branch.sha || '')) {
        throw new Error('GitLab did not return a commit SHA for the default branch.');
    }
    const sha = branch.sha;
    return Object.freeze({
        project: project.fullName,
        branch: branch.name,
        sha,
        listFiles: (path = '') => GitLab.getFileTree(auth, owner, repo, sha, path),
        readFile: (path) => GitLab.getFile(auth, owner, repo, path, sha),
    });
}

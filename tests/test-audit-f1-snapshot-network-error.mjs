// Accept the original transport error or a user-facing request failure.
// The outgoing file request must still use the original connection and commit.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openGitLabDefaultBranchSnapshot } from '../js/review-snapshot.js';

test('a pinned GitLab snapshot reports a file request failure', async (t) => {
    const sha = 'a'.repeat(40);
    const connection = { url: 'https://gitlab.example', token: 'fake-audit-token' };
    let request;
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(input);
        if (url.pathname.endsWith('/projects/org%2Frepo')) {
            return Response.json({ default_branch: 'main' });
        }
        if (url.pathname.endsWith('/repository/branches/main')) {
            return Response.json({ name: 'main', commit: { id: sha } });
        }
        request = url;
        throw new TypeError('fixture network failure');
    });

    const snapshot = await openGitLabDefaultBranchSnapshot(connection, 'org', 'repo');
    connection.url = 'https://different.example';
    const error = await snapshot.readFile('index.js').then(() => null, (reason) => reason);
    assert.equal(request?.origin, 'https://gitlab.example');
    assert.equal(request.searchParams.get('ref'), sha);
    assert.match(error?.message ?? '', /network|offline|request failed|reach GitLab/i);
});

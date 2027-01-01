import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basePath, gitWorkspaceFixture, origin, prefix } from './fixtures/v4-git-workspace.mjs';

const repos = page => `/user/repos?limit=50&page=${page}`;
const branches = page => `/repos/fixture/notes/branches?limit=50&page=${page}`;
const commit = 'a'.repeat(40);
const tree = page => `/repos/fixture/notes/git/trees/${commit}?recursive=true&per_page=100&page=${page}`;
const repo = { id: 1, owner: { login: 'fixture' }, name: 'notes', full_name: 'fixture/notes',
    description: '', default_branch: 'main', private: true, html_url: origin + '/fixture/notes' };

function fixture(t) {
    return gitWorkspaceFixture(t, { apiSuffix: '/api/v1', authHeader: 'Authorization', authValue: token => 'token ' + token });
}

test('Gitea uses the displayed approval and keeps the current ZIP until a complete tree opens', async t => {
    const ui = fixture(t);
    const toggle = ui.get('pick-gitea');
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(ui.get('git-workspace-base-label').textContent, 'Gitea base URL');
    assert.equal(ui.document.activeElement, ui.base);
    ui.review(prefix + '-outside');
    assert.match(ui.status.textContent, /outside the approved origin or route/);
    assert.equal(ui.get('git-workspace-approval').hidden, true);
    ui.review();
    assert.equal(ui.calls.length, 0);
    assert.equal(ui.get('git-workspace-destination').textContent, origin + basePath);
    ui.approve.click();
    assert.equal(ui.secret.value, '');
    assert.equal(ui.document.activeElement, ui.get('refresh-git-repositories'));
    await ui.reply(repos(1), [repo]);
    assert.equal(ui.repository.disabled, true);
    await ui.reply(repos(2), []);
    assert.deepEqual(ui.repository.options.map(option => option.label), ['Choose a repository', 'fixture/notes']);
    ui.repository.choose(1);
    await ui.reply(branches(1), [{ name: 'main', protected: false, commit: { id: commit } }]);
    await ui.reply(branches(2), []);
    ui.branch.choose(1);
    ui.open.click();

    const blob = { path: 'notes.txt', sha: 'b'.repeat(40), type: 'blob', mode: '100644', size: 3 };
    const directory = { path: 'docs', sha: 'c'.repeat(40), type: 'tree', mode: '040000' };
    const treePage = (page, entries, truncated) => ({ sha: 'd'.repeat(40), page, total_count: 2, tree: entries, truncated });
    await ui.reply(tree(1), treePage(1, [blob], true));
    await ui.assertExisting();
    await ui.reply(tree(2), treePage(2, [], false));
    assert.match(ui.status.textContent, /invalid or incomplete tree/);
    assert.equal(ui.document.activeElement, ui.open);
    await ui.assertExisting();
    ui.open.click();
    await ui.reply(tree(1), treePage(1, [blob], true));
    await ui.assertExisting();
    await ui.reply(tree(2), treePage(2, [directory], false));

    const { workspace } = ui.display;
    assert.equal(ui.display.confirmations, 1);
    assert.equal(workspace.name, 'fixture/notes');
    assert.equal(workspace.readOnly, true);
    assert.equal(workspace.revision.sha, commit);
    assert.equal(ui.calls.length, 8, 'Files are read on demand');
    const reading = workspace.readFile('notes.txt');
    await ui.reply(`/repos/fixture/notes/contents/notes.txt?ref=${commit}`, {
        name: 'notes.txt', path: 'notes.txt', sha: blob.sha, type: 'file', size: 3, encoding: 'base64', content: 'aGkK',
    });
    assert.equal(await (await reading).text(), 'hi\n');
});

test('switching from Gitea to GitHub cancels the pending listing and clears approval', async t => {
    const ui = fixture(t);
    ui.get('pick-gitea').click();
    ui.review();
    ui.approve.click();
    const [pending] = ui.calls;
    ui.get('pick-github').click();
    assert.equal(pending.options.signal.aborted, true);
    assert.equal(ui.get('pick-gitea').getAttribute('aria-expanded'), 'false');
    assert.equal(ui.get('git-workspace-base-label').textContent, 'GitHub base URL');
    assert.equal(ui.get('git-workspace-approval').hidden, true);
    await ui.reply(repos(1), [repo], pending);
    assert.equal(ui.calls.length, 1);
    assert.equal(ui.get('git-workspace-selection').hidden, true);
    await ui.assertExisting();
});

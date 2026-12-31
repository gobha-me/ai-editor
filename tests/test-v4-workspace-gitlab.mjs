import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basePath, gitWorkspaceFixture, origin, prefix } from './fixtures/v4-git-workspace.mjs';
import { readText, saveText } from '../v4/workspace.mjs';
import { exportZip } from '../v4/workspace-zip.mjs';

const projectsPath = '/projects?membership=true&order_by=last_activity_at&per_page=100&page=1';
const branchesPath = id => `/projects/${id}/repository/branches?per_page=100&page=1`;
const treePath = (id, sha) => `/projects/${id}/repository/tree?ref=${sha}&recursive=true&per_page=100&page=1`;
const rawPath = (id, sha) => `/projects/${id}/repository/blobs/${sha}/raw`;
const commit = 'a'.repeat(40);
const newCommit = 'b'.repeat(64);
const branchName = 'topic/café';
const branchRecord = (sha, name = branchName) => ({ name, protected: false, commit: { id: sha } });

function project(id, path) {
    const owner = 'engineering/platform';
    return {
        id, path, path_with_namespace: owner + '/' + path, namespace: { full_path: owner },
        description: null, default_branch: null, visibility: 'private', web_url: origin + '/' + owner + '/' + path,
    };
}

function treeEntry(path, id, type = 'blob', mode = '100644') {
    return { id, name: path.split('/').at(-1), path, type, mode };
}

function fixture(t) {
    const ui = gitWorkspaceFixture(t, { apiSuffix: '/api/v4', authHeader: 'PRIVATE-TOKEN', authValue: token => token });
    const projects = ui.repository;

    async function selectProject() {
        ui.get('pick-gitlab').click();
        ui.review();
        ui.approve.click();
        await ui.reply(projectsPath, [project(41, 'notes')]);
        projects.choose(1);
        await ui.reply(branchesPath(41), [branchRecord(commit)]);
        ui.branch.choose(1);
    }

    return { ...ui, projects, selectProject };
}

test('the displayed GitLab approval opens a subgroup project at its pinned commit and reads exact bytes', async t => {
    const ui = fixture(t);
    ui.get('pick-gitlab').click();
    assert.equal(ui.get('git-workspace-base-label').textContent, 'GitLab base URL');
    assert.equal(ui.document.activeElement, ui.base);
    ui.review(prefix + '-outside');
    assert.match(ui.status.textContent, /outside the approved origin or route/);
    assert.equal(ui.get('git-workspace-approval').hidden, true);
    ui.review();
    assert.equal(ui.calls.length, 0);
    assert.equal(ui.get('git-workspace-destination').textContent, origin + basePath);
    assert.equal(ui.approve.textContent, 'Approve and list projects');
    assert.equal(ui.get('git-workspace-approval').hidden, false);
    ui.approve.click();
    assert.equal(ui.document.activeElement, ui.get('refresh-git-repositories'));
    assert.equal(ui.secret.value, '');
    await ui.reply(projectsPath, [project(41, 'notes'), project(42, 'manual')]);
    assert.deepEqual(ui.projects.options.map(option => option.label),
        ['Choose a project', 'engineering/platform/notes', 'engineering/platform/manual']);
    ui.projects.choose(2);
    await ui.reply(branchesPath(42), [branchRecord(commit)]);
    ui.branch.choose(1);
    ui.open.click();
    await ui.assertExisting();
    const textPath = 'docs/café #? 100%.txt';
    const textSha = 'c'.repeat(40);
    const binarySha = 'd'.repeat(40);
    const emptySha = 'e'.repeat(40);
    await ui.reply(treePath(42, commit), [
        treeEntry(textPath, textSha), treeEntry('docs', 'f'.repeat(40), 'tree', '040000'),
        treeEntry('binary', binarySha), treeEntry('empty', emptySha),
    ]);

    const { workspace, confirmations } = ui.display;
    assert.equal(confirmations, 1);
    assert.equal(ui.calls.length, 3, 'The tree opens before any file reads');
    assert.equal(workspace.name, 'engineering/platform/manual');
    assert.equal(workspace.readOnly, true);
    assert.deepEqual(workspace.revision, {
        provider: 'gitlab', projectId: 42, owner: 'engineering/platform', repo: 'manual', branch: branchName, sha: commit,
    });
    assert.equal(Object.isFrozen(workspace.revision), true);
    assert.equal(workspace.entries.get(textPath).size, undefined);
    await assert.rejects(saveText(workspace, workspace.entries.get(textPath), null, 'edit'), /read-only/);
    await assert.rejects(exportZip(workspace), /unavailable for GitLab/);
    const text = new TextEncoder().encode('\uFEFFcafé\r\n');
    for (const [path, sha, bytes] of [[textPath, textSha, text], ['binary', binarySha, Uint8Array.of(0, 255, 10)],
        ['empty', emptySha, new Uint8Array()]]) {
        const file = workspace.readFile(path);
        await ui.reply(rawPath(42, sha), new Response(bytes));
        const blob = await file;
        assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
        if (path === textPath) assert.equal((await readText(blob)).text, 'café\n');
    }
    assert.equal(workspace.size, 0);
});

test('refresh aborts an in-flight GitLab tree and ignores its late reply', async t => {
    const ui = fixture(t);
    await ui.selectProject();
    ui.open.click();
    const oldTree = ui.calls.at(-1);
    const refresh = ui.get('refresh-git-branches');
    refresh.click();
    assert.equal(oldTree.options.signal.aborted, true);
    await ui.reply(branchesPath(41), [branchRecord(newCommit)]);
    await ui.reply(treePath(41, commit), [], oldTree);
    await ui.assertExisting();
    assert.equal(ui.status.textContent, 'Choose a branch.');
    assert.equal(ui.document.activeElement, refresh);
    assert.equal(ui.open.getAttribute('aria-disabled'), 'true');
    ui.branch.choose(1);
    ui.open.click();
    await ui.reply(treePath(41, newCommit), []);
    assert.equal(ui.display.workspace.revision.sha, newCommit);
    assert.equal(ui.display.confirmations, 1);
});

test('switching providers clears the approval and cancels the old listing on the shared controls', async t => {
    const ui = fixture(t);
    const gitlab = ui.get('pick-gitlab');
    const github = ui.get('pick-github');
    gitlab.click();
    ui.review();
    ui.approve.click();
    const pending = ui.calls.at(-1);
    github.click();
    assert.equal(pending.options.signal.aborted, true);
    assert.equal(gitlab.getAttribute('aria-expanded'), 'false');
    assert.equal(github.getAttribute('aria-expanded'), 'true');
    assert.equal(ui.get('git-workspace-base-label').textContent, 'GitHub base URL');
    assert.equal(ui.document.activeElement, ui.base);
    assert.equal(ui.base.value, '');
    assert.equal(ui.secret.value, '');
    assert.equal(ui.get('git-workspace-destination').textContent, '');
    assert.equal(ui.get('git-workspace-approval').hidden, true);
    await ui.reply(projectsPath, [project(41, 'late')], pending);
    assert.equal(ui.get('git-workspace-selection').hidden, true);
    assert.equal(ui.status.textContent, '');
    assert.equal(ui.calls.length, 1);
    await ui.assertExisting();
});

test('a failed or declined GitLab replacement keeps the existing ZIP and allows retry', async t => {
    const ui = fixture(t);
    await ui.selectProject();
    for (const [response, message] of [
        [new Response(null, { status: 404 }), 'GitLab could not find the pinned tree.'],
        [[treeEntry('missing/child', 'c'.repeat(40))], 'GitLab returned an invalid tree.'],
    ]) {
        ui.open.click();
        await ui.reply(treePath(41, commit), response);
        assert.equal(ui.status.textContent, message);
        assert.equal(ui.document.activeElement, ui.open);
        assert.equal(ui.open.getAttribute('aria-disabled'), null);
        await ui.assertExisting();
    }
    ui.display.allowReplacement = false;
    ui.open.click();
    await ui.reply(treePath(41, commit), []);
    assert.equal(ui.status.textContent, 'Current workspace kept.');
    assert.equal(ui.document.activeElement, ui.open);
    await ui.assertExisting(1);
});

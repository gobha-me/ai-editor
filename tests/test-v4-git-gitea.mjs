import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { createGiteaAdapter } from '../v4/git-gitea.mjs';
import { createGitWorkspaceChooser } from '../v4/workspace-git.mjs';
import { exportZip } from '../v4/workspace-zip.mjs';
import { limits, saveText, Workspace } from '../v4/workspace.mjs';

const origin = 'https://editor.invalid';
const prefix = '/intranet/editor/git';
const mount = prefix + '/forge';
const api = origin + mount + '/api/v1';
const token = 'fixture-gitea-token-78';
const draft = { provider: 'gitea', url: mount, token };
const commit = 'a'.repeat(40);
const updatedCommit = 'b'.repeat(64);
const treeSha = 'c'.repeat(40);
const blobSha = 'd'.repeat(40);
const branchName = 'release/café';
const owner = 'fixture team';
const repo = 'café #? 100%';
const repoRoute = '/repos/fixture%20team/caf%C3%A9%20%23%3F%20100%25';
const repos = page => `/user/repos?limit=50&page=${page}`;
const branches = page => `${repoRoute}/branches?limit=50&page=${page}`;
const tree = (page, sha = commit) => `${repoRoute}/git/trees/${sha}?recursive=true&per_page=100&page=${page}`;

function repository(id = 9, name = repo, defaultBranch = branchName) {
    return { id, owner: { login: owner }, name, full_name: owner + '/' + name, description: '',
        default_branch: defaultBranch, private: true, html_url: 'https://forge.invalid/fixture/repo' };
}

const branch = (id = commit, name = branchName) => ({ name, protected: true, commit: { id } });
const entry = (path, size = 0, extra = {}) => ({ path, sha: blobSha, type: 'blob', mode: '100644', size, ...extra });
const treePage = (page, entries, total = entries.length, truncated = false) =>
    ({ sha: treeSha, page, total_count: total, truncated, tree: entries });
const file = (path, bytes, extra = {}) => ({ path, name: path.split('/').at(-1), type: 'file', sha: blobSha,
    size: bytes.length, encoding: 'base64', content: Buffer.from(bytes).toString('base64'),
    target: null, submodule_git_url: null, ...extra });

before(() => mock.method(globalThis, 'fetch', () => assert.fail('Use the in-memory Gitea fixture')));
after(() => {
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    mock.restoreAll();
});

function fixture(responses, connection = draft, policy = {}) {
    const calls = [];
    const errors = [];
    const replies = [...responses];
    const adapter = createGiteaAdapter(connection, {
        approvedOrigin: origin, routePrefix: prefix, ...policy,
        fetcher(url, options) {
            calls.push({ url, options });
            const [path, body] = replies.shift() ?? [];
            try {
                assert.equal(url, api + path);
                assert.ok(options.signal instanceof AbortSignal);
                assert.deepEqual(options, {
                    method: 'GET', headers: { Accept: 'application/json', Authorization: 'token ' + token },
                    signal: options.signal, mode: 'cors', credentials: 'omit', redirect: 'manual',
                    cache: 'no-store', referrerPolicy: 'no-referrer',
                });
            } catch (error) {
                errors.push(error);
                throw error;
            }
            return body instanceof Response ? body : Response.json(body);
        },
    });
    return { adapter, calls, done() {
        if (errors.length) throw errors[0];
        assert.equal(replies.length, 0);
    } };
}

const listings = [
    [repos(1), [repository()]], [repos(2), []], [branches(1), [branch()]], [branches(2), []],
];

async function selectedAdapter(responses) {
    const result = fixture([...listings, ...responses]);
    const { adapter } = result;
    const { repositories: [selected] } = await adapter.listRepos();
    const { branches: [selectedBranch] } = await adapter.listBranches(selected);
    const { pin } = adapter.pinBranch(selectedBranch);
    return { ...result, pin };
}

test('normalizes Gitea listings across short pages and only pins selections from this adapter', async () => {
    const { adapter, calls, done } = fixture([
        [repos(1), Response.json([repository()], { headers: { Link: `<${api}/user/repos?page=2>; rel="next"` } })],
        [repos(2), [repository(10, 'empty', '')]], [repos(3), []],
        [branches(1), [branch()]], [branches(2), [branch(updatedCommit, 'main')]], [branches(3), []],
    ], { ...draft, url: api + '/' });
    assert.equal(calls.length, 0);
    const { repositories } = await adapter.listRepos();
    const [selected, empty] = repositories;
    assert.deepEqual(selected, { id: 9, owner, name: repo, fullName: owner + '/' + repo, description: '',
        defaultBranch: branchName, private: true, url: 'https://forge.invalid/fixture/repo' });
    assert.equal(empty.defaultBranch, null);
    assert.ok(Object.isFrozen(selected));
    assert.equal((await adapter.listBranches({ ...selected })).code, 'repository');
    assert.equal((await fixture([]).adapter.listBranches(selected)).code, 'repository');
    const { branches: listed } = await adapter.listBranches(selected);
    assert.deepEqual(listed, [{ name: branchName, protected: true, sha: commit },
        { name: 'main', protected: true, sha: updatedCommit }]);
    assert.ok(listed.every(Object.isFrozen));
    assert.equal(adapter.pinBranch({ ...listed[0] }).code, 'branch');
    const { pin } = adapter.pinBranch(listed[0]);
    assert.deepEqual(pin, { provider: 'gitea', owner, repo, branch: branchName, sha: commit });
    assert.ok(Object.isFrozen(pin));
    assert.equal((await adapter.listTree({ ...pin })).code, 'pin');
    assert.equal((await adapter.readFile(pin, 'file')).code, 'tree-required');
    done();
});

test('opens only a complete pinned workspace and keeps file reads pinned after a branch moves', async () => {
    const bytes = Uint8Array.of(0, 255, 13, 10);
    const path = 'docs/café #? 100%.bin';
    const directory = entry('docs', 0, { type: 'tree', mode: '040000' });
    const symlink = entry('link', 0, { mode: '120000' });
    const submodule = entry('module', 0, { type: 'commit', mode: '160000' });
    const textBytes = new TextEncoder().encode('café\n');
    const { adapter, calls, done } = fixture([
        ...listings,
        [tree(1), treePage(1, [entry(path, bytes.length)], 6, true)],
        [tree(2), treePage(2, [directory, symlink, submodule, entry('empty'), entry('readme', textBytes.length)], 6)],
        [branches(1), [branch(updatedCommit)]], [branches(2), []],
        [`${repoRoute}/contents/docs/caf%C3%A9%20%23%3F%20100%25.bin?ref=${commit}`, file(path, bytes)],
        [`${repoRoute}/contents/empty?ref=${commit}`, file('empty', [])],
        [`${repoRoute}/contents/readme?ref=${commit}`, file('readme', textBytes)],
    ]);
    let displayed = new Workspace('existing', 'zip');
    const existing = displayed;
    const chooser = createGitWorkspaceChooser('gitea', adapter, {
        canReplaceWorkspace: () => { assert.equal(calls.length, 6); return true; },
        showWorkspace: workspace => { displayed = workspace; },
    });
    const { repositories: [selected] } = await chooser.listRepositories();
    const { branches: [oldBranch] } = await chooser.selectRepository(selected);
    const opening = chooser.open(oldBranch);
    assert.equal(displayed, existing);
    const { workspace } = await opening;
    assert.equal(displayed, workspace);
    assert.equal(workspace.readOnly, true);
    assert.equal(workspace.gitProviderName, 'Gitea');
    assert.equal(workspace.revision.sha, commit);
    assert.equal(workspace.entries.get('link').kind, 'symlink');
    assert.equal(workspace.entries.get('module').kind, 'submodule');
    const { branches: [newBranch] } = await chooser.refreshBranches();
    assert.equal(newBranch.sha, updatedCommit);
    assert.equal((await chooser.open(oldBranch)).code, 'branch');
    assert.deepEqual(new Uint8Array(await (await workspace.readFile(path)).arrayBuffer()), bytes);
    assert.equal((await workspace.readFile('empty')).size, 0);
    assert.equal(await (await workspace.readFile('readme')).text(), 'café\n');
    await assert.rejects(workspace.readFile('link'), /regular file/);
    await assert.rejects(saveText(workspace, workspace.entries.get(path), null, 'edit'), /read-only/);
    await assert.rejects(exportZip(workspace), /unavailable for Gitea/);
    done();
});

test('malformed and incomplete Gitea results never publish a partial listing or tree', async t => {
    for (const [name, replies, code] of [
        ['wrong page', [[tree(1), treePage(2, [])]], 'tree'],
        ['premature final page', [[tree(1), treePage(1, [entry('file')], 2)]], 'tree'],
        ['tree changes between pages', [[tree(1), treePage(1, [entry('first')], 2, true)],
            [tree(2), { ...treePage(2, [entry('second')], 2), sha: blobSha }]], 'tree'],
        ['duplicate paths across pages', [[tree(1), treePage(1, [entry('file')], 2, true)],
            [tree(2), treePage(2, [entry('file')], 2)]], 'tree'],
        ['missing parent', [[tree(1), treePage(1, [entry('missing/file')])]], 'tree'],
        ['unsupported path', [[tree(1), treePage(1, [entry('docs/file:note')])]], 'tree'],
        ['more entries than the workspace supports', [[tree(1), treePage(1, [entry('first')], limits.entries + 1, true)]],
            'tree-limit'],
        ['pinned tree unavailable', [[tree(1), new Response(null, { status: 404 })]], 'tree-missing'],
        ['page limit', Array.from({ length: 20 }, (_, index) =>
            [tree(index + 1), treePage(index + 1, [entry('file-' + index)], 21, true)]), 'pagination'],
    ]) {
        await t.test(name, async () => {
            const { adapter, pin, done } = await selectedAdapter(replies);
            assert.equal((await adapter.listTree(pin)).code, code);
            assert.equal((await adapter.readFile(pin, 'file')).code, 'tree-required');
            done();
        });
    }

    const { adapter, done } = fixture([
        [repos(1), [repository({})]], [repos(1), [repository()]], [repos(2), []],
        [branches(1), [{ ...branch(), commit: { sha: commit } }]],
        [branches(1), [branch()]], [branches(2), [branch()]],
    ]);
    assert.equal((await adapter.listRepos()).code, 'repositories');
    const { repositories: [selected] } = await adapter.listRepos();
    assert.equal((await adapter.listBranches(selected)).code, 'branches');
    assert.equal((await adapter.listBranches(selected)).code, 'branches');
    done();
});

test('reads only regular blobs with matching pinned metadata and complete Base64 contents', async () => {
    const bytes = Uint8Array.of(0, 255);
    const path = 'file';
    const route = `${repoRoute}/contents/file?ref=${commit}`;
    const cases = [
        [{ sha: treeSha }, 'file'], [{ size: 1 }, 'file'], [{ content: 'AA==' }, 'file'],
        [{ encoding: 'utf-8' }, 'unsupported-encoding'], [{ path: 'other' }, 'file'],
        [{ type: 'symlink', target: 'other' }, 'unsupported-entry'],
    ];
    const { adapter, pin, done } = await selectedAdapter([
        [tree(1), treePage(1, [entry(path, bytes.length), entry('large', limits.fileBytes + 1)])],
        ...cases.map(([extra]) => [route, file(path, bytes, extra)]),
        [route, new Response(null, { status: 404 })],
    ]);
    assert.equal((await adapter.listTree(pin)).ok, true);
    assert.equal((await adapter.readFile(pin, 'large')).code, 'file-limit');
    assert.equal((await adapter.readFile(pin, 'absent')).code, 'file-missing');
    for (const [, code] of cases) assert.equal((await adapter.readFile(pin, path)).code, code);
    assert.equal((await adapter.readFile(pin, path)).code, 'file-missing');
    done();
});

test('uses the established origin approval, redirect and cancellation policy', async () => {
    const outside = fixture([], { ...draft, url: prefix + '-outside' });
    assert.equal(outside.adapter.code, 'origin');
    outside.done();
    const wrongOrigin = fixture([], { ...draft, url: 'https://other.invalid/forge' });
    assert.equal(wrongOrigin.adapter.code, 'origin');
    wrongOrigin.done();
    const redirect = fixture([[repos(1), new Response(null, { status: 302, headers: { Location: api + '/user' } })]]);
    assert.equal((await redirect.adapter.listRepos({ signal: AbortSignal.abort() })).code, 'cancelled');
    assert.equal((await redirect.adapter.listRepos()).code, 'redirect');
    redirect.done();
});

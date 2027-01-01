import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { createGitHubAdapter } from '../v4/git-github.mjs';

const approvedOrigin = 'https://workspace-fixture.invalid';
const routePrefix = '/tools/editor/git';
const token = 'synthetic-workspace-credential';
const draft = { provider: 'github', url: routePrefix + '/forge', token };
const api = approvedOrigin + draft.url + '/api/v3';
const commit = '1'.repeat(40);
const movedCommit = '2'.repeat(40);
const treeSha = '3'.repeat(40);
const blobSha = '4'.repeat(40);
const directorySha = '5'.repeat(40);
const branch = { name: 'feature/workspace', protected: false, commit: { sha: commit } };
const branchesUrl = repo => `${repo}/branches?per_page=100&page=1`;
const treeUrl = (repo, ref = commit) => `${repo}/git/trees/${ref}?recursive=1`;
const fileUrl = (repo, encodedPath, ref = commit) => `${repo}/contents/${encodedPath}?ref=${ref}`;
const repo = api + '/repos/team/notebook';

function blob(path, size, fields = {}) {
    return { path, mode: '100644', type: 'blob', sha: blobSha, size, ...fields };
}

function dir(path, sha = directorySha) {
    return { path, mode: '040000', type: 'tree', sha };
}

function tree(entries, truncated = false) {
    return { sha: treeSha, tree: entries, truncated, url: 'https://ignored.invalid/tree' };
}

function content(path, bytes, fields = {}) {
    return {
        name: path.split('/').at(-1), path, type: 'file', sha: blobSha, size: bytes.length,
        encoding: 'base64', content: Buffer.from(bytes).toString('base64'),
        download_url: 'https://ignored.invalid/' + token,
        ...fields,
    };
}

before(() => mock.method(globalThis, 'fetch', () => assert.fail('Use the injected fixture transport')));
after(() => {
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    mock.restoreAll();
});

function fixture(routes = [], connection = draft) {
    const calls = [];
    const adapter = createGitHubAdapter(connection, {
        approvedOrigin, routePrefix,
        fetcher(url, options) {
            const route = routes[calls.length];
            calls.push({ url, options });
            if (url !== route?.[0]) return new Response(null, { status: 500 });
            return typeof route[1] === 'function' ? route[1]() : Response.json(route[1]);
        },
    });
    assert.equal(adapter.ok, true);
    return { adapter, calls };
}

async function pinBranch(adapter, owner = 'team', name = 'notebook') {
    const listed = await adapter.listBranches(owner, name);
    assert.equal(listed.ok, true);
    const pinned = adapter.pinBranch(listed.branches[0]);
    assert.equal(pinned.ok, true);
    return pinned.pin;
}

function assertReads(calls, urls) {
    assert.deepEqual(calls.map(({ url }) => url), urls);
    for (const { url, options } of calls) {
        assert.equal(url.includes(token), false);
        const { signal, ...request } = options;
        assert.ok(signal instanceof AbortSignal);
        assert.deepEqual(request, {
            method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'manual', cache: 'no-store',
            referrerPolicy: 'no-referrer', headers: {
                Accept: 'application/vnd.github+json',
                Authorization: 'Bearer ' + token,
                'X-GitHub-Api-Version': '2022-11-28',
            },
        });
    }
}

function assertFailure(result, code) {
    assert.deepEqual(Object.keys(result).sort(), ['code', 'error', 'ok']);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(typeof result.error, 'string');
    assert.ok(!result.error.includes(token));
}

test('opens the selected repository at its pinned commit and returns exact text, binary and empty bytes', async () => {
    const owner = 'fixture-team';
    const name = 'notes';
    const selected = api + '/repos/fixture-team/notes';
    const reposUrl = api + '/user/repos?sort=pushed&type=all&per_page=100&page=1';
    const path = 'docs/café #? 100%.txt';
    const encodedPath = 'docs/caf%C3%A9%20%23%3F%20100%25.txt';
    const text = new TextEncoder().encode('\uFEFFcafé\r\n');
    const binary = Uint8Array.of(0, 255, 128, 10, 13);
    const emptyTreeSha = '6'.repeat(40);
    const binarySha = '7'.repeat(40);
    const emptyBlobSha = '8'.repeat(40);
    const encodedText = Buffer.from(text).toString('base64');
    const connection = { ...draft };
    const routes = [
        [reposUrl, [{ id: 12, owner: { login: owner }, name, full_name: `${owner}/${name}`,
            description: null, default_branch: 'main', private: true, html_url: approvedOrigin + '/synthetic' }]],
        [branchesUrl(selected), [branch]],
        [treeUrl(selected), tree([blob(path, text.length), dir('docs'), dir('empty-dir', emptyTreeSha),
            blob('image.bin', binary.length, { mode: '100755', sha: binarySha }),
            blob('empty.txt', 0, { sha: emptyBlobSha })])],
        [branchesUrl(selected), [{ ...branch, commit: { sha: movedCommit } }]],
        [fileUrl(selected, encodedPath), content(path, text, { content: encodedText.slice(0, 4) + '\r\n' + encodedText.slice(4) + '\n' })],
        [fileUrl(selected, 'image.bin'), content('image.bin', binary, { sha: binarySha })],
        [fileUrl(selected, 'empty.txt'), content('empty.txt', [], { sha: emptyBlobSha })],
        [treeUrl(selected, movedCommit), { ...tree([]), sha: emptyTreeSha }],
    ];
    const { adapter, calls } = fixture(routes, connection);
    const { repositories } = await adapter.listRepos();
    const pin = await pinBranch(adapter, repositories[0].owner, repositories[0].name);
    Object.assign(connection, { url: 'https://ignored.invalid', token: 'changed-draft' });
    const listed = await adapter.listTree(pin);
    const textEntry = { name: 'café #? 100%.txt', path, type: 'file', sha: blobSha, size: text.length };
    const binaryEntry = { name: 'image.bin', path: 'image.bin', type: 'file', sha: binarySha, size: binary.length };
    const emptyEntry = { name: 'empty.txt', path: 'empty.txt', type: 'file', sha: emptyBlobSha, size: 0 };
    assert.deepEqual(listed, { ok: true, entries: [textEntry,
        { name: 'docs', path: 'docs', type: 'dir', sha: directorySha, size: 0 },
        { name: 'empty-dir', path: 'empty-dir', type: 'dir', sha: emptyTreeSha, size: 0 }, binaryEntry, emptyEntry] });
    assert.ok(listed.entries.every(Object.isFrozen));
    listed.entries.length = 0;

    const moved = await pinBranch(adapter, owner, name);
    assert.equal(pin.sha, commit);
    assert.equal(moved.sha, movedCommit);
    assertFailure(await adapter.readFile(moved, path), 'tree-required');
    assert.deepEqual(await adapter.readFile(pin, path), { ok: true, file: { ...textEntry, bytes: text } });
    assert.deepEqual(await adapter.readFile(pin, 'image.bin'), { ok: true, file: { ...binaryEntry, bytes: binary } });
    assert.deepEqual(await adapter.readFile(pin, 'empty.txt'), { ok: true, file: { ...emptyEntry, bytes: new Uint8Array() } });
    assert.deepEqual(await adapter.listTree(moved), { ok: true, entries: [] });
    assertFailure(await adapter.readFile(moved, path), 'file-missing');
    assertReads(calls, routes.map(([url]) => url));
});

test('requires an adapter-owned pin and a tree for that exact repository', async () => {
    const otherRepo = api + '/repos/team/other';
    const { adapter, calls } = fixture([
        [branchesUrl(repo), [branch]], [branchesUrl(otherRepo), [branch]], [treeUrl(repo), tree([blob('file', 0)])],
    ]);
    const pin = await pinBranch(adapter);
    const otherPin = await pinBranch(adapter, 'team', 'other');
    const foreign = fixture([[branchesUrl(repo), [branch]]]);
    const foreignPin = await pinBranch(foreign.adapter);
    for (const invalid of [undefined, commit, branch, { ...pin }, { ...pin, repo: 'other' }, foreignPin]) {
        assertFailure(await adapter.listTree(invalid), 'pin');
        assertFailure(await adapter.readFile(invalid, 'file'), 'pin');
    }
    assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
    assert.equal((await adapter.listTree(pin)).ok, true);
    assertFailure(await adapter.readFile(otherPin, 'file'), 'tree-required');
    assertFailure(await adapter.readFile(pin, 'File'), 'file-missing');
    assertReads(calls, [branchesUrl(repo), branchesUrl(otherRepo), treeUrl(repo)]);
    assertReads(foreign.calls, [branchesUrl(repo)]);
});

const invalidPaths = [null, '', '.', '/abs', 'trailing/', 'a//b', 'a/../b', 'a/%2e%2e', 'a/%252f',
    'a%2fb', 'a\\b', 'a:b', 'a\u0000b', 'a\u202eb', '\ud800', 'a/' + token, 'é'.repeat(257),
    Array(25).fill('a').join('/')];

test('rejects path aliases, escapes and unsupported entries before any contents request', async () => {
    const entries = [dir('directory'), blob('link', 4, { mode: '120000' }),
        { path: 'module', type: 'commit', mode: '160000', sha: commit }, blob('big', 1024 * 1024 + 1)];
    const { adapter, calls } = fixture([[branchesUrl(repo), [branch]], [treeUrl(repo), tree(entries)]]);
    const pin = await pinBranch(adapter);
    const listed = await adapter.listTree(pin);
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.entries.map(entry => entry.type), ['dir', 'symlink', 'submodule', 'file']);
    for (const path of invalidPaths) assertFailure(await adapter.readFile(pin, path), 'path');
    for (const path of ['directory', 'link', 'module']) {
        assertFailure(await adapter.readFile(pin, path), 'unsupported-entry');
    }
    assertFailure(await adapter.readFile(pin, 'big'), 'file-limit');
    assertReads(calls, [branchesUrl(repo), treeUrl(repo)]);
});

test('reports missing, malformed, oversized and truncated trees without exposing partial results', async t => {
    const cases = [
        ['truncated', 'tree-truncated', tree([blob('file', 0)], true)],
        ['too many entries', 'tree-limit', tree(Array.from({ length: 1001 }, (_, i) => dir(`dir-${i}`)))],
        ['missing', 'tree-missing', () => new Response(token, { status: 404 })],
        ['no reachable tree', 'tree-unavailable', () => new Response(token, { status: 409 })],
        ['wrong envelope', 'tree', { tree: [] }],
        ['bad JSON', 'tree', () => new Response('malformed ' + token)],
        ['duplicate path', 'tree', tree([dir('file'), blob('file', 0)])],
        ['missing parent', 'tree', tree([blob('parent/file', 0)])],
        ['non-directory parent', 'tree', tree([blob('file', 0), blob('file/child', 0)])],
        ['invalid blob SHA', 'tree', tree([blob('file', 0, { sha: '123' })])],
        ['invalid blob size', 'tree', tree([blob('file', -1)])],
        ['unknown type and mode', 'unsupported-entry', tree([blob('file', 0, { mode: '160000' })])],
        ...invalidPaths.map((path, i) => [`invalid path ${i + 1}`, 'tree', tree([blob('file', 0), blob(path, 0)])]),
    ];
    for (const [name, code, response] of cases) {
        await t.test(name, async () => {
            const { adapter, calls } = fixture([[branchesUrl(repo), [branch]], [treeUrl(repo), response]]);
            const pin = await pinBranch(adapter);
            assertFailure(await adapter.listTree(pin), code);
            assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
            assertReads(calls, [branchesUrl(repo), treeUrl(repo)]);
        });
    }
});

test('accepts only contents matching the pinned file metadata and decoded size', async t => {
    const file = content('file', [97]);
    for (const [name, code, response] of [
        ['different path', 'file', { ...file, path: 'other' }],
        ['different name', 'file', { ...file, name: 'other' }],
        ['different blob', 'file', { ...file, sha: treeSha }],
        ['different metadata size', 'file', { ...file, size: 0 }],
        ['incorrect byte count', 'file', { ...file, content: 'YWI=' }],
        ['invalid Base64', 'file', { ...file, content: '!!!!' }],
        ['invalid padding bits', 'file', { ...file, content: 'YR==' }],
        ['implicit empty contents', 'file', { ...file, content: null }],
        ['unsupported encoding', 'unsupported-encoding', { ...file, encoding: 'none', content: '' }],
        ['directory payload', 'unsupported-entry', [file]],
        ['symlink payload', 'unsupported-entry', { ...file, type: 'symlink' }],
        ['submodule disguised as a file', 'unsupported-entry', { ...file, submodule_git_url: 'https://ignored.invalid' }],
        ['missing file', 'file-missing', () => new Response(token, { status: 404 })],
        ['file endpoint unavailable', 'file-unavailable', () => new Response(token, { status: 500 })],
        ['redirect', 'redirect', () => Response.redirect('https://ignored.invalid/' + token)],
        ['rate limit', 'rate-limit', () => new Response(token, { status: 429 })],
        ['authorization', 'auth', () => new Response(token, { status: 403 })],
    ]) {
        await t.test(name, async () => {
            const routes = [[branchesUrl(repo), [branch]], [treeUrl(repo), tree([blob('file', 1)])],
                [fileUrl(repo, 'file'), response]];
            const { adapter, calls } = fixture(routes);
            const pin = await pinBranch(adapter);
            assert.equal((await adapter.listTree(pin)).ok, true);
            assertFailure(await adapter.readFile(pin, 'file'), code);
            assertReads(calls, routes.map(([url]) => url));
        });
    }
});

test('cancels tree reads and times out file reads through the injected reader', async () => {
    const pending = () => new Promise(() => {});
    const routes = [[branchesUrl(repo), [branch]], [treeUrl(repo), pending],
        [treeUrl(repo), tree([blob('file', 0)])], [fileUrl(repo, 'file'), pending]];
    const { adapter, calls } = fixture(routes);
    const pin = await pinBranch(adapter);
    const controller = new AbortController();
    const listing = adapter.listTree(pin, { signal: controller.signal });
    controller.abort(new Error(token));
    assertFailure(await listing, 'cancelled');
    assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
    assert.equal((await adapter.listTree(pin)).ok, true);
    assertFailure(await adapter.readFile(pin, 'file', { signal: controller.signal }), 'cancelled');
    assertFailure(await adapter.readFile(pin, 'file', { timeoutMs: 10 }), 'timeout');
    assertReads(calls, routes.map(([url]) => url));
    assert.ok(calls[1].options.signal.aborted);
    assert.ok(calls[3].options.signal.aborted);
});

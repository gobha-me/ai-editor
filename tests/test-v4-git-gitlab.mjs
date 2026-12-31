import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { createGitLabAdapter } from '../v4/git-gitlab.mjs';
import { limits } from '../v4/workspace.mjs';

const approvedOrigin = 'https://editor.invalid';
const routePrefix = '/editor/git';
const token = 'fixture-gitlab-marker-78';
const draft = Object.freeze({ provider: 'gitlab', url: routePrefix + '/forge', token });
const api = approvedOrigin + draft.url + '/api/v4';
const reposUrl = page => api + '/projects?membership=true&order_by=last_activity_at&per_page=100&page=' + page;
const branchesUrl = (id, page) => `${api}/projects/${id}/repository/branches?per_page=100&page=${page}`;
const sha = 'a'.repeat(40);
const nextSha = 'b'.repeat(64);
const blobSha = 'c'.repeat(40);
const dirSha = 'd'.repeat(40);
const emptySha = 'e'.repeat(40);
const branchName = 'feature/café';
const treeUrl = (page, ref = sha) =>
    `${api}/projects/41/repository/tree?ref=${ref}&recursive=true&per_page=100&page=${page}`;
const rawUrl = id => `${api}/projects/41/repository/blobs/${id}/raw`;

function project(id, owner = 'engineering/platform/tools', path = 'read-adapter.v4') {
    return {
        id, path, path_with_namespace: owner + '/' + path, namespace: { full_path: owner },
        name: 'Display name', description: null, default_branch: 'main', visibility: 'private',
        web_url: 'https://forge.invalid/' + owner + '/' + path,
    };
}

function branch(name = branchName, id = sha) {
    return { name, protected: true, commit: { id, short_id: id.slice(0, 8) } };
}

function treeEntry(path, fields = {}) {
    return { path, name: path.split('/').at(-1), id: blobSha, type: 'blob', mode: '100644', ...fields };
}

function directory(path) {
    return treeEntry(path, { id: dirSha, type: 'tree', mode: '040000' });
}

before(() => {
    mock.method(globalThis, 'fetch', () => assert.fail('Use the injected fixture transport'));
});
after(() => {
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    mock.restoreAll();
});

function fixture(respond, { connection = draft, ...settings } = {}) {
    const calls = [];
    const fetcher = (url, options) => {
        calls.push({ url, options });
        return respond(calls.length, options);
    };
    const adapter = createGitLabAdapter(connection, { approvedOrigin, routePrefix, fetcher, ...settings });
    return { adapter, calls };
}

function assertReads(calls, urls) {
    assert.deepEqual(calls.map(({ url }) => url), urls);
    for (const { url, options } of calls) {
        assert.equal(url.includes(token), false);
        assert.ok(options.signal instanceof AbortSignal);
        assert.deepEqual(options, {
            method: 'GET', headers: { Accept: 'application/json', 'PRIVATE-TOKEN': token }, signal: options.signal,
            mode: 'cors', credentials: 'omit', redirect: 'manual', cache: 'no-store', referrerPolicy: 'no-referrer',
        });
    }
}

function assertFailure(result, code) {
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.ok(result.error?.length);
    assert.deepEqual(Object.keys(result).sort(), ['code', 'error', 'ok']);
    assert.equal(JSON.stringify(result).includes(token), false);
}

async function workspaceFixture(...responders) {
    const { adapter, calls } = fixture((index, options) => {
        if (index === 1) return Response.json([project(41)]);
        if (index === 2) return Response.json([branch()]);
        return responders[index - 3](options);
    });
    const { repositories: [repository] } = await adapter.listRepos();
    const { branches: [selected] } = await adapter.listBranches(repository);
    return { adapter, calls, repository, pin: adapter.pinBranch(selected).pin };
}

function assertWorkspaceReads(calls, ...urls) {
    assertReads(calls, [reposUrl(1), branchesUrl(41, 1), ...urls]);
}

test('lists subgroup, top-level group, and personal project paths and pins branches to numeric project IDs', async () => {
    const group = project(42, 'engineering', 'archive_2026');
    const personal = project(43, 'dev-user', 'notes');
    delete personal.namespace;
    const connection = { ...draft };
    const { adapter, calls } = fixture(index => {
        if (index === 1) return Response.json([project(41), { ...group, visibility: 'internal' }, {
            ...personal, default_branch: null, visibility: 'public',
        }]);
        return Response.json([branch(branchName, index === 2 ? sha : nextSha)]);
    }, { connection });
    assert.equal(adapter.ok, true);
    assert.equal(calls.length, 0);
    Object.assign(connection, { url: 'https://other.invalid/', token: 'changed-marker', provider: 'github' });

    const listed = await adapter.listRepos();
    assert.deepEqual(listed, { ok: true, repositories: [{
        id: 41, owner: 'engineering/platform/tools', name: 'read-adapter.v4',
        fullName: 'engineering/platform/tools/read-adapter.v4', description: null, defaultBranch: 'main',
        private: true, url: 'https://forge.invalid/engineering/platform/tools/read-adapter.v4',
    }, {
        id: 42, owner: 'engineering', name: 'archive_2026', fullName: 'engineering/archive_2026',
        description: null, defaultBranch: 'main', private: false, url: group.web_url,
    }, {
        id: 43, owner: 'dev-user', name: 'notes', fullName: 'dev-user/notes', description: null,
        defaultBranch: null, private: false, url: personal.web_url,
    }] });
    const [repository, second, third] = listed.repositories;
    assert.ok(listed.repositories.every(Object.isFrozen));
    const other = fixture(() => assert.fail('Selection must belong to its adapter'));
    for (const invalid of [41, repository.fullName, { ...repository }, null]) {
        assertFailure(await adapter.listBranches(invalid), 'repository');
    }
    assertFailure(await other.adapter.listBranches(repository), 'repository');

    const first = await adapter.listBranches(repository);
    assert.deepEqual(first, { ok: true, branches: [{ name: branchName, protected: true, sha }] });
    const [selected] = first.branches;
    assert.ok(Object.isFrozen(selected));
    const pinned = adapter.pinBranch(selected);
    assert.deepEqual(pinned, { ok: true, pin: {
        provider: 'gitlab', projectId: 41, owner: repository.owner, repo: repository.name, branch: branchName, sha,
    } });
    assert.ok(Object.isFrozen(pinned.pin));
    assertFailure(adapter.pinBranch({ ...selected }), 'branch');
    assertFailure(other.adapter.pinBranch(selected), 'branch');
    assert.equal(other.calls.length, 0);

    const refreshed = await adapter.listBranches(repository);
    assert.equal(adapter.pinBranch(refreshed.branches[0]).pin.sha, nextSha);
    assert.strictEqual(adapter.pinBranch(selected).pin, pinned.pin);
    for (const project of [second, third]) {
        const { branches } = await adapter.listBranches(project);
        assert.equal(adapter.pinBranch(branches[0]).pin.projectId, project.id);
    }
    assertReads(calls, [reposUrl(1), branchesUrl(41, 1), branchesUrl(41, 1), branchesUrl(42, 1), branchesUrl(43, 1)]);
});

test('uses the approved base and rejects unapproved drafts before reading', async () => {
    for (const [url, prefix, expected] of [
        [approvedOrigin + '/', undefined, approvedOrigin + '/api/v4'],
        [approvedOrigin + '/nested/forge/', undefined, approvedOrigin + '/nested/forge/api/v4'],
        [draft.url + '/api/v4/', routePrefix, api],
    ]) {
        const { adapter, calls } = fixture(() => Response.json([]), {
            connection: { ...draft, url }, routePrefix: prefix,
        });
        assert.deepEqual(await adapter.listRepos(), { ok: true, repositories: [] });
        assertReads(calls, [reposUrl(1).replace(api, expected)]);
    }

    assertFailure(createGitLabAdapter(draft, { approvedOrigin, routePrefix }), 'transport');
    for (const [connection, settings, code] of [
        [{ provider: 'github' }, {}, 'gitlab-provider'],
        [{ url: api }, { approvedOrigin: undefined }, 'origin'],
        [{ url: 'https://other.invalid' + draft.url }, {}, 'origin'],
        [{ url: routePrefix + '-sibling' }, {}, 'origin'],
        [{ url: routePrefix + '/%2e%2e/escape' }, {}, 'base-url'],
        [{ url: routePrefix + '/%252fescape' }, {}, 'base-url'],
        [{ url: 'https://user@editor.invalid' + draft.url }, {}, 'base-url'],
        [{ url: draft.url + '?echo=' + token }, {}, 'base-url'],
        [{ url: draft.url + '/' + token }, {}, 'base-url'],
        [{ url: 'http://editor.invalid' + draft.url }, { approvedOrigin: 'http://editor.invalid' }, 'insecure-token'],
        [{ token: 'invalid marker' }, {}, 'token'],
    ]) {
        const { adapter, calls } = fixture(() => assert.fail(), { connection: { ...draft, ...connection }, ...settings });
        assertFailure(adapter, code);
        assert.equal(calls.length, 0);
    }
});

test('rebuilds project and branch pages locally and honors a terminal page header', async () => {
    const outsideLink = `<https://outside.invalid/projects/999?token=${token}>; rel="next"`;
    const steps = [
        Response.json([project(41)], { headers: { 'X-Next-Page': '2', Link: outsideLink } }),
        Response.json([project(42, 'org', 'more')]),
        Response.json([branch('main')], { headers: { Link: outsideLink } }),
        Response.json(Array.from({ length: 100 }, (_, i) => branch('feature/' + i)), {
            headers: { 'X-Next-Page': '', Link: outsideLink },
        }),
    ];
    const { adapter, calls } = fixture(index => steps[index - 1]);
    const { repositories } = await adapter.listRepos();
    assert.deepEqual(repositories.map(({ id }) => id), [41, 42]);
    const branches = await adapter.listBranches(repositories[1]);
    assert.equal(branches.branches.length, 101);
    const last = adapter.pinBranch(branches.branches.at(-1));
    assert.equal(last.pin.branch, 'feature/99');
    assert.equal(last.pin.projectId, 42);
    assertReads(calls, [reposUrl(1), reposUrl(2), branchesUrl(42, 1), branchesUrl(42, 2)]);
});

test('continues a full page with hidden or absent headers and stops at the page bound', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => project(i + 1, 'org', 'project-' + i));
    const projects = fixture(index => Response.json(index === 1 ? fullPage : []));
    assert.equal((await projects.adapter.listRepos()).repositories.length, 100);
    assertReads(projects.calls, [reposUrl(1), reposUrl(2)]);

    const capped = fixture(index => index === 1 ? Response.json([project(41)]) :
        Response.json([branch('branch-' + index)], { headers: { 'X-Next-Page': String(index) } }));
    const { repositories: [repository] } = await capped.adapter.listRepos();
    assertFailure(await capped.adapter.listBranches(repository), 'pagination');
    assertReads(capped.calls, [reposUrl(1), ...Array.from({ length: 10 }, (_, i) => branchesUrl(41, i + 1))]);
});

test('rejects inconsistent project names, credential echoes, duplicate records and invalid page data', async () => {
    const sample = project(41);
    for (const records of [
        sample,
        [{ ...sample, id: Number.MAX_SAFE_INTEGER + 1 }],
        [{ ...sample, path: 'display-name' }],
        [{ ...sample, path_with_namespace: 'org/../' + sample.path }],
        [{ ...sample, path_with_namespace: 'org/%252F/' + sample.path }],
        [{ ...sample, namespace: { full_path: 'other-group' } }],
        [{ ...sample, description: token }],
        [{ ...sample, web_url: 'https://user@forge.invalid/project' }],
        [{ ...sample, web_url: 'https://forge.invalid/%66' + token.slice(1) }],
        [sample, project(41, 'other', 'same-id')],
        [sample, { ...sample, id: 42 }],
        Array.from({ length: 101 }, (_, i) => project(i + 1, 'org', 'project-' + i)),
    ]) {
        const { adapter, calls } = fixture(() => Response.json(records));
        assertFailure(await adapter.listRepos(), 'repositories');
        assertReads(calls, [reposUrl(1)]);
    }

    for (const next of ['1', '3', '02', 'https://outside.invalid/?page=2', token]) {
        const { adapter, calls } = fixture(() => Response.json([sample], { headers: { 'X-Next-Page': next } }));
        assertFailure(await adapter.listRepos(), 'repositories');
        assertReads(calls, [reposUrl(1)]);
    }

    for (const laterPage of [[branch('main')], [branch('feature//broken')], [branch(token)], [branch('ref', 'abc123')],
        [{ ...branch('ref'), commit: { sha } }]]) {
        const steps = [Response.json([sample]), Response.json([branch('main')], { headers: { 'X-Next-Page': '2' } }),
            Response.json(laterPage)];
        const { adapter, calls } = fixture(index => steps[index - 1]);
        const { repositories: [repository] } = await adapter.listRepos();
        assertFailure(await adapter.listBranches(repository), 'branches');
        assertReads(calls, [reposUrl(1), branchesUrl(41, 1), branchesUrl(41, 2)]);
    }
});

test('returns sanitized read failures and sends no follow-up request after an error', async () => {
    for (const [code, respond] of [
        ['redirect', () => Response.redirect('https://outside.invalid/' + token)],
        ['auth', () => new Response(token, { status: 401 })],
        ['auth', () => new Response(token, { status: 403 })],
        ['rate-limit', () => new Response(token, { status: 429 })],
        ['unavailable', () => new Response(token, { status: 404 })],
        ['unavailable', () => new Response(token, { status: 503 })],
        ['repositories', () => new Response('invalid JSON ' + token)],
        ['network', () => { throw new Error(token); }],
    ]) {
        const { adapter, calls } = fixture(index => index === 1 ?
            Response.json([project(41)], { headers: { 'X-Next-Page': '2' } }) : respond());
        assertFailure(await adapter.listRepos(), code);
        assertReads(calls, [reposUrl(1), reposUrl(2)]);
    }
});

test('cancels between pages, ignores late responses, and times out a stalled read', async () => {
    const controller = new AbortController();
    let startSecond;
    let finishSecond;
    const secondPage = new Promise(resolve => { startSecond = resolve; });
    const { adapter, calls } = fixture(index => {
        if (index === 1) return Response.json([project(41)], { headers: { 'X-Next-Page': '2' } });
        if (index === 2) return new Promise(resolve => { finishSecond = resolve; startSecond(); });
        return new Promise(() => {});
    });
    const pending = adapter.listRepos({ signal: controller.signal });
    await secondPage;
    controller.abort(new Error(token));
    assertFailure(await pending, 'cancelled');
    assertFailure(await adapter.listRepos({ signal: controller.signal }), 'cancelled');
    finishSecond(Response.json([project(42)], { headers: { 'X-Next-Page': '3' } }));
    assertFailure(await adapter.listRepos({ timeoutMs: 15 }), 'timeout');
    assertReads(calls, [reposUrl(1), reposUrl(2), reposUrl(1)]);
    assert.ok(calls.every(({ options }) => options.signal.aborted));
});

test('lists the numeric project at the pinned commit and reads its exact blobs after the branch moves', async () => {
    const filePath = 'docs/café #? 100%.bin';
    const movedCommit = 'b'.repeat(40);
    const newBlobSha = 'f'.repeat(40);
    const emptyDir = { ...directory('empty-dir'), id: '1'.repeat(40) };
    const movedDir = { ...directory('docs'), id: '2'.repeat(40) };
    const bytes = Uint8Array.of(0xef, 0xbb, 0xbf, 0, 255, 128, 13, 10);
    const { adapter, calls, pin, repository } = await workspaceFixture(
        () => Response.json([treeEntry(filePath)], { headers: { 'X-Next-Page': '2' } }),
        () => Response.json([directory('docs'), emptyDir, treeEntry('executable', { mode: '100755' })], {
            headers: { Link: `<https://ignored.invalid/?marker=${token}>; rel="next"` },
        }),
        () => Response.json([treeEntry('empty', { id: emptySha })]),
        () => Response.json([branch(branchName, movedCommit)]),
        () => new Response(new ReadableStream({
            start(stream) {
                stream.enqueue(bytes.subarray(0, 1));
                stream.enqueue(bytes.subarray(1, 4));
                stream.enqueue(bytes.subarray(4));
                stream.close();
            },
        })),
        () => new Response(null),
        () => Response.json([treeEntry(filePath, { id: newBlobSha }), movedDir]),
        () => new Response('new'),
    );

    assertFailure(await adapter.listTree({ ...pin }), 'pin');
    assertFailure(await adapter.readFile({ ...pin }, filePath), 'pin');
    assertFailure(await adapter.readFile(pin, filePath), 'tree-required');
    const oldFile = { name: 'café #? 100%.bin', path: filePath, type: 'file', sha: blobSha };
    const emptyFile = { name: 'empty', path: 'empty', type: 'file', sha: emptySha };
    const listed = await adapter.listTree(pin);
    assert.deepEqual(listed, { ok: true, entries: [oldFile,
        { name: 'docs', path: 'docs', type: 'dir', sha: dirSha, size: 0 },
        { name: 'empty-dir', path: 'empty-dir', type: 'dir', sha: emptyDir.id, size: 0 },
        { name: 'executable', path: 'executable', type: 'file', sha: blobSha }, emptyFile] });
    assert.ok(listed.entries.every(Object.isFrozen));
    listed.entries.length = 0;

    const { branches: [moved] } = await adapter.listBranches(repository);
    const newPin = adapter.pinBranch(moved).pin;
    assert.equal(newPin.sha, movedCommit);
    assertFailure(await adapter.readFile(newPin, filePath), 'tree-required');
    assert.deepEqual(await adapter.readFile(pin, filePath), { ok: true, file: { ...oldFile, size: bytes.length, bytes } });
    assert.deepEqual(await adapter.readFile(pin, 'empty'), { ok: true, file: { ...emptyFile, size: 0, bytes: new Uint8Array() } });
    assert.equal((await adapter.listTree(newPin)).ok, true);
    const newBytes = new TextEncoder().encode('new');
    assert.deepEqual(await adapter.readFile(newPin, filePath), {
        ok: true, file: { ...oldFile, sha: newBlobSha, size: newBytes.length, bytes: newBytes },
    });
    assertWorkspaceReads(calls, treeUrl(1), treeUrl(2), treeUrl(3), branchesUrl(41, 1), rawUrl(blobSha),
        rawUrl(emptySha), treeUrl(1, movedCommit), rawUrl(newBlobSha));
});

test('excludes symlinks and submodules and only opens listed regular files', async () => {
    const { adapter, calls, pin } = await workspaceFixture(() => Response.json([
        directory('dir'), treeEntry('link', { mode: '120000' }), treeEntry('dir/module', { type: 'commit', mode: '160000' }),
    ]));
    assert.deepEqual(await adapter.listTree(pin), {
        ok: true, entries: [{ name: 'dir', path: 'dir', type: 'dir', sha: dirSha, size: 0 }],
    });
    for (const path of ['dir', 'link', 'dir/module']) assertFailure(await adapter.readFile(pin, path), 'unsupported-entry');
    assertFailure(await adapter.readFile(pin, 'missing'), 'file-missing');
    assertFailure(await adapter.readFile(pin, ''), 'path');
    assertWorkspaceReads(calls, treeUrl(1));
});

test('distinguishes empty, missing and unavailable pinned trees and blobs', async () => {
    const { adapter, calls, pin } = await workspaceFixture(
        () => new Response(token, { status: 404 }),
        () => new Response(token, { status: 503 }),
        () => Response.json([]),
        () => Response.json([treeEntry('file')]),
        () => new Response(token, { status: 404 }),
        () => new Response(token, { status: 503 }),
        () => new Response(token, { status: 403 }),
    );
    for (const code of ['tree-missing', 'tree-unavailable']) {
        const result = await adapter.listTree(pin);
        assertFailure(result, code);
        assert.match(result.error, /GitLab/);
        assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
    }
    assert.deepEqual(await adapter.listTree(pin), { ok: true, entries: [] });
    assertFailure(await adapter.readFile(pin, 'file'), 'file-missing');
    assert.equal((await adapter.listTree(pin)).ok, true);
    for (const code of ['file-missing', 'file-unavailable', 'auth']) {
        assertFailure(await adapter.readFile(pin, 'file'), code);
    }
    assertWorkspaceReads(calls, treeUrl(1), treeUrl(1), treeUrl(1), treeUrl(1), rawUrl(blobSha), rawUrl(blobSha), rawUrl(blobSha));
});

test('rejects malformed or incomplete trees without committing entries from earlier pages', async t => {
    for (const [label, secondPage, code] of [
        ['duplicate path', () => Response.json([treeEntry('file')]), 'tree'],
        ['missing parent', () => Response.json([treeEntry('missing/child')]), 'tree'],
        ['file parent', () => Response.json([treeEntry('file/child')]), 'tree'],
        ['wrong basename', () => Response.json([treeEntry('other', { name: 'wrong' })]), 'tree'],
        ['unsupported mode', () => Response.json([treeEntry('other', { mode: '160000' })]), 'tree'],
        ['invalid object ID', () => Response.json([treeEntry('other', { id: 'short' })]), 'tree'],
        ['invalid JSON', () => new Response('invalid JSON ' + token), 'tree'],
        ['missing page', () => new Response(token, { status: 404 }), 'tree-missing'],
    ]) {
        await t.test(label, async () => {
            const { adapter, calls, pin } = await workspaceFixture(
                () => Response.json([treeEntry('file')], { headers: { 'X-Next-Page': '2' } }), secondPage,
            );
            assertFailure(await adapter.listTree(pin), code);
            assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
            assertWorkspaceReads(calls, treeUrl(1), treeUrl(2));
        });
    }
});

test('bounds tree pagination and accepts a complete tree at the workspace entry limit', async () => {
    const pages = Array.from({ length: 10 }, (_, page) =>
        Array.from({ length: 100 }, (_, index) => treeEntry(`file-${page * 100 + index}`)));
    const { adapter, calls, pin } = await workspaceFixture(
        ...pages.map(page => () => Response.json(page)),
        ...pages.map((page, index) => () => Response.json(page, { headers: index === 9 ? { 'X-Next-Page': '' } : {} })),
    );
    assertFailure(await adapter.listTree(pin), 'pagination');
    assertFailure(await adapter.readFile(pin, 'file-0'), 'tree-required');
    assert.equal((await adapter.listTree(pin)).entries.length, limits.entries);
    const urls = pages.map((_, index) => treeUrl(index + 1));
    assertWorkspaceReads(calls, ...urls, ...urls);
});

test('rejects a partial raw response and still permits a complete blob read', async () => {
    const complete = Uint8Array.of(1, 2, 3);
    const { adapter, calls, pin } = await workspaceFixture(
        () => Response.json([treeEntry('file')]),
        () => new Response(complete.subarray(1, 2), {
            status: 206,
            headers: { 'Content-Range': 'bytes 1-1/3' },
        }),
        () => new Response(complete),
    );

    assert.equal((await adapter.listTree(pin)).ok, true);
    assertFailure(await adapter.readFile(pin, 'file'), 'file-unavailable');
    assert.deepEqual((await adapter.readFile(pin, 'file')).file.bytes, complete);
    assertReads(calls, [reposUrl(1), branchesUrl(41, 1), treeUrl(1), rawUrl(blobSha), rawUrl(blobSha)]);
});

test('enforces the workspace byte limit during raw reads and cancels an oversized body', async () => {
    let cancelled = false;
    const chunk = new Uint8Array(limits.fileBytes);
    chunk[chunk.length - 1] = 255;
    const { adapter, calls, pin } = await workspaceFixture(
        () => Response.json([treeEntry('file')]),
        () => new Response(chunk),
        () => new Response(new ReadableStream({
            start(stream) {
                stream.enqueue(chunk);
                stream.enqueue(Uint8Array.of(1));
            },
            cancel() { cancelled = true; },
        })),
    );
    assert.equal((await adapter.listTree(pin)).ok, true);
    assert.deepEqual(await adapter.readFile(pin, 'file'), {
        ok: true, file: { name: 'file', path: 'file', type: 'file', sha: blobSha, size: chunk.length, bytes: chunk },
    });
    assertFailure(await adapter.readFile(pin, 'file'), 'file-limit');
    assert.equal(cancelled, true);
    assertWorkspaceReads(calls, treeUrl(1), rawUrl(blobSha), rawUrl(blobSha));
});

test('cancels paginated tree reads and times out a stalled raw response body', async () => {
    const controller = new AbortController();
    let finishPage;
    let bodyCancelled = false;
    const { adapter, calls, pin } = await workspaceFixture(
        () => Response.json([treeEntry('file')], { headers: { 'X-Next-Page': '2' } }),
        () => new Promise(resolve => { finishPage = resolve; controller.abort(new Error(token)); }),
        () => Response.json([treeEntry('file')]),
        () => new Response(new ReadableStream({ cancel() { bodyCancelled = true; } })),
    );
    assertFailure(await adapter.listTree(pin, { signal: controller.signal }), 'cancelled');
    assertFailure(await adapter.readFile(pin, 'file'), 'tree-required');
    finishPage(Response.json([treeEntry('late')], { headers: { 'X-Next-Page': '3' } }));
    assert.equal((await adapter.listTree(pin)).ok, true);
    assertFailure(await adapter.readFile(pin, 'file', { signal: controller.signal }), 'cancelled');
    assertFailure(await adapter.readFile(pin, 'file', { timeoutMs: 15 }), 'timeout');
    assert.equal(bodyCancelled, true);
    assertWorkspaceReads(calls, treeUrl(1), treeUrl(2), treeUrl(1), rawUrl(blobSha));
    assert.ok(calls[3].options.signal.aborted);
    assert.ok(calls[5].options.signal.aborted);
});

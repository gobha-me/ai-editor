import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { createGitHubAdapter } from '../v4/git-github.mjs';

const approvedOrigin = 'https://forge.invalid';
const token = 'synthetic-github-token-92';
const draft = Object.freeze({ provider: 'github', url: '/editor/git/forge', token });
const routePrefix = '/editor/git';
const apiBase = approvedOrigin + draft.url + '/api/v3';
const sha = '0123456789abcdef0123456789abcdef01234567';
const nextSha = 'a'.repeat(40);
const branchName = 'feature/café';
const repoPayload = Object.freeze({
    id: 41,
    owner: { login: 'example-org' },
    name: 'notes',
    full_name: 'example-org/notes',
    description: null,
    default_branch: 'main',
    private: true,
    html_url: approvedOrigin + '/example-org/notes',
    clone_url: 'https://unused.invalid/repo',
});
const branchPayload = Object.freeze({
    name: branchName,
    protected: true,
    commit: { sha, url: 'https://unused.invalid/commit' },
});

before(() => {
    mock.method(globalThis, 'fetch', () => assert.fail('Use the injected fixture transport'));
});
after(() => {
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    mock.restoreAll();
});

function fixture(respond, settings = {}, connection = draft) {
    const calls = [];
    const fetcher = (url, options) => {
        calls.push({ url, options });
        return respond(calls.length);
    };
    const adapter = createGitHubAdapter(connection, { approvedOrigin, routePrefix, fetcher, ...settings });
    return { adapter, calls };
}

function assertReads(calls, expectedUrls) {
    assert.deepEqual(calls.map(call => call.url), expectedUrls);
    for (const { url, options } of calls) {
        assert.equal(url.includes(token), false);
        assert.equal(options.method, 'GET');
        assert.equal(Object.hasOwn(options, 'body'), false);
        assert.equal(options.mode, 'cors');
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'manual');
        assert.equal(options.cache, 'no-store');
        assert.equal(options.referrerPolicy, 'no-referrer');
        assert.ok(options.signal instanceof AbortSignal);
        assert.deepEqual(options.headers, {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + token,
            'X-GitHub-Api-Version': '2022-11-28',
        });
    }
}

function assertFailure(result, code) {
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.length);
    assert.deepEqual(Object.keys(result).sort(), ['code', 'error', 'ok']);
    assert.equal(JSON.stringify(result).includes(token), false);
}

test('normalizes GitHub repositories and pins a slash branch from its exact listed commit', async () => {
    const { adapter, calls } = fixture(request => {
        if (request === 1) return Response.json([repoPayload]);
        if (request === 2) return Response.json([branchPayload]);
        return Response.json([{ ...branchPayload, commit: { sha: nextSha } }]);
    });
    assert.equal(adapter.ok, true);
    assert.equal(calls.length, 0);

    const repos = await adapter.listRepos();
    const repository = {
        id: 41, owner: 'example-org', name: 'notes', fullName: 'example-org/notes',
        description: null, defaultBranch: 'main', private: true, url: approvedOrigin + '/example-org/notes',
    };
    assert.deepEqual(repos, { ok: true, repositories: [repository] });
    const { owner, name } = repos.repositories[0];
    const listed = await adapter.listBranches(owner, name);
    assert.deepEqual(listed, { ok: true, branches: [{ name: branchName, protected: true, sha }] });
    const [branch] = listed.branches;
    assert.ok(Object.isFrozen(branch));
    const pinned = adapter.pinBranch(branch);
    assert.deepEqual(pinned, { ok: true, pin: { provider: 'github', owner, repo: name, branch: branchName, sha } });
    assert.ok(Object.isFrozen(pinned.pin));
    assertFailure(adapter.pinBranch({ ...branch }), 'branch');
    const other = fixture(() => Response.json([]));
    assertFailure(other.adapter.pinBranch(branch), 'branch');
    assert.equal(other.calls.length, 0);
    assert.equal(calls.length, 2);

    const updated = await adapter.listBranches(owner, name);
    assert.equal(adapter.pinBranch(updated.branches[0]).pin.sha, nextSha);
    assert.equal(adapter.pinBranch(branch).pin.sha, sha);
    const branchUrl = apiBase + '/repos/example-org/notes/branches?per_page=100&page=1';
    assertReads(calls, [apiBase + '/user/repos?sort=pushed&type=all&per_page=100&page=1', branchUrl, branchUrl]);
});

test('composes listing routes from the approved cloud or enterprise base', async t => {
    const cloud = 'https://api.github.com';
    for (const [name, url, origin, prefix, base] of [
        ['cloud root', cloud + '/', cloud, undefined, cloud],
        ['enterprise mount', approvedOrigin + '/nested/forge/', approvedOrigin, undefined,
            approvedOrigin + '/nested/forge/api/v3'],
        ['configured enterprise API mount', approvedOrigin + '/nested/forge/api/v3/', approvedOrigin, undefined,
            approvedOrigin + '/nested/forge/api/v3'],
        ['same-origin mount', '/editor/git/f%C3%B8rge', approvedOrigin, routePrefix,
            approvedOrigin + '/editor/git/f%C3%B8rge/api/v3'],
    ]) {
        await t.test(name, async () => {
            const { adapter, calls } = fixture(() => Response.json([]), { approvedOrigin: origin, routePrefix: prefix },
                { ...draft, url });
            assert.deepEqual(await adapter.listRepos(), { ok: true, repositories: [] });
            assert.deepEqual(await adapter.listBranches('owner ü#', 'repo ?%'), { ok: true, branches: [] });
            assertReads(calls, [
                base + '/user/repos?sort=pushed&type=all&per_page=100&page=1',
                base + '/repos/owner%20%C3%BC%23/repo%20%3F%25/branches?per_page=100&page=1',
            ]);
        });
    }
});

test('requires a GitHub draft, explicit transport, approved origin and safe route segments', async () => {
    assertFailure(createGitHubAdapter(draft, { approvedOrigin, routePrefix }), 'transport');
    for (const [changes, settings, code] of [
        [{ provider: 'gitlab' }, {}, 'github-provider'],
        [{}, { approvedOrigin: undefined }, 'base-url'],
        [{ url: apiBase }, { approvedOrigin: undefined }, 'origin'],
        [{ url: 'https://other.invalid/editor/git' }, {}, 'origin'],
        [{ url: '/editor/git-sibling' }, {}, 'origin'],
        [{ url: '/editor/git/%2e%2e/escape' }, {}, 'base-url'],
        [{ url: '/editor/git/forge?redirect=other' }, {}, 'base-url'],
        [{ url: '//forge.invalid/editor/git' }, {}, 'base-url'],
        [{ url: 'https://me@forge.invalid/editor/git' }, {}, 'base-url'],
        [{ token: 'bad token' }, {}, 'token'],
    ]) {
        const { adapter, calls } = fixture(() => assert.fail(), settings, { ...draft, ...changes });
        assertFailure(adapter, code);
        assert.equal(calls.length, 0);
    }

    const { adapter, calls } = fixture(() => assert.fail());
    for (const segment of ['', '.', '..', '%2e%2e', '%252f', 'nested/name', 'nested\\name', 'bad\nname', '\ud800', token]) {
        assertFailure(await adapter.listBranches(segment, 'notes'), 'repository');
        assertFailure(await adapter.listBranches('example-org', segment), 'repository');
    }
    assert.equal(calls.length, 0);

    for (const [credential, owner, repo] of [['owner/repo', 'owner', 'repo'], ['%23', 'owner', 'repo#']]) {
        const fixtureRoute = fixture(() => assert.fail(), {}, { ...draft, token: credential });
        assertFailure(await fixtureRoute.adapter.listBranches(owner, repo), 'repository');
        assert.equal(fixtureRoute.calls.length, 0);
    }
});

test('rebuilds every repository and branch page from the original approved base', async () => {
    const connection = { ...draft };
    const { adapter, calls } = fixture(request => {
        const headers = { Link: '<https://other.invalid/escape?page=999&ref=wrong>; rel="next"' };
        if (request === 1) return Response.json([repoPayload], { headers });
        if (request === 2) return Response.json([{ ...repoPayload, id: 42, name: 'second', full_name: 'example-org/second',
            html_url: approvedOrigin + '/example-org/second' }]);
        if (request === 3) return Response.json([{ ...branchPayload, name: 'main' }], { headers });
        return Response.json([branchPayload]);
    }, {}, connection);
    Object.assign(connection, { url: 'https://other.invalid', token: 'different-token' });

    assert.deepEqual((await adapter.listRepos()).repositories.map(repo => repo.name), ['notes', 'second']);
    const listed = await adapter.listBranches('example-org', 'second');
    assert.deepEqual(listed.branches.map(branch => branch.name), ['main', branchName]);
    assert.equal(adapter.pinBranch(listed.branches[1]).pin.repo, 'second');
    assertReads(calls, [
        apiBase + '/user/repos?sort=pushed&type=all&per_page=100&page=1',
        apiBase + '/user/repos?sort=pushed&type=all&per_page=100&page=2',
        apiBase + '/repos/example-org/second/branches?per_page=100&page=1',
        apiBase + '/repos/example-org/second/branches?per_page=100&page=2',
    ]);
});

test('lists both branch pages when type precedes rel in the Link header', async () => {
    const branchUrl = apiBase + '/repos/example-org/notes/branches?per_page=100&page=';
    const { adapter, calls } = fixture(request => {
        if (request === 1) {
            return Response.json([branchPayload], { headers: {
                Link: `<${branchUrl}2>; type="application/json"; rel="next", <${branchUrl}2>; rel="last"`,
            } });
        }
        return Response.json([{ ...branchPayload, name: 'main', commit: { sha: nextSha } }], { headers: {
            Link: `<${branchUrl}1>; title="First page, previous; rel=next"; rel="prev"`,
        } });
    });

    assert.deepEqual(await adapter.listBranches('example-org', 'notes'), { ok: true, branches: [
        { name: branchName, protected: true, sha },
        { name: 'main', protected: true, sha: nextSha },
    ] });
    assertReads(calls, [branchUrl + '1', branchUrl + '2']);
});

test('returns a fixed failure when pagination exceeds its bound', async () => {
    const { adapter, calls } = fixture(page => Response.json([{ ...branchPayload, name: 'branch-' + page }], {
        headers: { Link: '</outside>; rel="prev", </outside?page=999>; rel="next"' },
    }));
    assertFailure(await adapter.listBranches('example-org', 'notes'), 'pagination');
    assertReads(calls, Array.from({ length: 10 }, (_, index) =>
        apiBase + '/repos/example-org/notes/branches?per_page=100&page=' + (index + 1)));
});

test('rejects malformed repository and branch payloads without exposing partial results', async t => {
    const cases = [
        ['invalid repository JSON', 'repositories', () => new Response('bad json ' + token)],
        ['non-list repositories', 'repositories', () => Response.json({ items: [repoPayload] })],
        ['missing owner', 'repositories', () => Response.json([repoPayload, { ...repoPayload, owner: {} }])],
        ['escaped repository segment', 'repositories', () => Response.json([{ ...repoPayload, name: '%2e%2e' }])],
        ['inconsistent full name', 'repositories', () => Response.json([{ ...repoPayload, full_name: 'other/notes' }])],
        ['invalid repository URL', 'repositories', () => Response.json([{ ...repoPayload, html_url: 'javascript:bad()' }])],
        ['credential echo in repository', 'repositories', () => Response.json([{ ...repoPayload, description: token }])],
        ['invalid branch JSON', 'branches', () => new Response('bad json ' + token)],
        ['non-list branches', 'branches', () => Response.json(branchPayload)],
        ['empty branch', 'branches', () => Response.json([{ ...branchPayload, name: '' }])],
        ['malformed nested branch', 'branches', () => Response.json([{ ...branchPayload, name: 'feature//broken' }])],
        ['credential echo in branch', 'branches', () => Response.json([{ ...branchPayload, name: token }])],
        ['missing commit', 'branches', () => Response.json([{ ...branchPayload, commit: null }])],
        ['abbreviated SHA', 'branches', () => Response.json([{ ...branchPayload, commit: { sha: sha.slice(0, 7) } }])],
        ['nonhex SHA', 'branches', () => Response.json([{ ...branchPayload, commit: { sha: 'g'.repeat(40) } }])],
        ['duplicate branch', 'branches', () => Response.json([branchPayload, {
            ...branchPayload, commit: { sha: nextSha },
        }])],
    ];
    for (const [name, code, respond] of cases) {
        await t.test(name, async () => {
            const { adapter, calls } = fixture(respond);
            const result = code === 'repositories' ? await adapter.listRepos() : await adapter.listBranches('org', 'repo');
            assertFailure(result, code);
            assert.equal(calls.length, 1);
        });
    }
});

test('shares the connection read statuses and stops on redirects, HTTP errors, and transport failures', async t => {
    for (const [code, respond] of [
        ['redirect', () => Response.redirect('https://outside.invalid/' + token)],
        ['redirect', () => ({ type: 'opaqueredirect', status: 0 })],
        ['auth', () => new Response(token, { status: 401 })],
        ['rate-limit', () => new Response(token, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } })],
        ['unavailable', () => new Response(token, { status: 404 })],
        ['network', () => { throw new Error(token); }],
    ]) {
        await t.test(code, async () => {
            const { adapter, calls } = fixture(respond);
            assertFailure(await adapter.listRepos(), code);
            assertReads(calls, [apiBase + '/user/repos?sort=pushed&type=all&per_page=100&page=1']);
        });
    }
});

test('cancels or times out stalled listing reads', async () => {
    const controller = new AbortController();
    const { adapter, calls } = fixture(() => new Promise(() => {}));
    const loading = adapter.listRepos({ signal: controller.signal });
    controller.abort(new Error(token));
    assertFailure(await loading, 'cancelled');
    assertFailure(await adapter.listRepos({ signal: controller.signal }), 'cancelled');
    assertFailure(await adapter.listBranches('org', 'repo', { timeoutMs: 15 }), 'timeout');
    assertReads(calls, [
        apiBase + '/user/repos?sort=pushed&type=all&per_page=100&page=1',
        apiBase + '/repos/org/repo/branches?per_page=100&page=1',
    ]);
    assert.ok(calls.every(call => call.options.signal.aborted));
});

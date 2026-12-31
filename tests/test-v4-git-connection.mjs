import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { previewGitConnection, testGitConnection } from '../v4/git-connection.mjs';

const token = 'fixture-only-secret-9e47';
const approvedOrigin = 'https://forge.invalid';
const draft = Object.freeze({ provider: 'gitea', url: approvedOrigin + '/mount', token });

before(() => {
    mock.method(globalThis, 'fetch', () => assert.fail('Use the local fake fetch for every provider request'));
});
after(() => {
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    mock.restoreAll();
});

function fakeFetch(respond) {
    const calls = [];
    const fetcher = (url, options) => {
        calls.push({ url, options });
        return respond();
    };
    return { calls, fetcher };
}

function assertRead(calls, expectedUrl) {
    assert.equal(calls.length, 1);
    const [{ url, options }] = calls;
    assert.equal(url, expectedUrl);
    assert.equal(options.method, 'GET');
    assert.equal(Object.hasOwn(options, 'body'), false);
    assert.equal(options.mode, 'cors');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(url.includes(token), false);
    return new Headers(options.headers);
}

function assertFailure(result, code) {
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.ok(result.error.length);
    assert.equal(Object.hasOwn(result, 'user'), false);
    assert.equal(JSON.stringify(result).includes(token), false);
}

test('normalizes the authenticated username for each provider with one bodyless GET', async t => {
    const cloud = 'https://api.github.com';
    const gitlab = 'https://gitlab.com';
    for (const [name, provider, origin, base, endpoint, payload, expectedUser, authName, authValue] of [
        ['GitHub cloud', 'github', cloud, cloud + '/', '/user',
            { login: 'hub-user', name: 'Display Name' }, 'hub-user', 'Authorization', 'Bearer ' + token],
        ['GitHub Enterprise', 'github', approvedOrigin, approvedOrigin + '/forge',
            '/forge/api/v3/user', { login: 'enterprise-user' }, 'enterprise-user', 'Authorization', 'Bearer ' + token],
        ['GitHub Enterprise API base', 'github', approvedOrigin, approvedOrigin + '/nested/api/forge/api/v3/',
            '/nested/api/forge/api/v3/user', { login: 'enterprise-user' }, 'enterprise-user', 'Authorization', 'Bearer ' + token],
        ['GitLab cloud', 'gitlab', gitlab, gitlab, '/api/v4/user',
            { username: 'lab-user' }, 'lab-user', 'PRIVATE-TOKEN', token],
        ['GitLab self-hosted', 'gitlab', approvedOrigin, approvedOrigin + '/mount/api/v4/',
            '/mount/api/v4/user', { username: 'self-hosted-user' }, 'self-hosted-user', 'PRIVATE-TOKEN', token],
        ['Gitea instance', 'gitea', approvedOrigin, approvedOrigin + '/mount', '/mount/api/v1/user',
            { login: 'tea-user', username: 'other-field' }, 'tea-user', 'Authorization', 'token ' + token],
        ['Gitea API base', 'gitea', approvedOrigin, approvedOrigin + '/mount/api/v1/', '/mount/api/v1/user',
            { login: 'tea-user' }, 'tea-user', 'Authorization', 'token ' + token],
    ]) {
        await t.test(name, async () => {
            const { calls, fetcher } = fakeFetch(() => Response.json(payload));
            const result = await testGitConnection({ provider, url: base, token }, { approvedOrigin: origin, fetcher });
            assert.deepEqual(result, { ok: true, user: expectedUser });
            const headers = assertRead(calls, origin + endpoint);
            assert.equal(headers.get(authName), authValue);
            assert.equal(headers.has(authName === 'Authorization' ? 'PRIVATE-TOKEN' : 'Authorization'), false);
            assert.equal(headers.has('Content-Type'), false);
            if (provider === 'github') {
                assert.equal(headers.get('Accept'), 'application/vnd.github+json');
                assert.equal(headers.get('X-GitHub-Api-Version'), '2022-11-28');
            }
        });
    }
});

test('keeps a same-origin proxy request beneath its configured mount', async () => {
    const routePrefix = '/intranet/editor/git/';
    for (const url of [routePrefix + 'f%C3%B8rge', approvedOrigin + routePrefix + 'f%C3%B8rge']) {
        const { calls, fetcher } = fakeFetch(() => Response.json({ login: 'proxy-user' }));
        assert.deepEqual(await testGitConnection({ ...draft, url }, { approvedOrigin, routePrefix, fetcher }),
            { ok: true, user: 'proxy-user' });
        assertRead(calls, approvedOrigin + routePrefix + 'f%C3%B8rge/api/v1/user');
    }
});

test('previews only validated canonical bases and scopes the deployment route to its own origin', () => {
    const routePrefix = '/mount';
    const policy = { appOrigin: approvedOrigin, routePrefix };
    for (const url of [routePrefix, approvedOrigin.toUpperCase() + '/mount/']) {
        assert.deepEqual(previewGitConnection({ ...draft, url }, policy), {
            ok: true, provider: 'gitea', baseUrl: draft.url, origin: approvedOrigin, routePrefix,
        });
    }
    const directOrigin = 'https://direct.invalid';
    assert.deepEqual(previewGitConnection({ ...draft, url: directOrigin }, policy), {
        ok: true, provider: 'gitea', baseUrl: directOrigin + '/', origin: directOrigin, routePrefix: undefined,
    });

    for (const [url, changes, code] of [
        [draft.url, { routePrefix: undefined }, 'origin'],
        ['/mount', { routePrefix: undefined }, 'base-url'],
        [draft.url, { routePrefix: '/' }, 'origin'],
        [draft.url, { routePrefix: '/other/../mount' }, 'origin'],
        [approvedOrigin + '/mount-sibling', {}, 'origin'],
        ['/mount-sibling', {}, 'origin'],
        ['/mount/prefix-%5A-suffix', {}, 'base-url'],
        [approvedOrigin + '/mount/prefix-%5A-suffix', {}, 'base-url'],
    ]) {
        const result = previewGitConnection({ ...draft, url, token: 'Z' }, { ...policy, ...changes });
        assertFailure(result, code);
        assert.equal(Object.hasOwn(result, 'baseUrl'), false);
    }
});

test('rejects unsafe or unapproved settings before sending a request', async t => {
    for (const [name, changes, options, code] of [
        ['unsupported provider', { provider: 'local' }, {}, 'provider'],
        ['unknown provider key', { provider: '__proto__' }, {}, 'provider'],
        ['missing origin approval', {}, { approvedOrigin: undefined }, 'origin'],
        ['different origin', { url: 'https://other.invalid/mount' }, {}, 'origin'],
        ['different port', { url: 'https://forge.invalid:8443/mount' }, {}, 'origin'],
        ['userinfo', { url: 'https://' + token + '@forge.invalid/mount' }, {}, 'base-url'],
        ['empty userinfo', { url: 'https://@forge.invalid/mount' }, {}, 'base-url'],
        ['query', { url: draft.url + '?key=' + token }, {}, 'base-url'],
        ['fragment', { url: draft.url + '#key' }, {}, 'base-url'],
        ['literal dot segment', { url: draft.url + '/../git' }, {}, 'base-url'],
        ['encoded dot segment', { url: draft.url + '/.%2E/git' }, {}, 'base-url'],
        ['nested encoded dot segment', { url: draft.url + '/%252e%252e/git' }, {}, 'base-url'],
        ['backslash', { url: draft.url + '\\git' }, {}, 'base-url'],
        ['encoded slash', { url: draft.url + '/%2f..%2fgit' }, {}, 'base-url'],
        ['encoded backslash', { url: draft.url + '/%5cgit' }, {}, 'base-url'],
        ['invalid UTF-8 escape', { url: draft.url + '/%ff' }, {}, 'base-url'],
        ['protocol-relative base', { url: '//forge.invalid/mount' }, { routePrefix: '/mount' }, 'base-url'],
        ['relative base without a configured route', { url: '/mount' }, {}, 'base-url'],
        ['sibling of configured route', { url: '/mount-other' }, { routePrefix: '/mount' }, 'origin'],
        ['absolute base outside the configured route', { url: approvedOrigin + '/other' },
            { routePrefix: '/mount' }, 'origin'],
        ['malformed route prefix', {}, { routePrefix: '/other/../mount' }, 'origin'],
        ['token in the path', { url: draft.url + '/prefix-' + token }, {}, 'base-url'],
        ['literal escape in a pasted token', { url: draft.url + '/%61bc', token: '%61bc' }, {}, 'base-url'],
        ['missing token', { token: '' }, {}, 'token'],
        ['token with line break', { token: token + '\n' }, {}, 'token'],
        ['insecure remote', { url: 'http://forge.invalid/mount' },
            { approvedOrigin: 'http://forge.invalid' }, 'insecure-token'],
    ]) {
        await t.test(name, async () => {
            const { calls, fetcher } = fakeFetch(() => Response.json({ login: 'fixture-user' }));
            const result = await testGitConnection({ ...draft, ...changes }, { approvedOrigin, fetcher, ...options });
            assertFailure(result, code);
            assert.equal(calls.length, 0);
        });
    }
});

test('rejects token substrings in configured destinations without calling fetch', async t => {
    const lengths = [...Array.from({ length: 16 }, (_, index) => index + 1), 32, 128];
    const expected = { ok: false, code: 'base-url', error: 'Enter a direct HTTP or HTTPS Git base URL.' };
    for (const [name, base, part, routePrefix] of [
        ['raw absolute path', draft.url, 'Z'],
        ['decoded absolute path', draft.url, '%5A'],
        ['raw proxy path', '/mount', 'Z', '/mount'],
        ['decoded proxy path', '/mount', '%5A', '/mount'],
        ['raw absolute proxy path', draft.url, 'Z', '/mount'],
        ['decoded absolute proxy path', draft.url, '%5A', '/mount'],
    ]) {
        await t.test(name, async () => {
            const { calls, fetcher } = fakeFetch(() => Response.json({ login: 'fixture-login' }));
            for (const length of lengths) {
                const url = base + '/prefix-' + part.repeat(length) + '-suffix';
                const result = await testGitConnection({ ...draft, url, token: 'Z'.repeat(length) },
                    { approvedOrigin, routePrefix, fetcher });
                assert.equal(calls.length, 0, `Token length ${length}`);
                assert.deepEqual(result, expected, `Token length ${length}`);
            }
        });
    }

    for (const [name, url, credential, routePrefix] of [
        ['literal percent escape', draft.url + '/prefix-%5A-suffix', '%5A'],
        ['decoded text spanning path segments', draft.url + '/prefix-%5A/%5A-suffix', 'Z/Z'],
        ['raw host before lowercasing', 'https://fORge.invalid/mount', 'OR'],
        ['decoded raw host before lowercasing', 'https://f%4F%52ge.invalid/mount', 'OR'],
        ['canonical host after lowercasing', 'https://fORge.invalid/mount', 'or'],
        ['canonical path after escaping', draft.url + '/prefix-<-suffix', '%3C'],
        ['resolved proxy origin', '/mount', 'or', '/mount'],
    ]) {
        await t.test(name, async () => {
            const { calls, fetcher } = fakeFetch(() => Response.json({ login: 'fixture-login' }));
            const result = await testGitConnection({ ...draft, url, token: credential },
                { approvedOrigin, routePrefix, fetcher });
            assert.equal(calls.length, 0);
            assert.deepEqual(result, expected);
        });
    }
});

test('accepts a short token when it only matches a generated provider path', async () => {
    const { calls, fetcher } = fakeFetch(() => Response.json({ login: 'fixture-login' }));
    const result = await testGitConnection({ ...draft, token: '1' }, { approvedOrigin, fetcher });
    assert.deepEqual(result, { ok: true, user: 'fixture-login' });
    const headers = assertRead(calls, draft.url + '/api/v1/user');
    assert.equal(headers.get('Authorization'), 'token 1');
});

test('reports rejected, unavailable, and invalid identities with safe diagnostics', async t => {
    for (const [name, respond, code, provider = 'gitea'] of [
        ['unauthorized', () => Response.json({ message: token }, { status: 401 }), 'auth', 'github'],
        ['forbidden', () => Response.json({ message: token }, { status: 403 }), 'auth', 'gitlab'],
        ['missing identity route', () => new Response(token, { status: 404 }), 'unavailable'],
        ['provider unavailable', () => new Response(token, { status: 503 }), 'unavailable', 'gitlab'],
        ['rate limited', () => new Response(token, { status: 429 }), 'rate-limit'],
        ['GitHub forbidden rate limit', () => new Response(token, {
            status: 403, headers: { 'X-RateLimit-Remaining': '0' },
        }), 'rate-limit', 'github'],
        ['network error', () => { throw new Error(token); }, 'network'],
        ['redirect', () => Response.redirect('https://other.invalid/' + token), 'redirect'],
        ['opaque redirect', () => ({ type: 'opaqueredirect', status: 0 }), 'redirect'],
        ['non-JSON success body', () => new Response('Invalid JSON ' + token), 'identity'],
        ['display name without login', () => Response.json({ name: 'Display Name' }), 'identity', 'github'],
        ['GitLab login without username', () => Response.json({ login: 'wrong-field' }), 'identity', 'gitlab'],
        ['empty user', () => Response.json({ login: '  ' }), 'identity'],
        ['non-string user', () => Response.json({ login: 17 }), 'identity'],
        ['credential echo in username', () => Response.json({ login: 'user-' + token }), 'identity'],
    ]) {
        await t.test(name, async () => {
            const suffix = { github: '/api/v3', gitlab: '/api/v4', gitea: '/api/v1' }[provider];
            const { calls, fetcher } = fakeFetch(respond);
            const result = await testGitConnection({ ...draft, provider }, { approvedOrigin, fetcher });
            assertFailure(result, code);
            assertRead(calls, draft.url + suffix + '/user');
        });
    }
});

test('cancels before dispatch or while waiting for the provider', async () => {
    const controller = new AbortController();
    const { calls, fetcher } = fakeFetch(() => new Promise(() => {}));
    const options = { approvedOrigin, fetcher, signal: controller.signal };
    const pending = testGitConnection(draft, options);
    controller.abort(new Error(token));
    assertFailure(await pending, 'cancelled');
    assertFailure(await testGitConnection(draft, options), 'cancelled');
    assertRead(calls, draft.url + '/api/v1/user');
    assert.equal(calls[0].options.signal.aborted, true);
});

test('times out a stalled identity body and signals the transport', async () => {
    let started = false;
    const { calls, fetcher } = fakeFetch(() => ({
        ok: true,
        json() {
            started = true;
            return new Promise(() => {});
        },
    }));
    const result = await testGitConnection(draft, { approvedOrigin, fetcher, timeoutMs: 20 });
    assert.equal(started, true);
    assertFailure(result, 'timeout');
    assertRead(calls, draft.url + '/api/v1/user');
    assert.equal(calls[0].options.signal.aborted, true);
});

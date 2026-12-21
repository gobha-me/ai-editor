import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { localModel, startProvider, syntheticKey } from './fixtures/v4-connections.mjs';

const loadClient = () => import('../v4/connection-client.js');
const messages = [{ role: 'user', content: 'Hello from the fixture' }];

async function collect(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return chunks;
}

function safeError(code) {
    return error => error.code === code &&
        !String(error).includes(syntheticKey) && !JSON.stringify(error).includes(syntheticKey);
}

test('lists models on demand and streams a loopback chat across HTTP writes', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t);
    const connection = createConnection({ baseUrl: provider.base('ok') + '/', apiKey: syntheticKey });
    assert.equal(provider.calls.length, 0, 'Configuration must never start a request');
    const models = await connection.listModels();
    assert.ok(models.every(id => !id.includes(syntheticKey)), 'The listing must omit credential echoes');
    assert.deepEqual(models, [localModel, 'local/model-b']);
    const stream = connection.streamChat({ model: localModel, messages, maxTokens: 19 });
    assert.deepEqual(await stream.next(), { done: false, value: 'Local café' });
    assert.deepEqual(await collect(stream), [' works']);
    const [list, chat] = provider.calls;
    assert.deepEqual([list.method, chat.method, chat.operation], ['GET', 'POST', 'chat']);
    assert.ok(list.authorized && chat.authorized);
    assert.ok(provider.calls.every(call => !call.hasQuery && !call.hasReferrer && !call.hasCookie));
    assert.ok(chat.streaming && chat.firstMessage && !chat.canaryInBody);
    assert.equal(chat.model, 'A');
    assert.equal(chat.maxTokens, 19);
    assert.equal(chat.chunks, 5);
    assert.ok(chat.completed);
});

test('loopback fixture requires the full POST chat completions path', async t => {
    const provider = await startProvider(t);
    for (const [path, status] of [
        ['/chat', 405],
        ['/chat/wrong', 405],
        ['/chat/completions', 200],
    ]) {
        await t.test(path, async () => {
            const response = await fetch(provider.base('ok') + path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: localModel, messages, stream: true }),
                signal: AbortSignal.timeout(3000),
            });
            const body = await response.text();
            assert.equal(response.status, status);
            if (status === 200) assert.match(body, /data: \[DONE\]/);
        });
    }
});

test('accepts a typed model when listing is absent and maps safe HTTP and SSE errors', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t);
    const connection = createConnection({ baseUrl: provider.base('no-list') });
    await assert.rejects(connection.listModels(), safeError('listing-unavailable'));
    assert.deepEqual(await collect(connection.streamChat({ model: 'typed/unknown', messages })),
        ['Local café', ' works']);
    assert.ok(provider.calls.some(call => call.model === 'typed' && !call.hasAuthorization));

    for (const [scenario, code] of [
        ['401', 'auth'], ['403', 'auth'], ['404', 'not-found'], ['stream-error', 'stream'],
        ['malformed', 'stream'], ['truncated', 'stream'],
    ]) {
        const client = createConnection({ baseUrl: provider.base(scenario), apiKey: syntheticKey });
        await assert.rejects(collect(client.streamChat({ model: localModel, messages })), safeError(code));
    }
});

test('rejects malformed choice events and invalid completion reasons', async t => {
    const { createConnection } = await loadClient();
    const priorContent = 'Earlier content';
    const priorDelta = JSON.stringify({ choices: [{ delta: { content: priorContent } }] });
    for (const [name, choices, completion = '[DONE]', holdChatOpen = false] of [
        ['numeric delta before DONE', [{ delta: 42 }]],
        ['array delta before DONE', [{ delta: [] }]],
        ['null delta before DONE', [{ delta: null }]],
        ['invalid content before DONE', [{ delta: { content: 42 } }]],
        ['invalid role before DONE', [{ delta: { role: 42 } }]],
        ['invalid secondary choice before DONE', [{ delta: { role: 'assistant' } }, { delta: 42 }]],
        ['null finish reason without a delta', [{ finish_reason: null }]],
        ['boolean finish reason before EOF', [{ delta: { content: 'partial' }, finish_reason: true }], null],
        ['blank finish reason before EOF', [{ finish_reason: ' ' }], null],
        ['blank finish reason before DONE', [{ delta: {}, finish_reason: ' \t' }]],
        ['error finish reason before DONE', [{ delta: {}, finish_reason: 'error' }]],
        ['padded error finish reason before DONE', [{ delta: {}, finish_reason: 'error ' }]],
        ['held-open blank finish reason without DONE', [{ delta: {}, finish_reason: ' \t' }], null, true],
        ['held-open error finish reason without DONE', [{ delta: {}, finish_reason: 'error' }], null, true],
        ['held-open padded error finish reason without DONE',
            [{ delta: {}, finish_reason: '\t error ' }], null, true],
        ['DONE without any choices', []],
    ]) {
        await t.test(name, async t => {
            const chatEvents = choices.length ? [priorDelta] : [];
            chatEvents.push(JSON.stringify({ choices }));
            if (completion) chatEvents.push(completion);
            const provider = await startProvider(t, { chatEvents, holdChatOpen });
            const client = createConnection({ baseUrl: provider.base('choice-events') });
            const signal = AbortSignal.timeout(3000);
            const stream = client.streamChat({ model: localModel, messages, signal });
            if (choices.length) assert.deepEqual(await stream.next(), { done: false, value: priorContent });
            await assert.rejects(collect(stream), safeError('stream'));
            assert.equal(signal.aborted, false, 'Expected a stream error before the abort deadline');
            if (holdChatOpen) assert.equal(provider.calls[0].completed, false);
        });
    }
});

test('accepts role-only, finish-only, and usage events', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t, { chatEvents: [
        '{"choices":[{"delta":{"role":"assistant","content":null},"finish_reason":null}]}',
        '{"choices":[{"delta":{"content":"Local café"}}]}',
        '{"choices":[{"finish_reason":"stop"}]}',
        '{"choices":[],"usage":{"completion_tokens":2}}',
    ] });
    const client = createConnection({ baseUrl: provider.base('choice-events') });
    assert.deepEqual(await collect(client.streamChat({ model: localModel, messages })), ['Local café']);
});

test('accepts a nonblank custom finish reason at EOF', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t, { chatEvents: [
        '{"choices":[{"delta":{"content":"Local café"},"finish_reason":" custom "}]}',
    ] });
    const client = createConnection({ baseUrl: provider.base('choice-events') });
    assert.deepEqual(await collect(client.streamChat({ model: localModel, messages })), ['Local café']);
});

test('dispatches CR-terminated DONE on a held-open response and preserves split CRLF', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t);
    const client = createConnection({ baseUrl: provider.base('hold-cr-done') });
    const signal = AbortSignal.timeout(3000);
    assert.deepEqual(await collect(client.streamChat({ model: localModel, messages, signal })), ['Local café', ' works']);
    assert.deepEqual(provider.calls.map(call => call.completed), [false]);
});

test('allows incidental endpoint matches for short keys', async t => {
    const { createConnection } = await loadClient();
    const keyBelowThreshold = '0123456789abcde';
    assert.equal(keyBelowThreshold.length, 15);
    for (const [name, baseUrl, apiKey] of [
        ['hostname text', 'http://localhost/v1', 'local'],
        ['literal path text', 'https://endpoint.invalid/local-api/v1', 'local'],
        ['decoded path text', 'https://endpoint.invalid/%6Cocal-api/v1', 'local'],
        ['15-character key spanning path separators', 'https://endpoint.invalid/01234567/abcdef/v1', '01234567/abcdef'],
        ['embedded 15-character key', 'https://endpoint.invalid/prefix-' + keyBelowThreshold, keyBelowThreshold],
    ]) {
        await t.test(name, () => assert.doesNotThrow(() => createConnection({ baseUrl, apiKey })));
    }
});

test('rejects keys pasted into endpoint paths and retains URL restrictions', async t => {
    const { createConnection } = await loadClient();
    const origin = 'https://endpoint.invalid';
    const keyAtThreshold = '0123456789abcdef';
    assert.equal(keyAtThreshold.length, 16);
    for (const [name, baseUrl, apiKey] of [
        ['exact short key segment', origin + '/api/local/v1', 'local'],
        ['exact decoded short key segment', origin + '/api/%6Cocal/v1', 'local'],
        ['embedded 16-character key', origin + '/before-' + keyAtThreshold + '-after/v1', keyAtThreshold],
        ['embedded decoded 16-character key', origin + '/before-%30123456789abcdef-after/v1', keyAtThreshold],
        ['long key with encoded separator', origin + '/before-0123456789%2Fabcdef-after/v1', '0123456789/abcdef'],
        ['long key with literal escape and separator', origin + '/0123456789%2D/abcdef/v1', '0123456789%2D/abcdef'],
        ['long key across literal and encoded separators with malformed escapes',
            origin + '/%ZZ/%FF%30123456789/abc%2Fdef%broken/v1', '0123456789/abc/def'],
        ['long key with a trailing separator', origin + '/0123456789abcde/', '0123456789abcde/'],
        ['long key in authority', 'https://prefix-' + keyAtThreshold + '.invalid/v1', keyAtThreshold],
        ['userinfo', 'https://fixture@endpoint.invalid/v1', 'local'],
        ['query', origin + '/v1?fixture=value', 'local'],
        ['fragment', origin + '/v1#fixture', 'local'],
        ['backslash', origin + '/api\\v1', 'local'],
        ['non-HTTP(S) scheme', 'ftp://endpoint.invalid/v1', 'local'],
    ]) {
        await t.test(name, () => assert.throws(() => createConnection({ baseUrl, apiKey }), { code: 'base-url' }));
    }
});

test('rejects a pasted short literal percent-escaped key', async () => {
    const { createConnection } = await loadClient();
    const apiKey = 'a%2Db';
    const baseUrl = 'https://endpoint.invalid/a%2Db/v1';
    assert.throws(() => createConnection({ baseUrl, apiKey }), {
        code: 'base-url',
        message: 'Enter the API key in its own field and remove it from the base URL.',
    });
});

test('rejects a short literal key segment removed by URL normalization', async () => {
    const { createConnection } = await loadClient();
    const apiKey = 'a%2Db';
    const baseUrl = 'https://endpoint.invalid/a%2Db/../v1';
    assert.throws(() => createConnection({ baseUrl, apiKey }), {
        code: 'base-url',
        message: 'Enter the API key in its own field and remove it from the base URL.',
    });
});

test('allows a short incidental match removed by URL normalization', async () => {
    const { createConnection } = await loadClient();
    const apiKey = 'a%2Db';
    const baseUrl = 'https://endpoint.invalid/prefix-a%2Db/../v1';
    assert.doesNotThrow(() => createConnection({ baseUrl, apiKey }));
});

test('rejects a pasted long literal slash-delimited key', async () => {
    const { createConnection } = await loadClient();
    const apiKey = '0123456789/abcdef';
    const baseUrl = 'https://endpoint.invalid/0123456789/abcdef/v1';
    assert.throws(() => createConnection({ baseUrl, apiKey }), {
        code: 'base-url',
        message: 'Enter the API key in its own field and remove it from the base URL.',
    });
});

test('rejects a pasted long key spanning the hostname and path', async t => {
    const { createConnection } = await loadClient();
    const apiKey = 'point.invalid/v1';
    assert.equal(apiKey.length, 16);
    for (const [name, baseUrl] of [
        ['literal path', 'https://endpoint.invalid/v1'],
        ['percent-encoded path', 'https://endpoint.invalid/%761'],
    ]) {
        await t.test(name, () => assert.throws(() => createConnection({ baseUrl, apiKey }), {
            code: 'base-url',
            message: 'Enter the API key in its own field and remove it from the base URL.',
        }));
    }
});

test('rejects a long literal key containing percent escape text within a path segment', async () => {
    const { createConnection } = await loadClient();
    const apiKey = 'fixture%2Dvalue1';
    assert.equal(apiKey.length, 16);
    const baseUrl = 'https://endpoint.invalid/before-' + apiKey + '-after/v1';
    assert.throws(() => createConnection({ baseUrl, apiKey }), { code: 'base-url' });
});

test('rejects unsafe bases and redirects without forwarding authorization', async t => {
    const { createConnection } = await loadClient();
    const destination = await startProvider(t);
    const source = await startProvider(t, { redirectTarget: destination.base('ok') + '/chat/completions' });
    const client = createConnection({ baseUrl: source.base('redirect'), apiKey: syntheticKey });
    await assert.rejects(collect(client.streamChat({ model: localModel, messages })), safeError('redirect'));
    assert.ok(source.calls[0].authorized);
    assert.equal(destination.calls.length, 0, 'Redirect destination must receive no request');

    for (const baseUrl of [
        'relative/v1', 'ftp://127.0.0.1/v1', source.base('ok') + '?fixture=secret',
        source.base('ok') + '#section', source.base('ok').replace('127.0.0.1', 'user:pass@127.0.0.1'),
        source.base('ok') + '/' + syntheticKey,
    ]) {
        assert.throws(() => createConnection({ baseUrl, apiKey: syntheticKey }), safeError('base-url'));
    }
    assert.throws(() => createConnection({ baseUrl: 'http://192.0.2.7/v1', apiKey: syntheticKey }),
        safeError('insecure-key'));
    assert.equal(source.calls.length, 1, 'Rejected configuration must never make a request');
});

test('aborts a real response after its first delta and releases a stream on early return', async t => {
    const { createConnection } = await loadClient();
    const provider = await startProvider(t);
    const client = createConnection({ baseUrl: provider.base('hold') });
    const controller = new AbortController();
    const stream = client.streamChat({ model: localModel, messages, signal: controller.signal });
    assert.equal((await stream.next()).value, 'Local café');
    const pending = stream.next();
    controller.abort(syntheticKey);
    await assert.rejects(pending, safeError('cancelled'));

    const abandoned = client.streamChat({ model: localModel, messages });
    assert.equal((await abandoned.next()).value, 'Local café');
    await abandoned.return();
    for (let attempt = 0; attempt < 50 && !provider.calls.every(call => call.closed); attempt++) await delay(10);
    assert.equal(provider.calls.length, 2);
    assert.ok(provider.calls.every(call => call.closed && !call.completed), 'SSE sockets must close after cancellation');
});

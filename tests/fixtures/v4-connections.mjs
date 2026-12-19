import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

export const syntheticKey = 'fixture-credential-canary-77';
export const localModel = 'local/model-a';

export async function listenOnLoopback(t, handler) {
    const server = createServer(handler);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    return 'http://127.0.0.1:' + server.address().port;
}

export async function startProvider(t, { appOrigin, redirectTarget, chatEvents, holdChatOpen = false } = {}) {
    const calls = [];
    const origin = await listenOnLoopback(t, async (request, response) => {
        const { pathname, search } = new URL(request.url, 'http://127.0.0.1');
        const [, scenario, version, operation] = pathname.split('/');
        const call = {
            scenario,
            operation,
            method: request.method,
            authorized: request.headers.authorization === 'Bearer ' + syntheticKey,
            hasAuthorization: Boolean(request.headers.authorization),
            hasCookie: Boolean(request.headers.cookie),
            hasReferrer: Boolean(request.headers.referer),
            hasQuery: Boolean(search),
            chunks: 0,
            completed: false,
        };
        calls.push(call);
        if (scenario !== 'no-cors' && appOrigin) {
            response.setHeader('Access-Control-Allow-Origin', appOrigin);
            response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
            response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        }
        if (request.method === 'OPTIONS') return response.writeHead(204).end();
        if (version !== 'v1') return response.writeHead(404).end();
        if (request.method === 'POST' && pathname !== '/' + scenario + '/v1/chat/completions') {
            return response.writeHead(405).end();
        }
        if (scenario === 'redirect') return response.writeHead(307, { Location: redirectTarget }).end();
        if (['401', '403', '404'].includes(scenario)) {
            return response.writeHead(Number(scenario)).end(syntheticKey);
        }
        if (request.method === 'GET' && operation === 'models') {
            if (scenario === 'no-list') return response.writeHead(404).end(syntheticKey);
            response.writeHead(200, { 'Content-Type': 'application/json' });
            return response.end(JSON.stringify({
                data: [{ id: localModel }, { id: 'local/model-b' }, { id: localModel },
                    { id: 'echo-' + syntheticKey }, { id: '' }, { id: 3 }],
            }));
        }
        if (request.method !== 'POST') return response.writeHead(405).end();

        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        call.model = body.model === localModel ? 'A' : body.model === 'typed/unknown' ? 'typed' : 'other';
        call.streaming = body.stream === true;
        call.maxTokens = body.max_tokens;
        call.canaryInBody = raw.includes(syntheticKey);
        call.firstMessage = body.messages[0]?.content === 'Hello from the fixture';
        response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        response.on('close', () => { call.closed = true; });
        const write = text => {
            if (response.destroyed) return;
            call.chunks += 1;
            response.write(text);
        };
        if (chatEvents) {
            for (const event of chatEvents) write('data: ' + event + '\n\n');
            if (!holdChatOpen) {
                call.completed = !response.destroyed;
                response.end();
            }
            return;
        }
        if (scenario === 'hold-cr-done') {
            // The split CRLF joins two data lines in one JSON event.
            write('data: {"choices":\r');
            await delay(20);
            write('\ndata: [{"delta":{"content":"Local café"}}]}\r\n\r\n');
            write('data: {"choices":[{"delta":{"content":" works"}}]}\r\rdata: [DONE]\r\r');
            return;
        }
        if (scenario === 'stream-error') {
            write('data: ' + JSON.stringify({ error: { message: syntheticKey } }) + '\n\n');
            return response.end();
        }
        if (scenario === 'malformed') return response.end('data: {broken}\n\n');

        const first = Buffer.from('data: {"choices":[{"delta":{"content":"Local café"}}]}\r\n\r\n');
        const split = first.indexOf(Buffer.from('é')) + 1;
        write(first.subarray(0, split));
        await delay(20);
        write(first.subarray(split, -3));
        await delay(20);
        write(first.subarray(-3));
        if (scenario === 'hold') return;
        if (scenario === 'truncated') return response.end();
        await delay(20);
        write('data: {"choices":[{"delta":{"content":" works"},"finish_reason":"stop"}]}\n\n');
        await delay(20);
        write('data: [DONE]\n\n');
        call.completed = !response.destroyed;
        response.end();
    });
    return { origin, calls, base: scenario => origin + '/' + scenario + '/v1' };
}

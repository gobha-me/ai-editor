export class ConnectionError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'ConnectionError';
        this.code = code;
    }
}

export function normalizeBaseUrl(value) {
    const input = typeof value === 'string' ? value.trim() : '';
    const authority = /^https?:\/\/([^/\\?#]+)(?:\/|$)/i.exec(input)?.[1];
    const invalid = () => new ConnectionError('base-url',
        'Enter an HTTP or HTTPS base URL without credentials, a query, or a fragment.');
    if (!authority || authority.includes('@') || /[\\?#\s]/.test(input)) throw invalid();

    const url = URL.parse(input);
    if (!url) throw invalid();
    return url.origin + url.pathname.replace(/\/+$/, '');
}

function checkAbort(signal) {
    if (!signal?.aborted) return;
    if (signal.reason?.name === 'TimeoutError') {
        throw new ConnectionError('timeout', 'The request timed out. Check the endpoint and try again.');
    }
    throw new ConnectionError('cancelled', 'Request cancelled.');
}

function httpError(status, listing) {
    if (status === 401 || status === 403) {
        return new ConnectionError('auth', 'HTTP ' + status + '. The API key is missing or rejected. Check the key and its access.');
    }
    if (listing && [404, 405, 501].includes(status)) {
        return new ConnectionError('listing-unavailable', 'Model listing is unavailable (HTTP ' + status +
            '). Check that the base URL includes /v1, or type a model ID.');
    }
    if (status === 404) {
        return new ConnectionError('not-found', 'HTTP 404. Check that the base URL includes /v1 and that the model ID matches.');
    }
    if (status === 429) {
        return new ConnectionError('rate-limit', 'HTTP 429. Check the provider’s rate limits and try again.');
    }
    return new ConnectionError('http', 'The endpoint returned HTTP ' + status + '. Check the provider and try again.');
}

function streamError() {
    return new ConnectionError('stream', 'The endpoint sent an invalid or incomplete chat stream. Check that it supports streaming chat completions.');
}

function isChatChoice(choice) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return false;
    const { delta, finish_reason: finishReason } = choice;
    if (finishReason != null) {
        if (typeof finishReason !== 'string') return false;
        const reason = finishReason.trim();
        if (!reason || reason === 'error') return false;
    }
    if (delta === undefined) return finishReason != null;
    if (!delta || typeof delta !== 'object' || Array.isArray(delta)) return false;
    return (delta.content == null || typeof delta.content === 'string') &&
        (delta.role == null || typeof delta.role === 'string');
}

async function* serverEvents(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const maxEventLength = 1024 * 1024;
    let buffer = '';
    let data = [];
    let dataLength = 0;
    let skipLineFeed = false;

    try {
        for (;;) {
            const { value, done } = await reader.read();
            const text = decoder.decode(value, { stream: !done });
            if (text) {
                // A trailing CR already ended the line. Consume the LF if it arrives later.
                buffer += skipLineFeed && text.startsWith('\n') ? text.slice(1) : text;
                skipLineFeed = text.endsWith('\r');
            }
            let start = 0;
            const lineEnd = /\r\n|[\r\n]/g;
            for (const match of buffer.matchAll(lineEnd)) {
                const line = buffer.slice(start, match.index);
                start = match.index + match[0].length;
                if (!line) {
                    if (data.length) yield data.join('\n');
                    data = [];
                    dataLength = 0;
                } else if (line === 'data' || line.startsWith('data:')) {
                    const part = line.slice(5).replace(/^ /, '');
                    dataLength += part.length + 1;
                    if (dataLength > maxEventLength) throw streamError();
                    data.push(part);
                }
            }
            buffer = buffer.slice(start);
            if (buffer.length + dataLength > maxEventLength) throw streamError();
            if (done) return;
        }
    } finally {
        // Release the response even when a consumer leaves the iterator early.
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

function decodePathname(pathname) {
    // Decode percent-encoded byte runs independently so malformed escapes cannot hide a key elsewhere.
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    return pathname.replace(/(?:%[0-9a-f]{2})+/gi, run => {
        const bytes = Uint8Array.from(run.matchAll(/%([0-9a-f]{2})/gi),
            ([, hex]) => Number.parseInt(hex, 16));
        return decoder.decode(bytes);
    });
}

export function createConnection({ baseUrl, apiKey = '', preset }) {
    const base = normalizeBaseUrl(baseUrl);
    const key = apiKey.trim();
    const input = baseUrl.trim();
    const url = URL.parse(input);
    if (key) {
        const { href, origin, pathname } = url;
        // The original path can contain exact segments removed by URL normalization.
        const keyInBase = key.length >= 16
            ? baseUrl.includes(key) || href.includes(key) || (origin + decodePathname(pathname)).includes(key)
            : input.split('/').slice(3).includes(key) || pathname.split('/').some(segment => {
                if (segment === key) return true;
                try {
                    return decodeURIComponent(segment) === key;
                } catch {
                    return false;
                }
            });
        if (keyInBase) {
            throw new ConnectionError('base-url', 'Enter the API key in its own field and remove it from the base URL.');
        }
        if (!/^[!-~]+$/.test(key)) {
            throw new ConnectionError('key-format', 'Enter the API key without spaces or line breaks.');
        }
        if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
            throw new ConnectionError('insecure-key', 'Use HTTPS to send an API key, or use an HTTP endpoint on this device.');
        }
    }

    // Both operations close over this endpoint and key. Callers cannot supply a different destination.
    async function request(path, { signal, body } = {}) {
        checkAbort(signal);
        const headers = { Accept: body ? 'text/event-stream' : 'application/json' };
        if (body) headers['Content-Type'] = 'application/json';
        if (key) headers.Authorization = 'Bearer ' + key;

        let response;
        try {
            response = await fetch(base + path, {
                method: body ? 'POST' : 'GET',
                headers,
                body,
                signal,
                mode: 'cors',
                credentials: 'omit',
                redirect: 'manual',
                cache: 'no-store',
                referrerPolicy: 'no-referrer',
            });
        } catch {
            checkAbort(signal);
            const corsHelp = preset === 'ollama'
                ? ' For Ollama, allow this app’s origin in OLLAMA_ORIGINS.'
                : ' Allow this app’s origin in the endpoint’s CORS settings if you manage it.';
            throw new ConnectionError('network',
                'The browser could not reach the endpoint. Check the base URL, network and HTTPS. ' +
                'The endpoint’s CORS policy may also block cross-origin requests.' + corsHelp);
        }

        const redirected = response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
        if (!response.ok || redirected) {
            await response.body?.cancel().catch(() => {});
            checkAbort(signal);
            if (redirected) {
                throw new ConnectionError('redirect', 'The endpoint returned a redirect. Enter the direct base URL and try again.');
            }
            throw httpError(response.status, path === '/models');
        }
        return response;
    }

    async function listModels({ signal } = {}) {
        const response = await request('/models', { signal });
        let payload;
        try {
            payload = await response.json();
        } catch {
            checkAbort(signal);
        }
        checkAbort(signal);
        if (!Array.isArray(payload?.data)) {
            throw new ConnectionError('listing-invalid', 'The endpoint returned an invalid model list. Type a model ID.');
        }
        const ids = payload.data.map(model => typeof model?.id === 'string' ? model.id.trim() : '');
        return [...new Set(ids.filter(id => id && (!key || !id.includes(key))))];
    }

    async function* streamChat({ model, messages, maxTokens, signal }) {
        const id = model.trim();
        if (!id || (key && id.includes(key))) {
            throw new ConnectionError('model', 'Enter a model ID in the Model ID field.');
        }
        const body = JSON.stringify({ model: id, messages, stream: true, max_tokens: maxTokens });
        const response = await request('/chat/completions', { body, signal });
        const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
        if (!response.body || type !== 'text/event-stream') {
            await response.body?.cancel().catch(() => {});
            checkAbort(signal);
            throw streamError();
        }

        let sawChoice = false;
        let finished = false;
        try {
            for await (const data of serverEvents(response.body)) {
                checkAbort(signal);
                if (data.trim() === '[DONE]') {
                    if (!sawChoice) throw streamError();
                    return;
                }
                const chunk = JSON.parse(data);
                if (chunk?.error || !Array.isArray(chunk?.choices)) throw streamError();
                // Some endpoints include a final usage-only event.
                if (!chunk.choices.length) continue;
                if (!chunk.choices.every(isChatChoice)) throw streamError();
                const choice = chunk.choices[0];
                sawChoice = true;
                if (typeof choice.finish_reason === 'string') finished = true;
                const content = choice.delta?.content;
                if (typeof content === 'string' && content !== '') yield content;
            }
            checkAbort(signal);
            if (!finished) throw streamError();
        } catch {
            checkAbort(signal);
            throw streamError();
        }
    }

    return { listModels, streamChat };
}

// Accept immediate completion on the terminal event, with optional reader
// cancellation or cleanup. The peer never needs to close the response body.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { State } from '../js/core.js';
import { LLM } from '../js/llm/api.js';

test('Classic returns the completed answer when the body stays open after DONE', async () => {
    State.settings.llmIdleTimeout = 10;
    const controller = new AbortController();
    LLM.abortController = controller;
    let body;
    const response = new Response(new ReadableStream({
        start(stream) {
            body = stream;
            const wire = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
            stream.enqueue(new TextEncoder().encode(wire));
            controller.signal.addEventListener('abort', () => stream.error(controller.signal.reason), { once: true });
        },
    }));

    const watchdog = setTimeout(() => body.error(new Error('Still waiting for EOF after [DONE]')), 150);
    try {
        const reply = await LLM._handleStream(response, null);
        assert.equal(reply.content, 'ok');
    } finally {
        clearTimeout(watchdog);
        LLM.abortController = null;
    }
});

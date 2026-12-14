// Accept a header timeout implemented with an abort signal or another deadline,
// as long as chat reports the timeout and leaves the generating state.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { State } from '../js/core.js';
import { LLM } from '../js/llm/api.js';

test('the initial streaming timeout includes the wait for response headers', async (t) => {
    State.settings.llmEndpoint = 'https://llm.example/v1';
    State.settings.llmIdleTimeout = 10;
    let requested = false;
    let release;
    t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
        requested = true;
        return new Promise((resolve, reject) => {
            release = () => resolve(new Response(null, { status: 503 }));
            if (signal?.aborted) reject(signal.reason);
            else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    });
    let outcome;
    const chat = LLM.chat([{ role: 'user', content: 'hi' }], { model: 'fixture' }).then(
        () => { outcome = { resolved: true }; },
        (error) => { outcome = { error }; },
    );

    try {
        // Allow the current three-times-idle first-token window and scheduling slack.
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.ok(requested, 'The chat must reach the fixture waiting for headers');
        assert.ok(outcome, 'Chat is still pending beyond its initial timeout window');
        assert.match(outcome.error?.message ?? '', /tim(?:e|ed)\s*out|deadline/i);
        assert.equal(State.isGenerating, false);
    } finally {
        release?.();
        await chat;
    }
});

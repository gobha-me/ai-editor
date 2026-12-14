// Accept any SSE parser that delivers the payload of a space-free data field.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LLM } from '../js/llm/api.js';

test('Classic parses SSE data fields without a space after the colon', async () => {
    const choice = JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] });
    const reply = await LLM._handleStream(new Response(`data:${choice}\n\ndata:[DONE]\n\n`), null);
    assert.equal(reply.content, 'hi');
});

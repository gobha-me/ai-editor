// Accept an explicit premature-end error, an incomplete result flag, or a
// finish status that identifies the partial answer as prematurely ended.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LLM } from '../js/llm/api.js';

test('EOF without a completion marker identifies the answer as partial', async () => {
    const wire = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
    const outcome = await LLM._handleStream(new Response(wire), null).then(
        (reply) => ({ reply }),
        (error) => ({ error }),
    );
    const incomplete = /prematur|incomplete|unexpected.*(?:end|clos|eof)|truncat|interrupt|partial|^eof$/i;
    if (outcome.error) {
        assert.match(outcome.error.message, incomplete);
    } else {
        const reply = outcome.reply;
        assert.equal(reply.content, 'partial');
        assert.ok(
            reply.incomplete === true || reply.truncated === true || incomplete.test(reply.finishReason),
            `Premature EOF was reported with finishReason=${reply.finishReason}`,
        );
    }
});

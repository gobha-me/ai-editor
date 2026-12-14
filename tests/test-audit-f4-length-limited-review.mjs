// Accept rejection or a result that carries a visible truncation notice or an
// explicit incomplete status with the partial reply.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectSampleModel } from '../js/workbench-services.js';

test('a token-limited review is identifiable as incomplete', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        choices: [{ finish_reason: 'length', message: { content: 'The first risk is' } }],
    }));
    const model = connectSampleModel({ llm: 'https://llm.example/v1', model: 'fixture' });
    const result = await model.ask('review', 'What are the risks?', []).then(
        (reply) => ({ reply }),
        () => ({ rejected: true }),
    );
    assert.ok(
        result.rejected ||
        /truncat|incomplete|token limit|length limit/i.test(String(result.reply)) ||
        result.reply?.incomplete === true || result.reply?.truncated === true ||
        result.reply?.finishReason === 'length' || result.reply?.finish_reason === 'length',
        'The length-limited reply was returned without an incomplete status',
    );
});

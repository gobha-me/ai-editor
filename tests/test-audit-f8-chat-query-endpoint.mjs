// Accept settings rejecting a query-bearing endpoint, or chat preserving its
// query parameters while appending the completion route to the pathname.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { State } from '../js/core.js';
import { LLM } from '../js/llm/api.js';
import { collectAndSave } from '../js/settings/persistence.js';

test('a saved endpoint query never absorbs the chat completion route', async (t) => {
    const endpoint = 'https://llm.example/v1?api-version=1';
    const fields = {
        settingLlmEndpoint: endpoint,
        settingLlmApiKey: '',
        settingLlmModel: 'fixture',
        settingCommitModel: '',
        settingApiProvider: 'openai',
        settingLlmIdleTimeout: '1',
        settingToolTimeout: '',
        settingLongRunningToolTimeout: '',
        settingSummaryTimeout: '',
        settingUiScale: '',
        settingEditorFontSize: '',
    };
    t.mock.method(document, 'getElementById', (id) => id in fields ? { value: fields[id] } : null);

    // Verify the settings fixture can save a normal endpoint first.
    fields.settingLlmEndpoint = 'https://llm.example/v1';
    collectAndSave();
    assert.equal(State.settings.llmEndpoint, fields.settingLlmEndpoint);
    fields.settingLlmEndpoint = endpoint;
    let saved;
    try {
        saved = collectAndSave();
    } catch (error) {
        assert.match(error.message, /query|search param|endpoint|URL/i);
        return;
    }
    if (saved === false || State.settings.llmEndpoint === 'https://llm.example/v1') return;

    let sent;
    t.mock.method(globalThis, 'fetch', async (input) => {
        sent = new URL(input.url ?? input);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'hi' } }] });
    });
    await LLM.chat([{ role: 'user', content: 'hi' }], { model: 'fixture', stream: false });
    assert.deepEqual(
        { path: sent?.pathname, version: sent?.searchParams.get('api-version') },
        { path: '/v1/chat/completions', version: '1' },
    );
});

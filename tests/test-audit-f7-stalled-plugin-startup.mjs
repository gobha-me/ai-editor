// Accept a bounded plugin load (with or without fetch cancellation) or
// independent loading that lets the awaited startup step finish.
import './_node-shim.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Storage } from '../js/core.js';
import { loadInstalledPlugins } from '../js/plugin-loader.js';

test('an installed plugin that never sends headers does not block startup', async (t) => {
    const url = 'https://plugins.example/test.js';
    Storage.set('installedPlugins', [{ url }]);
    t.after(() => Storage.remove('installedPlugins'));
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const timeout = (ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
        return controller.signal;
    };
    t.mock.method(AbortSignal, 'timeout', timeout);

    let requested = false;
    let release;
    t.mock.method(globalThis, 'fetch', (input, options) => {
        requested = String(input.url ?? input) === url;
        const signal = options?.signal ?? input.signal;
        return new Promise((resolve, reject) => {
            release = () => resolve(new Response(null, { status: 503 }));
            if (signal?.aborted) reject(signal.reason);
            else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    });

    let finished = false;
    const startup = loadInstalledPlugins().then(() => { finished = true; });
    try {
        await new Promise(setImmediate);
        t.mock.timers.tick(120_000);
        await new Promise(setImmediate);
        assert.ok(requested || finished, 'The fixture must reach startup or the plugin request');
        assert.equal(finished, true, 'The optional plugin fetch still blocks startup after two simulated minutes');
    } finally {
        release?.();
        await startup;
    }
});

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const shell = new URL('v4/', root);
const runtimeExtensions = new Set(['.html', '.css', '.js', '.mjs', '.svg']);
const remoteUrl = /(?:https?|wss?|ftp):\/\/[^\s"'`<>)]+|(?<=[\s="'`(,])\/\/[\w.-]+\.[a-z]{2,}[^\s"'`<>)]*/gi;

test('the root entry point contains no remote fallback URLs', () => {
    const html = readFileSync(new URL('index.html', root), 'utf8');
    assert.deepEqual(html.match(remoteUrl) ?? [], []);
});

test('the standalone v4 shell ships its runtime assets at relative paths', () => {
    const entry = new URL('index.html', shell);
    assert.ok(statSync(entry, { throwIfNoEntry: false })?.isFile(), 'Missing v4/index.html');

    for (const name of readdirSync(shell, { recursive: true })) {
        if (!runtimeExtensions.has(extname(name))) continue;
        const file = new URL(name, shell);
        const source = readFileSync(file, 'utf8');
        // SVG namespaces are identifiers and do not trigger requests.
        const runtime = source.replace(/\bxmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
        assert.deepEqual(runtime.match(remoteUrl) ?? [], [], `Remote URL in v4/${name}`);

        const references = [
            ...runtime.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi),
            ...runtime.matchAll(/\burl\(\s*["']?([^\s"')]+)["']?\s*\)/gi),
            ...runtime.matchAll(/\b(?:import|from)\s+["']([^"']+)["']/g),
        ];
        for (const [, reference] of references) {
            if (reference.startsWith('#')) continue;
            const asset = new URL(reference, file);
            assert.ok(!reference.startsWith('/') && asset.href.startsWith(shell.href),
                `Non-relative or out-of-bundle asset in v4/${name}: ${reference}`);
            assert.ok(statSync(asset, { throwIfNoEntry: false })?.isFile(),
                `Missing asset in v4/${name}: ${reference}`);
        }
    }
});

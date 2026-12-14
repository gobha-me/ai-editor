// Accept a Classic editor link to index.html or another file in the repo root.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

test('the Workbench Classic editor link works in a static checkout', () => {
    const root = new URL('../', import.meta.url);
    const html = readFileSync(new URL('workbench.html', root), 'utf8');
    const link = html.match(/<a\b([^>]*)>\s*Classic editor\s*<\/a>/i);
    const href = link?.[1].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    assert.ok(href, 'Classic editor link must have a target');
    const target = new URL(href, 'https://checkout.example/workbench.html');
    assert.equal(target.origin, 'https://checkout.example');
    const path = decodeURIComponent(target.pathname.slice(1));
    assert.ok(
        path === 'index.html' ||
        (path && !path.includes('/') && !path.includes('\\') &&
            statSync(new URL(target.pathname.slice(1), root), { throwIfNoEntry: false })?.isFile()),
        `Classic editor link target ${href} has no file in the checkout root`,
    );
});

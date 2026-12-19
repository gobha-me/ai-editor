import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../vendor/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const shell = process.env.V4_SHELL_ROOT ?? fileURLToPath(new URL('../v4/', import.meta.url));
const mount = '/intranet/tools/editor/';
const types = new Map([
    ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
    ['.svg', 'image/svg+xml'], ['.woff2', 'font/woff2'],
]);

async function startServer() {
    const server = createServer(async (request, response) => {
        const { pathname } = new URL(request.url, 'http://127.0.0.1');
        if (!pathname.startsWith(mount)) return response.writeHead(404).end();
        const name = pathname.slice(mount.length) || 'index.html';
        try {
            const data = await readFile(join(shell, name));
            response.writeHead(200, {
                'Content-Type': types.get(extname(name)) ?? 'application/octet-stream',
                'Cache-Control': 'no-store',
            });
            response.end(data);
        } catch (error) {
            response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
        }
    });
    await new Promise((ready, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', ready);
    });
    return server;
}

async function openShell(browser, url, viewport, offline, t) {
    const context = await browser.newContext({ viewport, offline, serviceWorkers: 'block' });
    t.after(() => context.close());
    const attempted = [];
    const errors = [];
    const localAssets = new Set();
    await context.route('**/*', async route => {
        const requestUrl = route.request().url();
        if (!requestUrl.startsWith(url)) {
            attempted.push(requestUrl);
            await route.abort('blockedbyclient');
            return;
        }
        if (offline) {
            // Offline emulation blocks loopback too. Supply only bytes fetched
            // from our local static server, with a cold browser cache.
            await route.fulfill({ response: await context.request.get(requestUrl) });
            return;
        }
        await route.continue();
    });
    await context.routeWebSocket(/.*/, async route => {
        attempted.push(route.url());
        await route.close();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(4_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure().errorText}`));
    page.on('response', response => {
        if (!response.ok()) errors.push(`${response.status()} ${response.url()}`);
        else localAssets.add(response.url().slice(url.length) || 'index.html');
    });
    assert.equal((await page.goto(url)).status(), 200, 'The v4 shell must load under the nested mount');
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual(attempted, [], 'Requests outside the local shell');
    assert.equal(await page.evaluate(() => navigator.onLine), !offline);
    assert.equal(await page.getByText('Edit', { exact: true }).isVisible(), true);
    assert.equal(await page.title(), 'AI Editor Workbench');
    t.after(() => {
        assert.deepEqual(attempted, [], 'Requests outside the local shell');
        assert.deepEqual(errors, [], 'Failed resources or script errors');
        for (const name of ['index.html', 'shell.css', 'shell.js', 'assets/mark.svg',
            'assets/inter-latin-400-normal.woff2', 'assets/inter-latin-600-normal.woff2']) {
            assert.ok(localAssets.has(name), `Expected a successful local request for ${name}`);
        }
        t.diagnostic(`Successful local requests: ${[...localAssets].sort().join(', ')}. Outside mount: 0. Failures: 0.`);
    });
    return page;
}

async function expectFocus(locator) {
    assert.equal(await locator.evaluate(element => element === document.activeElement), true);
    assert.ok(await locator.evaluate(element => {
        const { outlineWidth, outlineStyle } = getComputedStyle(element);
        return element.matches(':focus-visible') && parseFloat(outlineWidth) >= 2 && outlineStyle !== 'none';
    }), 'Keyboard focus must have a visible outline');
}

async function capture(page, name) {
    if (process.env.V4_CAPTURE_DIR) {
        await page.screenshot({ path: resolve(process.env.V4_CAPTURE_DIR, `${name}.png`) });
    }
}

async function expectNoHorizontalClip(page) {
    assert.deepEqual(await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        return [document.documentElement, ...document.querySelectorAll('header, main, nav, .pane')]
            .filter(element => element.getClientRects().length && (
                element.getBoundingClientRect().right > width || element.scrollWidth > element.clientWidth + 1
            )).map(element => element.id || element.tagName);
    }), []);
}

test('v4 workbench under a nested mount', async t => {
    const server = await startServer();
    t.after(() => new Promise(done => server.close(done)));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const url = `http://127.0.0.1:${server.address().port}${mount}`;

    await t.test('1280px shows three panels with keyboard and pointer resizing', async t => {
        const page = await openShell(browser, url, { width: 1280, height: 800 }, false, t);
        const files = page.locator('#files-pane');
        const editor = page.locator('#editor-pane');
        const chat = page.locator('#chat-pane');
        const left = page.getByRole('separator', { name: 'Resize Files panel' });
        const right = page.getByRole('separator', { name: 'Resize Chat panel' });
        const width = async locator => (await locator.boundingBox()).width;
        const defaults = await Promise.all([width(files), width(editor), width(chat)]);
        const total = defaults.reduce((sum, value) => sum + value, 0);
        assert.deepEqual(defaults.map(value => Math.round(value / total * 100)), [20, 45, 35]);
        assert.equal(await page.getByRole('tablist').isVisible(), false);
        await expectNoHorizontalClip(page);
        await capture(page, 'desktop-1280');

        await page.keyboard.press('Tab');
        await expectFocus(page.getByRole('link', { name: 'Skip to editor' }));
        await page.keyboard.press('Tab');
        await expectFocus(page.getByRole('button', { name: 'Files panel' }));
        await page.keyboard.press('Tab');
        await expectFocus(page.getByRole('button', { name: 'Chat panel' }));
        await page.keyboard.press('Tab');
        await expectFocus(left);
        const previousValue = Number(await left.getAttribute('aria-valuenow'));
        await page.keyboard.press('ArrowRight');
        assert.ok(await width(files) > defaults[0]);
        assert.ok(await width(editor) < defaults[1]);
        assert.ok(Number(await left.getAttribute('aria-valuenow')) > previousValue);
        await page.keyboard.press('Home');
        assert.equal(await left.getAttribute('aria-valuenow'), await left.getAttribute('aria-valuemin'));
        await page.keyboard.press('End');
        assert.equal(await left.getAttribute('aria-valuenow'), await left.getAttribute('aria-valuemax'));
        await page.keyboard.press('Tab');
        await expectFocus(right);
        await page.keyboard.press('ArrowRight');
        assert.ok(await width(chat) < defaults[2]);

        await page.keyboard.press('Enter');
        assert.deepEqual(await Promise.all([width(files), width(editor), width(chat)]), defaults);
        await page.keyboard.press('ArrowLeft');
        await left.dblclick();
        assert.deepEqual(await Promise.all([width(files), width(editor), width(chat)]), defaults);
        const box = await right.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + 80);
        await page.mouse.down();
        await page.mouse.move(box.x - 55, box.y + 80, { steps: 4 });
        await page.mouse.up();
        assert.ok(await width(chat) > defaults[2]);
        await expectNoHorizontalClip(page);
        await capture(page, 'desktop-resized');

        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        const chatToggle = page.getByRole('button', { name: 'Chat panel' });
        await expectFocus(chatToggle);
        await page.keyboard.press('Space');
        assert.equal(await chat.isVisible(), false);
        assert.equal(await chatToggle.getAttribute('aria-expanded'), 'false');
        await page.keyboard.press('Space');
        assert.equal(await chatToggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await chat.isVisible(), true);

        await page.setViewportSize({ width: 899, height: 800 });
        await expectFocus(page.getByRole('tab', { name: 'Editor' }));
        assert.equal(await page.getByRole('tabpanel').count(), 1);
        await page.setViewportSize({ width: 900, height: 800 });
        await left.waitFor();
        assert.equal(await page.getByRole('separator').count(), 2);
        assert.equal(await editor.evaluate(element => element === document.activeElement), true);
        await expectNoHorizontalClip(page);
    });

    await t.test('320px opens Editor with offline keyboard tabs and no horizontal clipping', async t => {
        const page = await openShell(browser, url, { width: 320, height: 720 }, true, t);
        const tabs = page.getByRole('tablist', { name: 'Workspace panels' });
        const editor = tabs.getByRole('tab', { name: 'Editor' });
        const chat = tabs.getByRole('tab', { name: 'Chat' });
        const files = tabs.getByRole('tab', { name: 'Files' });
        assert.equal(await editor.getAttribute('aria-selected'), 'true');
        assert.equal(await page.getByRole('tabpanel').count(), 1);
        assert.equal(await page.getByRole('separator').count(), 0);
        for (const tab of [editor, chat, files]) {
            const { width, height } = await tab.boundingBox();
            assert.ok(width >= 44 && height >= 44);
        }
        await expectNoHorizontalClip(page);
        await capture(page, 'mobile-320-editor');

        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expectFocus(editor);
        await page.keyboard.press('ArrowRight');
        await expectFocus(chat);
        assert.equal(await chat.getAttribute('aria-selected'), 'true');
        assert.equal(await page.getByRole('tabpanel', { name: 'Chat' }).isVisible(), true);
        await expectNoHorizontalClip(page);
        await capture(page, 'mobile-320-chat');
        await page.keyboard.press('ArrowRight');
        await expectFocus(files);
        await expectNoHorizontalClip(page);
        await capture(page, 'mobile-320-files');
        await page.keyboard.press('End');
        await expectFocus(chat);
        await page.keyboard.press('Home');
        await expectFocus(files);
        await page.keyboard.press('Tab');
        await expectFocus(page.getByRole('tabpanel', { name: 'Files' }));

        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        for (const tab of [files, editor, chat]) {
            await tab.click();
            await expectNoHorizontalClip(page);
        }
    });
});

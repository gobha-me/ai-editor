import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { listenOnLoopback, localModel, startProvider, syntheticKey } from './fixtures/v4-connections.mjs';

const { chromium } = createRequire(new URL('../vendor/package.json', import.meta.url))('playwright');
const mount = '/intranet/tools/editor/';
const assets = new Map([
    ['', ['index.html', 'text/html']],
    ['shell.js', ['shell.js', 'text/javascript']],
    ['workspace-ui.mjs', ['workspace-ui.mjs', 'text/javascript']],
    ['workspace-zip.mjs', ['workspace-zip.mjs', 'text/javascript']],
    ['workspace.mjs', ['workspace.mjs', 'text/javascript']],
    ['workspace-git-ui.mjs', ['workspace-git-ui.mjs', 'text/javascript']],
    ['workspace-git.mjs', ['workspace-git.mjs', 'text/javascript']],
    ['git-github.mjs', ['git-github.mjs', 'text/javascript']],
    ['git-gitlab.mjs', ['git-gitlab.mjs', 'text/javascript']],
    ['git-gitea.mjs', ['git-gitea.mjs', 'text/javascript']],
    ['git-workspace-data.mjs', ['git-workspace-data.mjs', 'text/javascript']],
    ['shell.css', ['shell.css', 'text/css']],
    ['connections.js', ['connections.js', 'text/javascript']],
    ['connection-client.js', ['connection-client.js', 'text/javascript']],
    ['git-connection-ui.mjs', ['git-connection-ui.mjs', 'text/javascript']],
    ['git-connection.mjs', ['git-connection.mjs', 'text/javascript']],
    ['assets/mark.svg', ['assets/mark.svg', 'image/svg+xml']],
    ['assets/inter-latin-400-normal.woff2', ['assets/inter-latin-400-normal.woff2', 'font/woff2']],
    ['assets/inter-latin-600-normal.woff2', ['assets/inter-latin-600-normal.woff2', 'font/woff2']],
]);

async function startShell(t) {
    return listenOnLoopback(t, async (request, response) => {
        const asset = request.url.startsWith(mount) && assets.get(request.url.slice(mount.length));
        if (!asset) return response.writeHead(404).end();
        const [filename, type] = asset;
        const bytes = await readFile(new URL('../v4/' + filename, import.meta.url));
        response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(bytes);
    });
}

async function expectKeyboardFocus(locator) {
    assert.ok(await locator.evaluate(element => {
        const style = getComputedStyle(element);
        return document.activeElement === element && element.matches(':focus-visible') &&
            style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
    }), 'Expected visible keyboard focus');
}

async function expectText(locator, expression) {
    await locator.filter({ hasText: expression }).waitFor();
}

async function expectVisibleStatus(locator) {
    assert.ok(await locator.evaluate(element => {
        const status = element.getBoundingClientRect();
        const dialog = element.closest('dialog').getBoundingClientRect();
        return status.top >= dialog.top && status.bottom <= dialog.bottom;
    }), 'The connection result must be visibly inside the Settings dialog');
}

async function waitForFixture(predicate, description) {
    for (let attempt = 0; attempt < 200; attempt++) {
        const result = predicate();
        if (result) return result;
        await delay(10);
    }
    assert.fail(description);
}

async function openSettings(page, width) {
    await page.keyboard.press('Tab'); // Skip to editor.
    if (width >= 900) {
        await page.keyboard.press('Tab'); // Files panel.
        await page.keyboard.press('Tab'); // Chat panel.
    }
    await page.keyboard.press('Tab');
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    assert.equal(await settings.isVisible(), true, 'The shell must expose Settings from the keyboard');
    await expectKeyboardFocus(settings);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    const connections = dialog.getByRole('tab', { name: 'Connections' });
    assert.equal(await connections.getAttribute('aria-selected'), 'true');
    await expectKeyboardFocus(connections);
    return { settings, dialog, panel: dialog.getByRole('tabpanel', { name: 'Connections' }) };
}

test('v4 Settings Connections uses only loopback with a nested shell mount', async t => {
    const appOrigin = await startShell(t);
    const redirectDestination = await startProvider(t, { appOrigin });
    const provider = await startProvider(t, {
        appOrigin, redirectTarget: redirectDestination.base('ok') + '/chat/completions',
    });
    const browser = await chromium.launch({
        headless: true,
        args: [
            '--disable-background-networking',
            '--proxy-server=http://127.0.0.1:1',
            '--proxy-bypass-list=<-loopback>;127.0.0.1',
        ],
    });
    t.after(() => browser.close());

    async function openPage(t, width, offline = false, height = 720) {
        const context = await browser.newContext({
            viewport: { width, height }, offline, serviceWorkers: 'block',
        });
        t.after(() => context.close());
        const attempts = [];
        const errors = [];
        const originAllowlist = new Set([appOrigin, provider.origin, redirectDestination.origin]);
        // Leave the allowed API requests uninstrumented so Chromium performs a real CORS preflight.
        await context.route(url => !originAllowlist.has(url.origin) || (offline && url.origin === appOrigin),
            async route => {
                if (new URL(route.request().url()).origin === appOrigin) {
                    return route.fulfill({ response: await context.request.get(route.request().url()) });
                }
                attempts.push(true);
                return route.abort('blockedbyclient');
            });
        await context.routeWebSocket(/.*/, async socket => {
            attempts.push(true);
            await socket.close();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(2500);
        page.on('pageerror', () => errors.push(true));
        page.on('response', response => {
            if (response.url().startsWith(appOrigin + mount) && !response.ok()) errors.push(true);
        });
        page.on('console', message => {
            if (message.text().includes(syntheticKey)) errors.push(true);
        });
        page.on('request', request => {
            if (request.url().includes(syntheticKey) || request.postData()?.includes(syntheticKey)) errors.push(true);
        });
        assert.equal((await page.goto(appOrigin + mount)).status(), 200);
        t.after(() => {
            assert.equal(attempts.length, 0, 'Unexpected external request');
            assert.equal(errors.length, 0, 'Page error or credential in a URL, request body or log');
        });
        return page;
    }

    await t.test('320px offline and 1280px Settings work entirely from keyboard', async t => {
        for (const width of [320, 1280]) {
            const page = await openPage(t, width, width === 320);
            assert.equal(await page.evaluate(() => navigator.onLine), width !== 320);
            const { settings, dialog, panel } = await openSettings(page, width);
            const preset = panel.getByLabel('Provider preset');
            const base = panel.getByLabel('Base URL');
            const key = panel.getByLabel('API key');
            const model = panel.getByLabel('Model ID');
            const limit = panel.getByLabel('Context limit');
            const reserve = panel.getByLabel('Reserved reply room');
            const save = panel.getByRole('button', { name: 'Save model limits' });
            const fetchModels = panel.getByRole('button', { name: 'Fetch Models' });
            const testConnection = panel.getByRole('button', { name: 'Test Connection' });

            assert.equal(await key.getAttribute('type'), 'password');
            assert.deepEqual(await preset.locator('option').allTextContents(), [
                'Ollama / Local LAN', 'OpenRouter', 'Venice', 'Custom OpenAI-Compatible',
            ]);
            assert.equal(await base.inputValue(), 'http://localhost:11434/v1');
            for (const [control, keyboardInput] of [
                [preset, () => page.keyboard.press('End')],
                [base, () => page.keyboard.type(provider.base('ok'))],
                [key, () => page.keyboard.type(syntheticKey)],
                [model, () => page.keyboard.type('typed/unknown')],
                [fetchModels],
                [testConnection],
                [limit, () => page.keyboard.press('ArrowUp')],
                [reserve, () => page.keyboard.press('ArrowDown')],
                [save, () => page.keyboard.press('Space')],
            ]) {
                await page.keyboard.press('Tab');
                await expectKeyboardFocus(control);
                if (width === 320) {
                    const { height, width: controlWidth } = await control.boundingBox();
                    assert.ok(height >= 44 && controlWidth >= 44);
                }
                await keyboardInput?.();
            }
            await expectText(panel.getByRole('status'), /Model limits saved/);
            assert.equal(await limit.inputValue(), '8193');
            assert.equal(await reserve.inputValue(), '2047');
            assert.ok(await dialog.evaluate(element =>
                element.getBoundingClientRect().right <= document.documentElement.clientWidth &&
                element.scrollWidth <= element.clientWidth + 1));
            await page.keyboard.press('Escape');
            assert.equal(await dialog.isVisible(), false);
            await expectKeyboardFocus(settings);
            await page.close();
        }
        assert.equal(provider.calls.length, 0, 'Opening Settings and navigating must never contact a provider');
    });

    await t.test('listing, typed IDs, per-model limits and successful streamed test', async t => {
        const page = await openPage(t, 320);
        const { panel } = await openSettings(page, 320);
        await page.context().addCookies([{ name: 'fixture-session', value: 'synthetic', url: provider.origin }]);
        const preset = panel.getByLabel('Provider preset');
        const base = panel.getByLabel('Base URL');
        const key = panel.getByLabel('API key');
        const model = panel.getByLabel('Model ID');
        const status = panel.getByRole('status');
        const fetchModels = panel.getByRole('button', { name: 'Fetch Models' });
        const testConnection = panel.getByRole('button', { name: 'Test Connection' });
        const save = panel.getByRole('button', { name: 'Save model limits' });
        const limit = panel.getByLabel('Context limit');
        const reserve = panel.getByLabel('Reserved reply room');

        for (const [name, expected] of [
            ['OpenRouter', 'https://openrouter.ai/api/v1'], ['Venice', 'https://api.venice.ai/api/v1'],
            ['Custom OpenAI-Compatible', ''],
        ]) {
            await preset.selectOption({ label: name });
            assert.equal(await base.inputValue(), expected);
        }
        await base.fill(provider.base('ok'));
        await key.fill(syntheticKey);
        await fetchModels.click();
        const listed = panel.getByLabel('Listed models');
        await listed.waitFor();
        assert.equal(await listed.locator('option').count(), 3, 'Duplicate, invalid and credential-echo models must be omitted');
        await listed.selectOption(localModel);
        assert.equal(await model.inputValue(), localModel);
        assert.equal(await limit.inputValue(), '8192');
        assert.equal(await reserve.inputValue(), '2048');
        await limit.fill('12345');
        await reserve.fill('123');
        await save.click();
        await expectText(status, /Model limits saved/);
        await model.fill('typed/unknown');
        assert.equal(await limit.inputValue(), '8192');
        await limit.fill('4321');
        await reserve.fill('12345');
        await save.click();
        await expectText(status, /smaller than the context limit/i);
        await reserve.fill('2');
        await save.click();
        await expectText(status, /Model limits saved/);
        await model.fill(localModel);
        assert.equal(await limit.inputValue(), '12345');
        assert.equal(await reserve.inputValue(), '123');
        await model.fill('typed/unknown');
        assert.equal(await limit.inputValue(), '4321');
        assert.equal(await reserve.inputValue(), '2');

        await testConnection.click();
        await expectText(status, /Connected to typed\/unknown \([\d,]+ ms\)/);
        await expectVisibleStatus(status);
        const probe = provider.calls.find(call => call.model === 'typed' && call.streaming);
        assert.ok(probe.authorized && probe.completed && probe.chunks === 5 && probe.maxTokens === 2);

        await base.fill(provider.base('no-list'));
        assert.ok(await key.evaluate(element => element.value === ''), 'Endpoint edits must clear the key field');
        assert.equal(await listed.isVisible(), false);
        await fetchModels.click();
        await expectText(status, /listing.*404.*type a model ID/i);
        assert.equal(await model.inputValue(), 'typed/unknown');
        await testConnection.click();
        await expectText(status, /Connected to typed\/unknown/);
        assert.ok(provider.calls.some(call => call.scenario === 'no-list' && call.model === 'typed' && !call.hasAuthorization));

        await base.fill(provider.base('ok'));
        assert.equal(await limit.inputValue(), '4321', 'The original endpoint keeps its own model limits in the tab');
        await key.fill(syntheticKey);
        await testConnection.click();
        await expectText(status, /Connected to typed\/unknown/);
        assert.ok(await page.evaluate(canary => {
            const storage = [localStorage, sessionStorage].flatMap(store => Object.entries(store).flat());
            return ![...storage, location.href, document.cookie, document.documentElement.outerHTML]
                .some(value => value.includes(canary));
        }, syntheticKey), 'The API key must be absent from storage, navigation and rendered markup');
        assert.ok(provider.calls.every(call => !call.hasQuery && !call.hasReferrer && !call.hasCookie && !call.canaryInBody));
        await page.reload();
        const reopened = await openSettings(page, 320);
        assert.equal(await reopened.panel.getByLabel('Model ID').inputValue(), '');
        assert.ok(await reopened.panel.getByLabel('API key').evaluate(element => element.value === ''));
    });

    for (const [width, height] of [[360, 640], [320, 720]]) {
        await t.test(`the complete CORS message stays visible at ${width}×${height} with keyboard focus intact`, async t => {
            const page = await openPage(t, width, false, height);
            const { panel } = await openSettings(page, width);
            const action = panel.getByRole('button', { name: 'Test Connection' });
            const status = panel.getByRole('status');
            await panel.getByLabel('Base URL').fill(provider.base('no-cors'));
            await panel.getByLabel('Model ID').fill(localModel);
            await action.focus();
            await page.keyboard.press('Enter');
            await expectText(status, /browser.*network.*CORS.*OLLAMA_ORIGINS/i);
            await expectVisibleStatus(status);
            await expectKeyboardFocus(action);
        });
    }

    await t.test('safe errors, real cross-origin failure, redirect isolation and cancellation', async t => {
        const page = await openPage(t, 1280);
        const { panel, settings } = await openSettings(page, 1280);
        let corsBlockObserved = false;
        page.on('console', entry => {
            const message = entry.text();
            if (message.includes('/no-cors/') && message.includes('blocked by CORS policy')) corsBlockObserved = true;
        });
        const action = panel.getByRole('button', { name: 'Test Connection' });
        const cancel = panel.getByRole('button', { name: 'Cancel request' });
        const base = panel.getByLabel('Base URL');
        const key = panel.getByLabel('API key');
        const status = panel.getByRole('status');
        await panel.getByLabel('Model ID').fill(localModel);

        for (const [scenario, message] of [
            ['401', /401.*key.*missing or rejected/i], ['403', /403.*key.*missing or rejected/i],
            ['404', /404.*\/v1.*model ID/i], ['no-cors', /browser.*network.*CORS.*OLLAMA_ORIGINS/i],
            ['stream-error', /invalid or incomplete.*stream/i], ['redirect', /redirect.*direct base URL/i],
        ]) {
            await base.fill(provider.base(scenario));
            await key.fill(syntheticKey);
            await action.click();
            await expectText(status, message);
        }
        assert.ok(provider.calls.some(call => call.scenario === 'no-cors'), 'The fixture must receive a cross-origin request');
        assert.ok(corsBlockObserved, 'Chromium must block the fixture response with no CORS allow header');
        assert.equal(redirectDestination.calls.length, 0, 'No browser request may follow a provider redirect');

        await base.fill(provider.base('hold'));
        await key.fill(syntheticKey);
        await action.click();
        await expectText(status, /Testing connection/);
        const held = await waitForFixture(
            () => provider.calls.find(call => call.scenario === 'hold' && call.chunks === 3),
            'The held response must write to the browser before cancellation',
        );
        await cancel.press('Space');
        await expectText(status, /Request cancelled/);
        await expectKeyboardFocus(action);
        await waitForFixture(() => held.closed, 'Cancelling must close the live response');

        await action.click();
        await expectText(status, /Testing connection/);
        const edited = await waitForFixture(
            () => provider.calls.find(call => call !== held && call.scenario === 'hold' && call.chunks === 3),
            'The second response must write before the base URL changes',
        );
        await base.fill(redirectDestination.base('ok'));
        assert.ok(await key.evaluate(element => element.value === ''));
        await expectText(status, /Endpoint changed.*key.*cleared/i);
        await action.click();
        await expectText(status, /Connected to local\/model-a/);
        await expectVisibleStatus(status);
        assert.ok(redirectDestination.calls.some(call => call.scenario === 'ok' && call.model === 'A' && !call.hasAuthorization));
        assert.ok(redirectDestination.calls.every(call => !call.hasAuthorization));
        await waitForFixture(() => edited.closed, 'Changing the endpoint must close the live response');

        await base.fill(provider.base('hold'));
        await action.click();
        await expectText(status, /Testing connection/);
        const closing = await waitForFixture(
            () => provider.calls.find(call => call !== held && call !== edited && call.scenario === 'hold' && call.chunks === 3),
            'The third response must write before Settings closes',
        );
        await page.keyboard.press('Escape');
        assert.ok(await settings.evaluate(element => element === document.activeElement));
        await waitForFixture(() => closing.closed, 'Closing Settings must close the live response');
    });
});

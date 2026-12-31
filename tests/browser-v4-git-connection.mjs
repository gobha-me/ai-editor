import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { test } from 'node:test';
import { exportZip } from '../v4/workspace-zip.mjs';
import { Workspace } from '../v4/workspace.mjs';

const { chromium } = createRequire(new URL('../vendor/package.json', import.meta.url))('playwright');
const origin = 'https://editor.invalid';
const mount = '/intranet/tools/editor/';
const prefix = mount + 'git';
const syntheticToken = 'fixture-git-token-only-84';
const githubBasePath = prefix + '/forge';
const githubReposPath = '/user/repos?sort=pushed&type=all&per_page=100&page=1';
const githubRepo = {
    id: 1, owner: { login: 'fixture' }, name: 'example', full_name: 'fixture/example',
    private: true, description: null, default_branch: 'main', html_url: origin + '/fixture/example',
};
const githubBranch = { name: 'release/fixture', protected: true, commit: { sha: 'a'.repeat(40) } };
const types = new Map([
    ['.html', 'text/html'], ['.js', 'text/javascript'], ['.mjs', 'text/javascript'], ['.css', 'text/css'],
    ['.svg', 'image/svg+xml'], ['.woff2', 'font/woff2'],
]);

async function expectFocus(locator) {
    assert.ok(await locator.evaluate(element => {
        const style = getComputedStyle(element);
        return document.activeElement === element && element.matches(':focus-visible') &&
            style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
    }), 'Expected visible keyboard focus');
}

async function openGitFixture(t, init) {
    const browser = await chromium.launch({ args: [
        '--disable-background-networking', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>',
    ] });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 320, height: 580 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const unexpected = [];
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        const asset = url.pathname.slice(mount.length) || 'index.html';
        const contentType = types.get(extname(asset));
        if (url.origin !== origin || !url.pathname.startsWith(mount) || url.search || !contentType ||
            route.request().method() !== 'GET') {
            unexpected.push(url.href);
            await route.abort();
            return;
        }
        let body = await readFile(new URL('../v4/' + asset, import.meta.url));
        if (asset === 'index.html') {
            body = body.toString().replace('name="git-connection-route-prefix" content=""',
                `name="git-connection-route-prefix" content="${prefix}"`);
        }
        await route.fulfill({ contentType, body });
    });
    await context.routeWebSocket(/.*/, async socket => {
        unexpected.push(socket.url());
        await socket.close();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(3_000);
    page.on('pageerror', error => unexpected.push(error.message));
    page.on('console', message => {
        if (message.text().includes(syntheticToken)) unexpected.push('Token appeared in the console');
    });
    t.after(() => assert.deepEqual(unexpected, []));
    await page.addInitScript(() => {
        window.fixtureCalls = [];
        // The fake deliberately continues after abort so late completions can be delivered out of order.
        window.fetch = (url, options) => new Promise(resolve => {
            window.fixtureCalls.push({ url, options, resolve });
        });
    });
    if (init) await page.addInitScript(init);
    await page.goto(origin + mount);
    return page;
}

test('Git Connection requires a fresh approval and protects the v4 drafts and workspace', async t => {
    const page = await openGitFixture(t);
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    await page.keyboard.press('Tab'); // Skip to editor.
    await page.keyboard.press('Tab');
    await expectFocus(settings);

    const workspace = new Workspace('local-fixture', 'zip');
    workspace.add('draft.txt', 'file', new Blob(['Original local text']));
    const zip = await exportZip(workspace);
    const workspaceName = page.locator('#workspace-name');
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('button', { name: 'Open workspace' }).click();
    await page.locator('#zip-input').setInputFiles({
        name: 'local-fixture.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await workspaceName.filter({ hasText: 'local-fixture' }).waitFor();
    await page.getByRole('button', { name: 'draft.txt', exact: true }).click();
    const editor = page.locator('#file-content');
    await editor.fill('Unsaved local text');

    await settings.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    const models = dialog.getByRole('tab', { name: 'Connections', exact: true });
    const model = dialog.getByLabel('Model ID');
    await expectFocus(models);
    await model.fill('fixture/model');
    await models.press('ArrowRight');
    const git = dialog.getByRole('tab', { name: 'Git Connection' });
    await expectFocus(git);
    const panel = dialog.getByRole('tabpanel', { name: 'Git Connection' });
    const provider = panel.getByLabel('Git provider');
    const base = panel.getByLabel('Git base URL');
    const token = panel.getByLabel('Personal access token');
    const preview = panel.getByRole('button', { name: 'Test Connection', exact: true });
    const approve = panel.getByRole('button', { name: 'Approve and test' });
    const cancel = panel.getByRole('button', { name: 'Cancel request' });
    const status = panel.getByRole('status');
    const destination = panel.locator('#git-destination');
    const expectStatus = async message => status.filter({ hasText: message }).waitFor();
    const callCount = () => page.evaluate(() => window.fixtureCalls.length);
    const aborted = index => page.evaluate(index => window.fixtureCalls[index].options.signal.aborted, index);
    const reply = (index, status) => page.evaluate(({ index, status }) => {
        window.fixtureCalls[index].resolve(Response.json({ login: 'fixture-identity', username: 'fixture-identity' }, { status }));
    }, { index, status });

    await page.keyboard.press('Tab');
    await expectFocus(provider);
    await provider.selectOption('gitlab');
    await token.fill('Z');
    for (const [value, message] of [
        [prefix + '/prefix%5Asecret', 'Enter a direct HTTP or HTTPS Git base URL.'],
        [prefix + '-sibling', 'The Git endpoint is outside the approved origin or route.'],
        [origin + '/other', 'The Git endpoint is outside the approved origin or route.'],
    ]) {
        await base.fill(value);
        await preview.press('Enter');
        await expectStatus(message);
        assert.equal(await approve.isVisible(), false);
        assert.equal(await destination.textContent(), '');
    }
    assert.equal(await callCount(), 0);

    const relative = prefix + '/forge';
    const canonical = origin + relative;
    await token.fill(syntheticToken);
    await base.fill(relative);
    await preview.press('Enter');
    await expectFocus(preview);
    await expectStatus('Approve this destination');
    assert.equal(await destination.textContent(), 'GitLab · ' + canonical);
    await page.keyboard.press('Enter');
    assert.equal(await callCount(), 0, 'Repeating Test Connection does not approve it');

    await provider.selectOption('gitea');
    await expectStatus('Review the destination again.');
    assert.equal(await approve.isVisible(), false);
    await preview.press('Enter');
    await base.evaluate((element, value) => { element.value = value; }, canonical + '/changed');
    await approve.press('Space');
    await expectStatus('Review the destination again.');
    assert.equal(await callCount(), 0, 'A silently changed destination cannot use the earlier approval');

    await base.fill(relative);
    await preview.press('Enter');
    await page.keyboard.press('Tab');
    await expectFocus(approve);
    await page.keyboard.press('Space');
    await expectStatus('Testing Git connection');
    await expectFocus(preview);
    await token.fill(syntheticToken + '-edited');
    await expectStatus('Draft changed. Connection check cancelled.');
    assert.equal(await aborted(0), true);
    assert.ok(await token.evaluate(element => document.activeElement === element));

    await base.fill(origin.toUpperCase() + relative + '/');
    await preview.press('Enter');
    assert.equal(await destination.textContent(), 'Gitea / Forgejo · ' + canonical);
    await approve.press('Space');
    await reply(1, 200);
    await expectStatus('Git connection verified.');
    await reply(0, 403);
    assert.equal(await status.textContent(), 'Git connection verified.');
    await expectFocus(preview);
    assert.equal(await token.inputValue(), syntheticToken + '-edited');

    await preview.press('Enter');
    await approve.press('Space');
    await cancel.press('Space');
    await expectStatus('Connection check cancelled.');
    assert.equal(await aborted(2), true);
    await expectFocus(preview);

    await preview.press('Enter');
    await approve.press('Space');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(settings);
    assert.equal(await aborted(3), true);
    await reply(3, 200);
    await settings.press('Enter');
    await expectFocus(models);
    assert.equal(await model.inputValue(), 'fixture/model');
    await page.keyboard.press('ArrowRight');
    assert.equal(await base.inputValue(), '');
    assert.equal(await token.inputValue(), '');
    assert.equal(await status.textContent(), '');
    assert.equal(await approve.isVisible(), false);
    await page.keyboard.press('Escape');

    assert.equal(await workspaceName.textContent(), 'local-fixture');
    assert.equal(await editor.inputValue(), 'Unsaved local text');
    const calls = await page.evaluate(token => window.fixtureCalls.map(({ url, options }, index) => ({
        url, method: options.method, hasBody: Object.hasOwn(options, 'body'), credentials: options.credentials,
        redirect: options.redirect,
        authorized: new Headers(options.headers).get('Authorization') === 'token ' + token + (index ? '-edited' : ''),
    })), syntheticToken);
    assert.deepEqual(calls, Array.from({ length: 4 }, () => ({
        url: canonical + '/api/v1/user', method: 'GET', hasBody: false, credentials: 'omit',
        redirect: 'manual', authorized: true,
    })));
    assert.deepEqual(await page.evaluate(async () => ({
        local: localStorage.length, session: sessionStorage.length, databases: await indexedDB.databases(),
        caches: await caches.keys(), cookie: document.cookie,
    })), { local: 0, session: 0, databases: [], caches: [], cookie: '' });
    assert.equal((await page.locator('body').textContent()).includes(syntheticToken), false);
});

test('GitHub workspace selection preserves local edits and opens pinned read-only previews', async t => {
    const page = await openGitFixture(t);
    const basePath = githubBasePath;
    const api = origin + basePath + '/api/v3';
    const workspace = new Workspace('local-fixture', 'zip');
    workspace.add('draft.txt', 'file', new Blob(['Original local text']));
    const zip = await exportZip(workspace);
    const launcher = page.locator('#workspace-open');
    const workspaceName = page.locator('#workspace-name');
    const mode = page.locator('#workspace-mode');
    const sourceStatus = page.locator('#workspace-status');
    const editor = page.locator('#file-content');
    await page.getByRole('tab', { name: 'Files' }).click();
    await launcher.press('Enter');
    await page.locator('#zip-input').setInputFiles({
        name: 'local-fixture.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await workspaceName.filter({ hasText: 'local-fixture' }).waitFor();
    await page.getByRole('button', { name: 'draft.txt' }).press('Enter');
    await editor.fill('Unsaved local text');
    await page.getByRole('button', { name: 'Back to files' }).press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Workspace', exact: true });
    const github = dialog.getByRole('button', { name: 'Open GitHub read-only' });
    const download = dialog.getByRole('button', { name: 'Export ZIP' });
    const base = dialog.getByLabel('GitHub base URL');
    const token = dialog.getByLabel('Personal access token');
    const review = dialog.getByRole('button', { name: 'Review destination' });
    const approve = dialog.getByRole('button', { name: 'Approve and list repositories' });
    const refresh = dialog.getByRole('button', { name: 'Refresh repositories' });
    const repository = dialog.getByRole('combobox', { name: 'Repository', exact: true });
    const branch = dialog.getByRole('combobox', { name: 'Branch', exact: true });
    const open = dialog.getByRole('button', { name: 'Open repository' });
    const status = dialog.getByRole('status');
    const expectStatus = message => status.filter({ hasText: message }).waitFor();
    const expectCalls = [];
    const nextCall = async path => {
        const index = expectCalls.push(api + path) - 1;
        await page.waitForFunction(index => window.fixtureCalls.length > index, index);
        return index;
    };
    const reply = (index, payload, status = 200) => page.evaluate(({ index, payload, status }) => {
        window.fixtureCalls[index].resolve(Response.json(payload, { status }));
    }, { index, payload, status });
    async function reviewBase() {
        await base.fill(basePath);
        await token.fill(syntheticToken);
        await review.press('Enter');
        await expectFocus(review);
        await expectStatus('Approve this destination');
        assert.equal(await dialog.locator('#git-workspace-destination').textContent(), origin + basePath);
        assert.equal(await page.evaluate(() => window.fixtureCalls.length), expectCalls.length);
        await page.keyboard.press('Tab');
        await expectFocus(approve);
        await page.keyboard.press('Space');
        await expectFocus(refresh);
    }
    async function expectLocalDraft() {
        assert.equal(await workspaceName.textContent(), 'local-fixture');
        assert.equal(await mode.textContent(), 'ZIP copy');
        assert.equal(await editor.inputValue(), 'Unsaved local text');
    }

    await launcher.press('Enter');
    await download.press('Tab');
    await expectFocus(github);
    await page.keyboard.press('Enter');
    await expectFocus(base);
    await base.fill(prefix + '-sibling');
    await token.fill(syntheticToken);
    await review.press('Enter');
    await expectStatus('outside the approved origin or route');
    assert.equal(await approve.isVisible(), false);
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), 0);

    const reposPath = githubReposPath;
    await reviewBase();
    await expectStatus('Loading GitHub repositories');
    const abandoned = await nextCall(reposPath);
    assert.equal(await token.inputValue(), '');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await page.evaluate(index => window.fixtureCalls[index].options.signal.aborted, abandoned), true);
    await expectLocalDraft();

    await launcher.press('Enter');
    await github.press('Enter');
    assert.equal(await base.inputValue(), '');
    assert.equal(await token.inputValue(), '');
    await reviewBase();
    const repos = await nextCall(reposPath);
    await reply(abandoned, { invalid: 'late response' });
    await expectStatus('Loading GitHub repositories');
    const repo = githubRepo;
    await reply(repos, [repo]);
    await expectStatus('Choose a repository.');
    await page.keyboard.press('Tab');
    await expectFocus(repository);
    await page.keyboard.press('ArrowDown');
    const repoPath = '/repos/fixture/example';
    const branchList = await nextCall(repoPath + '/branches?per_page=100&page=1');
    assert.equal(await repository.inputValue(), repo.full_name);
    await expectStatus('Loading GitHub branches');

    const pin = githubBranch.commit.sha;
    await reply(branchList, [githubBranch]);
    await expectStatus('Choose a branch.');
    await page.keyboard.press('Tab');
    await expectFocus(branch);
    await page.keyboard.press('ArrowDown');
    assert.equal(await branch.inputValue(), 'release/fixture');
    await page.keyboard.press('Tab');
    await expectFocus(open);
    await page.keyboard.press('Enter');
    const treePath = `${repoPath}/git/trees/${pin}?recursive=1`;
    await reply(await nextCall(treePath), {}, 404);
    await expectStatus('GitHub could not find the pinned tree.');
    await expectFocus(open);
    await expectLocalDraft();

    const preview = '<img src="https://outside.invalid/pixel" onerror="window.fixtureMarkupRan = true">\n';
    const textPath = 'docs/payload #?.html';
    const textSha = 'b'.repeat(40);
    const binarySha = 'c'.repeat(40);
    const tree = {
        sha: 'd'.repeat(40), truncated: false, tree: [
            { path: 'docs', sha: 'e'.repeat(40), mode: '040000', type: 'tree' },
            { path: textPath, sha: textSha, mode: '100644', type: 'blob', size: Buffer.byteLength(preview) },
            { path: 'asset.bin', sha: binarySha, mode: '100644', type: 'blob', size: 3 },
            { path: 'oversize.txt', sha: 'f'.repeat(40), mode: '100644', type: 'blob', size: 1024 * 1024 + 1 },
            { path: 'shortcut', sha: '1'.repeat(40), mode: '120000', type: 'blob', size: 8 },
            { path: 'subproject', sha: '2'.repeat(40), mode: '160000', type: 'commit' },
        ],
    };
    for (const keepCurrent of [true, false]) {
        await page.keyboard.press('Enter');
        const request = await nextCall(treePath);
        const confirm = page.waitForEvent('dialog').then(async prompt => {
            assert.equal(prompt.message(), 'Discard unsaved edits?');
            if (keepCurrent) await prompt.dismiss();
            else await prompt.accept();
        });
        await Promise.all([confirm, reply(request, tree)]);
        if (keepCurrent) {
            await expectStatus('Current workspace kept.');
            await expectFocus(open);
            await expectLocalDraft();
        }
    }

    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await workspaceName.textContent(), 'fixture/example');
    assert.equal(await mode.textContent(), 'Read-only');
    assert.equal(await sourceStatus.textContent(), '3 files loaded · release/fixture (aaaaaaaaaaaa)');
    await launcher.press('Enter');
    assert.equal(await download.isDisabled(), true);
    assert.equal(await dialog.getByRole('button', { name: 'Import ZIP' }).isEnabled(), true);
    await page.keyboard.press('Escape');
    await expectFocus(launcher);

    const textFile = page.getByRole('button', { name: textPath, exact: true });
    const textRoute = `${repoPath}/contents/docs/payload%20%23%3F.html?ref=${pin}`;
    await textFile.press('Enter');
    await reply(await nextCall(textRoute), {}, 404);
    await sourceStatus.filter({ hasText: 'This GitHub file could not be read.' }).waitFor();
    await expectFocus(textFile);
    await page.keyboard.press('Enter');
    await reply(await nextCall(textRoute), {
        name: textPath.split('/').at(-1), path: textPath, type: 'file', sha: textSha,
        size: Buffer.byteLength(preview), encoding: 'base64', content: Buffer.from(preview).toString('base64'),
    });
    await editor.waitFor();
    await expectFocus(page.getByRole('textbox', { name: textPath, exact: true }));
    await page.keyboard.type('edited');
    assert.equal(await editor.inputValue(), preview);
    assert.equal(await editor.getAttribute('readonly'), '');
    assert.equal(await page.getByRole('button', { name: 'Save file' }).isVisible(), false);
    assert.equal(await page.getByRole('status').filter({ hasText: 'Read-only GitHub preview' }).isVisible(), true);
    assert.equal(await page.evaluate(() => window.fixtureMarkupRan), undefined);

    const back = page.getByRole('button', { name: 'Back to files' });
    await page.keyboard.press('Shift+Tab');
    await expectFocus(back);
    await page.keyboard.press('Enter');
    await expectFocus(textFile);
    const binary = page.getByRole('button', { name: 'asset.bin' });
    await binary.press('Enter');
    await reply(await nextCall(`${repoPath}/contents/asset.bin?ref=${pin}`), {
        name: 'asset.bin', path: 'asset.bin', type: 'file', sha: binarySha, size: 3, encoding: 'base64', content: 'AP+A',
    });
    const binaryHeading = page.getByRole('heading', { name: 'asset.bin' });
    await binaryHeading.waitFor();
    await expectFocus(binaryHeading);
    assert.equal(await editor.isVisible(), false);
    assert.match(await page.locator('#file-status').textContent(), /UTF-8 text/);

    for (const [name, message] of [
        ['oversize.txt', 'Preview is limited to files up to 1 MiB.'],
        ['shortcut', 'Preview is unavailable for symbolic links.'],
        ['subproject', 'Preview is unavailable for submodules.'],
    ]) {
        await back.press('Enter');
        await page.getByRole('button', { name, exact: true }).press('Enter');
        const heading = page.getByRole('heading', { name, exact: true });
        await heading.waitFor();
        await expectFocus(heading);
        assert.equal(await editor.isVisible(), false);
        assert.equal(await page.locator('#file-status').textContent(), message);
    }

    await back.press('Enter');
    await launcher.press('Enter');
    await page.locator('#zip-input').setInputFiles({
        name: 'reopened.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await workspaceName.textContent(), 'reopened');
    assert.equal(await mode.textContent(), 'ZIP copy');

    const calls = await page.evaluate(token => window.fixtureCalls.map(({ url, options }) => ({
        url, method: options.method, hasBody: Object.hasOwn(options, 'body'), credentials: options.credentials,
        redirect: options.redirect, authorized: new Headers(options.headers).get('Authorization') === 'Bearer ' + token,
    })), syntheticToken);
    assert.deepEqual(calls, expectCalls.map(url => ({
        url, method: 'GET', hasBody: false, credentials: 'omit', redirect: 'manual', authorized: true,
    })));
    assert.deepEqual(await page.evaluate(async () => ({
        local: localStorage.length, session: sessionStorage.length, databases: await indexedDB.databases(),
        caches: await caches.keys(), cookie: document.cookie,
    })), { local: 0, session: 0, databases: [], caches: [], cookie: '' });
    assert.equal((await page.locator('body').textContent()).includes(syntheticToken), false);
});

test('Dirty writable folder can cancel and accept a pinned GitHub workspace without writing back', async t => {
    const original = 'Original folder text';
    const dirty = 'Unsaved folder text';
    const page = await openGitFixture(t, () => {
        const folder = { text: 'Original folder text', modes: [], writableOpens: 0, writes: 0 };
        window.folderFixture = folder;
        window.showDirectoryPicker = async ({ mode }) => {
            folder.modes.push(mode);
            return {
                name: 'writable-folder',
                async *values() {
                    yield {
                        name: 'draft.txt', kind: 'file',
                        async getFile() { return new File([folder.text], 'draft.txt'); },
                        async createWritable() {
                            folder.writableOpens++;
                            let text;
                            return {
                                async write(blob) {
                                    folder.writes++;
                                    text = await blob.text();
                                },
                                async close() { folder.text = text; },
                                async abort() {},
                            };
                        },
                    };
                },
            };
        };
    });
    const expectFolderUntouched = async () => assert.deepEqual(await page.evaluate(() => window.folderFixture), {
        text: original, modes: ['readwrite'], writableOpens: 0, writes: 0,
    });
    const launcher = page.locator('#workspace-open');
    const dialog = page.getByRole('dialog', { name: 'Workspace', exact: true });
    const button = name => dialog.getByRole('button', { name, exact: true });
    const workspaceName = page.locator('#workspace-name');
    const mode = page.locator('#workspace-mode');
    const draft = page.getByRole('textbox', { name: 'draft.txt', exact: true });
    const fileStatus = page.locator('#file-status');
    const save = page.locator('#save-file');

    await page.getByRole('tab', { name: 'Files' }).click();
    await launcher.click();
    await button('Open folder').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await workspaceName.textContent(), 'writable-folder');
    assert.equal(await mode.textContent(), 'Edit');
    await page.getByRole('button', { name: 'draft.txt', exact: true }).click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), original);
    await draft.fill(dirty);
    assert.equal(await fileStatus.textContent(), 'Unsaved edits');
    assert.equal(await save.getAttribute('aria-disabled'), 'false');
    await page.getByRole('button', { name: 'Back to files' }).click();

    const api = origin + githubBasePath + '/api/v3';
    const repoPath = '/repos/' + githubRepo.full_name;
    const pin = githubBranch.commit.sha;
    let callCount = 0;
    async function reply(path, payload) {
        const index = callCount++;
        await page.waitForFunction(index => window.fixtureCalls.length > index, index);
        const request = await page.evaluate(index => {
            const { url, options } = window.fixtureCalls[index];
            return { url, method: options.method, hasBody: Object.hasOwn(options, 'body') };
        }, index);
        assert.deepEqual(request, { url: api + path, method: 'GET', hasBody: false });
        await page.evaluate(({ index, payload }) => {
            window.fixtureCalls[index].resolve(Response.json(payload));
        }, { index, payload });
    }

    await launcher.click();
    await button('Open GitHub read-only').click();
    await dialog.getByLabel('GitHub base URL').fill(githubBasePath);
    await dialog.getByLabel('Personal access token').fill(syntheticToken);
    await button('Review destination').click();
    await button('Approve and list repositories').click();
    await reply(githubReposPath, [githubRepo]);
    await dialog.getByRole('combobox', { name: 'Repository', exact: true }).selectOption(githubRepo.full_name);
    await reply(repoPath + '/branches?per_page=100&page=1', [githubBranch]);
    await dialog.getByRole('combobox', { name: 'Branch', exact: true }).selectOption(githubBranch.name);

    const preview = 'Pinned GitHub fixture\n';
    const blob = { path: 'notes.txt', sha: 'b'.repeat(40), type: 'blob', mode: '100644', size: Buffer.byteLength(preview) };
    const tree = { sha: 'c'.repeat(40), truncated: false, tree: [blob] };
    const openRepository = button('Open repository');
    async function replaceFolder(discard) {
        await openRepository.click();
        const confirmation = page.waitForEvent('dialog').then(async prompt => {
            if (discard) await prompt.accept();
            else await prompt.dismiss();
            assert.equal(prompt.type(), 'confirm');
            assert.equal(prompt.message(), 'Discard unsaved edits?');
        });
        await Promise.all([confirmation, reply(`${repoPath}/git/trees/${pin}?recursive=1`, tree)]);
    }

    await replaceFolder(false);
    await dialog.getByText('Current workspace kept.', { exact: true }).waitFor();
    assert.equal(await workspaceName.textContent(), 'writable-folder');
    assert.equal(await mode.textContent(), 'Edit');
    assert.equal(await page.locator('#file-content').inputValue(), dirty);
    assert.equal(await fileStatus.textContent(), 'Unsaved edits');
    assert.equal(await save.getAttribute('aria-disabled'), 'false');
    await expectFolderUntouched();

    await replaceFolder(true);
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await workspaceName.textContent(), githubRepo.full_name);
    assert.equal(await mode.textContent(), 'Read-only');
    assert.equal(await page.locator('#workspace-status').textContent(),
        `1 file loaded · ${githubBranch.name} (${pin.slice(0, 12)})`);
    await page.getByRole('button', { name: blob.path, exact: true }).click();
    await reply(`${repoPath}/contents/${blob.path}?ref=${pin}`, {
        name: blob.path, path: blob.path, sha: blob.sha, size: blob.size, type: 'file',
        encoding: 'base64', content: Buffer.from(preview).toString('base64'),
    });
    const pinnedFile = page.getByRole('textbox', { name: blob.path, exact: true });
    await pinnedFile.waitFor();
    assert.equal(await pinnedFile.inputValue(), preview);
    assert.equal(await pinnedFile.getAttribute('readonly'), '');
    assert.equal(await fileStatus.textContent(), 'Read-only GitHub preview');
    assert.equal(await save.isVisible(), false);
    await expectFolderUntouched();
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), callCount);
});

test('GitLab workspace selects a subgroup project and keeps local edits through cancelled or failed trees', async t => {
    const page = await openGitFixture(t);
    const basePath = prefix + '/forge';
    const api = origin + basePath + '/api/v4';
    const workspace = new Workspace('local-fixture', 'zip');
    workspace.add('draft.txt', 'file', new Blob(['Original local text']));
    const zip = await exportZip(workspace);
    const launcher = page.locator('#workspace-open');
    const workspaceName = page.locator('#workspace-name');
    const editor = page.locator('#file-content');
    await page.getByRole('tab', { name: 'Files' }).click();
    await launcher.press('Enter');
    await page.locator('#zip-input').setInputFiles({
        name: 'local-fixture.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await workspaceName.filter({ hasText: 'local-fixture' }).waitFor();
    await page.getByRole('button', { name: 'draft.txt' }).press('Enter');
    await editor.fill('Unsaved local text');
    await page.getByRole('button', { name: 'Back to files' }).press('Enter');
    await launcher.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Workspace', exact: true });
    const github = dialog.getByRole('button', { name: 'Open GitHub read-only' });
    const gitlab = dialog.getByRole('button', { name: 'Open GitLab read-only' });
    const base = dialog.getByLabel('GitLab base URL');
    const token = dialog.getByLabel('Personal access token');
    const review = dialog.getByRole('button', { name: 'Review destination' });
    const approve = dialog.getByRole('button', { name: 'Approve and list projects' });
    const refresh = dialog.getByRole('button', { name: 'Refresh projects' });
    const project = dialog.getByRole('combobox', { name: 'Project', exact: true });
    const branch = dialog.getByRole('combobox', { name: 'Branch', exact: true });
    const open = dialog.getByRole('button', { name: 'Open project' });
    const status = message => dialog.getByRole('status').filter({ hasText: message }).waitFor();
    const calls = [];
    const next = async path => {
        const index = calls.push(api + path) - 1;
        await page.waitForFunction(index => window.fixtureCalls.length > index, index);
        return index;
    };
    const json = (index, body, status = 200) => page.evaluate(({ index, body, status }) => {
        window.fixtureCalls[index].resolve(Response.json(body, { status }));
    }, { index, body, status });

    await github.press('Tab');
    await expectFocus(gitlab);
    await page.keyboard.press('Enter');
    await expectFocus(base);
    await base.fill(basePath);
    await token.fill(syntheticToken);
    await review.press('Enter');
    await expectFocus(review);
    await status('Approve this destination to list read-only GitLab projects.');
    assert.equal(await dialog.locator('#git-workspace-destination').textContent(), origin + basePath);
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), 0);
    await page.keyboard.press('Tab');
    await expectFocus(approve);
    await page.keyboard.press('Space');
    await expectFocus(refresh);
    assert.equal(await token.inputValue(), '');
    await json(await next('/projects?membership=true&order_by=last_activity_at&per_page=100&page=1'), [{
        id: 41, path: 'notes', path_with_namespace: 'fixture/platform/notes', description: null,
        default_branch: 'main', visibility: 'private', web_url: origin + '/fixture/platform/notes',
    }]);
    await status('Choose a project.');
    await page.keyboard.press('Tab');
    await expectFocus(project);
    await page.keyboard.press('ArrowDown');
    const repositoryPath = '/projects/41/repository';
    const branchPath = repositoryPath + '/branches?per_page=100&page=1';
    const tree = sha => repositoryPath + `/tree?ref=${sha}&recursive=true&per_page=100&page=1`;
    const oldCommit = 'a'.repeat(40);
    const newCommit = 'b'.repeat(40);
    const branchList = sha => [{ name: 'release/fixture', protected: true, commit: { id: sha } }];
    await json(await next(branchPath), branchList(oldCommit));
    await status('Choose a branch.');
    await page.keyboard.press('Tab');
    await expectFocus(branch);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    await expectFocus(open);
    await page.keyboard.press('Enter');
    const staleTree = await next(tree(oldCommit));

    const refreshBranches = dialog.getByRole('button', { name: 'Refresh branches' });
    await page.keyboard.press('Tab');
    await expectFocus(refreshBranches);
    await page.keyboard.press('Enter');
    await json(await next(branchPath), branchList(newCommit));
    await status('Choose a branch.');
    assert.equal(await page.evaluate(index => window.fixtureCalls[index].options.signal.aborted, staleTree), true);
    await json(staleTree, []);
    await status('Choose a branch.');
    await expectFocus(refreshBranches);
    assert.equal(await editor.inputValue(), 'Unsaved local text');
    assert.equal(await workspaceName.textContent(), 'local-fixture');

    await branch.press('ArrowDown');
    await page.keyboard.press('Tab');
    await expectFocus(open);
    await page.keyboard.press('Enter');
    await json(await next(tree(newCommit)), {}, 404);
    await status('GitLab could not find the pinned tree.');
    await expectFocus(open);
    assert.equal(await editor.inputValue(), 'Unsaved local text');
    assert.equal(await workspaceName.textContent(), 'local-fixture');

    await page.keyboard.press('Enter');
    const textPath = 'café #?.txt';
    const blobSha = 'c'.repeat(40);
    const readyTree = await next(tree(newCommit));
    const confirmation = page.waitForEvent('dialog').then(async confirm => {
        assert.equal(confirm.message(), 'Discard unsaved edits?');
        await confirm.accept();
    });
    await Promise.all([confirmation, json(readyTree, [
        { id: blobSha, name: textPath, path: textPath, type: 'blob', mode: '100644' },
    ])]);
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await workspaceName.textContent(), 'fixture/platform/notes');
    assert.equal(await page.locator('#workspace-mode').textContent(), 'Read-only');
    assert.match(await page.locator('#workspace-status').textContent(), /release\/fixture \(bbbbbbbbbbbb\)$/);

    await page.getByRole('button', { name: textPath, exact: true }).press('Enter');
    const raw = await next(repositoryPath + '/blobs/' + blobSha + '/raw');
    await page.evaluate(index => {
        const bytes = new TextEncoder().encode('\uFEFFcafé\r\n');
        window.fixtureCalls[index].resolve(new Response(bytes));
    }, raw);
    await editor.waitFor();
    await expectFocus(editor);
    assert.equal(await editor.inputValue(), 'café\n');
    assert.equal(await editor.getAttribute('readonly'), '');
    assert.equal(await page.locator('#file-status').textContent(), 'Read-only GitLab preview');
    await page.getByRole('button', { name: 'Back to files' }).press('Enter');
    await launcher.press('Enter');
    assert.equal(await dialog.getByRole('button', { name: 'Export ZIP' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    await expectFocus(launcher);

    assert.deepEqual(await page.evaluate(token => window.fixtureCalls.map(({ url, options }) => ({
        url, method: options.method, body: Object.hasOwn(options, 'body'), credentials: options.credentials,
        authorized: new Headers(options.headers).get('PRIVATE-TOKEN') === token,
    })), syntheticToken), calls.map(url => ({ url, method: 'GET', body: false, credentials: 'omit', authorized: true })));
});

test('Gitea workspace supports keyboard approval, pinned preview, and Escape with an intercepted provider', async t => {
    const page = await openGitFixture(t);
    const { keyboard } = page;
    const launcher = page.locator('#workspace-open');
    const workspaceName = page.locator('#workspace-name');
    const mode = page.locator('#workspace-mode');
    const sourceStatus = page.locator('#workspace-status');
    const fileStatus = page.locator('#file-status');
    const editor = page.locator('#file-content');
    const back = page.getByRole('button', { name: 'Back to files' });
    const dialog = page.getByRole('dialog', { name: 'Workspace', exact: true });
    const button = name => dialog.getByRole('button', { name, exact: true });
    const gitea = button('Open Gitea read-only');
    const base = dialog.getByLabel('Gitea base URL');
    const token = dialog.getByLabel('Personal access token');
    const repository = dialog.getByRole('combobox', { name: 'Repository', exact: true });
    const branch = dialog.getByRole('combobox', { name: 'Branch', exact: true });
    const open = button('Open repository');
    const status = message => dialog.getByRole('status').filter({ hasText: message }).waitFor();
    const tabTo = async target => {
        await keyboard.press('Tab');
        await expectFocus(target);
    };
    const importZip = button('Import ZIP');
    const openChooser = async () => {
        await keyboard.press('Enter');
        await dialog.waitFor();
        const directory = button('Open folder');
        if (await directory.isVisible()) {
            await expectFocus(directory);
            await keyboard.press('Tab');
        }
        await expectFocus(button('Open folder read-only'));
        await tabTo(importZip);
    };
    const openGitea = async () => {
        await openChooser();
        const download = button('Export ZIP');
        if (await download.isEnabled()) await tabTo(download);
        await tabTo(button('Open GitHub read-only'));
        await tabTo(button('Open GitLab read-only'));
        await tabTo(gitea);
        await keyboard.press('Space');
        await expectFocus(base);
    };

    const basePath = prefix + '/forge';
    const destination = origin + basePath;
    const api = destination + '/api/v1';
    const repoName = 'fixture/notes';
    const repoPath = '/repos/' + repoName;
    const branchName = 'release/fixture';
    const commit = 'a'.repeat(40);
    const treePath = `${repoPath}/git/trees/${commit}?recursive=true&per_page=100&page=1`;
    let callIndex = 0;
    const reply = async (path, body, status = 200) => {
        const index = callIndex++;
        await page.waitForFunction(index => window.fixtureCalls.length > index, index);
        const request = await page.evaluate(index => {
            const { url, options } = window.fixtureCalls[index];
            return { url, method: options.method };
        }, index);
        assert.deepEqual(request, { url: api + path, method: 'GET' });
        await page.evaluate(({ index, body, status }) => {
            window.fixtureCalls[index].resolve(Response.json(body, { status }));
        }, { index, body, status });
        t.diagnostic(`${request.method} ${request.url} → fixture HTTP ${status}`);
    };

    const local = new Workspace('local-fixture', 'zip');
    local.add('draft.txt', 'file', new Blob(['Original local text']));
    const zip = await exportZip(local);
    const draft = page.getByRole('button', { name: 'draft.txt', exact: true });
    const dirtyText = 'Original local text with unsaved edits';
    const expectDirtyWorkspace = async () => {
        assert.equal(await workspaceName.textContent(), 'local-fixture');
        assert.equal(await mode.textContent(), 'ZIP copy');
        assert.equal(await editor.inputValue(), dirtyText);
        assert.equal(await fileStatus.textContent(), 'Unsaved edits');
        assert.equal(await page.locator('#workspace-tree [aria-current="true"]').textContent(), 'draft.txt');
    };

    await keyboard.press('Tab'); // Skip to editor.
    await tabTo(page.getByRole('button', { name: 'Settings', exact: true }));
    await tabTo(page.getByRole('tab', { name: 'Editor', exact: true }));
    await keyboard.press('ArrowLeft');
    await expectFocus(page.getByRole('tab', { name: 'Files', exact: true }));
    await keyboard.press('Tab'); // Files pane scroll container.
    await tabTo(launcher);
    await openChooser();
    const [fileChooser] = await Promise.all([page.waitForEvent('filechooser'), keyboard.press('Enter')]);
    await fileChooser.setFiles({
        name: 'local-fixture.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    await tabTo(draft);
    await keyboard.press('Enter');
    await editor.waitFor();
    await expectFocus(editor);
    await keyboard.press('End');
    await keyboard.type(' with unsaved edits');
    await expectDirtyWorkspace();
    await keyboard.press('Shift+Tab');
    await expectFocus(page.getByRole('button', { name: 'Save file', exact: true }));
    await keyboard.press('Shift+Tab');
    await expectFocus(back);
    await keyboard.press('Enter');
    await expectFocus(draft);
    await keyboard.press('Shift+Tab');
    await expectFocus(launcher);

    await openGitea();
    await keyboard.type(basePath);
    await tabTo(token);
    await keyboard.type(syntheticToken);
    const review = button('Review destination');
    await tabTo(review);
    await keyboard.press('Enter');
    await status('Approve this destination to list read-only Gitea repositories.');
    await expectFocus(review);
    assert.equal(await dialog.locator('#git-workspace-destination').textContent(), destination);
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), 0);
    await tabTo(button('Approve and list repositories'));
    await keyboard.press('Space');
    await expectFocus(button('Refresh repositories'));
    assert.equal(await token.inputValue(), '');
    await reply('/user/repos?limit=50&page=1', [{
        id: 1, owner: { login: 'fixture' }, name: 'notes', full_name: repoName,
        private: true, description: '', default_branch: 'main', html_url: destination + '/' + repoName,
    }]);
    await reply('/user/repos?limit=50&page=2', []);
    await status('Choose a repository.');
    await tabTo(repository);
    await keyboard.press('ArrowDown');
    assert.equal(await repository.inputValue(), repoName);
    await reply(repoPath + '/branches?limit=50&page=1', [{
        name: branchName, protected: false, commit: { id: commit },
    }]);
    await reply(repoPath + '/branches?limit=50&page=2', []);
    await status('Choose a branch.');
    await tabTo(branch);
    await keyboard.press('ArrowDown');
    assert.equal(await branch.inputValue(), branchName);
    await tabTo(open);
    await keyboard.press('Enter');
    await reply(treePath, {}, 404);
    await status('Gitea could not find the pinned tree.');
    await expectFocus(open);
    await expectDirtyWorkspace();

    const fileName = 'notes.txt';
    const text = 'Pinned Gitea fixture\n';
    const blob = { path: fileName, sha: 'b'.repeat(40), type: 'blob', mode: '100644', size: Buffer.byteLength(text) };
    const tree = { sha: 'c'.repeat(40), page: 1, total_count: 1, truncated: false, tree: [blob] };
    for (const discard of [false, true]) {
        await keyboard.press('Enter');
        const confirmation = page.waitForEvent('dialog').then(async prompt => {
            if (discard) await prompt.accept();
            else await prompt.dismiss();
            assert.equal(prompt.type(), 'confirm');
            assert.equal(prompt.message(), 'Discard unsaved edits?');
        });
        await Promise.all([confirmation, reply(treePath, tree)]);
        if (!discard) {
            await status('Current workspace kept.');
            await expectFocus(open);
            await expectDirtyWorkspace();
        }
    }

    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await workspaceName.textContent(), repoName);
    assert.equal(await mode.textContent(), 'Read-only');
    assert.equal(await sourceStatus.textContent(), `1 file loaded · ${branchName} (${commit.slice(0, 12)})`);
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), callIndex, 'Tree open does not fetch the file');

    const file = page.getByRole('button', { name: fileName, exact: true });
    const filePath = `${repoPath}/contents/${fileName}?ref=${commit}`;
    await tabTo(file);
    await keyboard.press('Enter');
    await reply(filePath, {}, 404);
    await sourceStatus.filter({ hasText: 'This Gitea file could not be read. Try opening it again.' }).waitFor();
    await expectFocus(file);
    await keyboard.press('Enter');
    await reply(filePath, {
        name: fileName, path: fileName, type: 'file', sha: blob.sha, size: blob.size,
        encoding: 'base64', content: Buffer.from(text).toString('base64'),
    });
    const preview = page.getByRole('textbox', { name: fileName, exact: true });
    await preview.waitFor();
    await expectFocus(preview);
    assert.equal(await preview.inputValue(), text);
    assert.equal(await preview.getAttribute('readonly'), '');
    assert.equal(await fileStatus.textContent(), 'Read-only Gitea preview');

    await keyboard.press('Shift+Tab');
    await expectFocus(back);
    await keyboard.press('Enter');
    await expectFocus(file);
    await keyboard.press('Shift+Tab');
    await expectFocus(launcher);
    await openGitea();
    await keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await expectFocus(launcher);
    assert.equal(await workspaceName.textContent(), repoName);
    assert.equal(await file.isVisible(), true);
    assert.equal(await page.evaluate(() => window.fixtureCalls.length), callIndex);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import { mountGitWorkspace } from '../../v4/workspace-git-ui.mjs';
import { Workspace } from '../../v4/workspace.mjs';

const html = readFileSync(new URL('../../v4/index.html', import.meta.url), 'utf8');
export const origin = 'https://editor.invalid';
export const prefix = '/intranet/tools/editor/git';
export const basePath = prefix + '/forge';

export function gitWorkspaceFixture(t, { apiSuffix, authHeader, authValue }) {
    const api = origin + basePath + apiSuffix;
    const token = 'fixture-workspace-transport-78';
    const document = { querySelector: () => ({ content: prefix }) };
    class Control extends EventTarget {
        constructor(markup) {
            super();
            this.attributes = new Map([...markup.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
            this.hidden = /\shidden[\s>]/.test(markup);
            this.disabled = /\sdisabled[\s>]/.test(markup);
            this.textContent = '';
            this.inputValue = '';
        }
        getAttribute(name) { return this.attributes.get(name) ?? null; }
        setAttribute(name, value) { this.attributes.set(name, String(value)); }
        removeAttribute(name) { this.attributes.delete(name); }
        focus() {
            assert.equal(this.disabled || this.hidden, false);
            document.activeElement = this;
        }
        get value() { return this.options?.[this.selectedIndex]?.value ?? this.inputValue; }
        set value(value) { this.inputValue = value; }
        replaceChildren(...options) {
            this.options = options;
            this.selectedIndex = 0;
        }
        dispatch(type) { this.dispatchEvent(new Event(type, { cancelable: true })); }
        click() {
            this.focus();
            this.dispatch('click');
        }
        choose(index) {
            this.focus();
            assert.ok(this.options[index]);
            this.selectedIndex = index;
            this.dispatch('change');
        }
    }

    const markup = html.slice(html.indexOf('<dialog id="workspace-dialog"'));
    const controls = new Map([...markup.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)]
        .map(([tag, id]) => [id, new Control(tag)]));
    function get(id) {
        const element = controls.get(id);
        assert.ok(element, 'Workspace dialog control missing: ' + id);
        return element;
    }
    const dialog = get('workspace-dialog');
    dialog.open = true;
    dialog.querySelector = selector => get(selector.slice(1));
    const panel = get('git-workspace');
    const panelMarkup = markup.slice(markup.indexOf('<div id="git-workspace"'), markup.indexOf('<p id="workspace-dialog-status"'));
    panel.contains = element => Boolean(element && panelMarkup.includes(`id="${element.getAttribute('id')}"`));
    const base = get('git-workspace-base');
    const secret = get('git-workspace-token');
    const form = get('git-workspace-connection');
    form.reset = () => { base.value = ''; secret.value = ''; };
    const calls = [];
    const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Use the fake Workspace transport'));
    const globals = {
        document, location: { origin }, Option: class {
            constructor(label, value = label) { Object.assign(this, { label, value }); }
        },
        window: {
            fetch(url, options) {
                const { promise, resolve } = Promise.withResolvers();
                calls.push({ url, options, resolve });
                return promise;
            },
        },
    };
    for (const [name, value] of Object.entries(globals)) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { value, configurable: true });
        t.after(() => {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        });
    }
    t.after(() => assert.equal(fetch.mock.callCount(), 0));

    const local = new Workspace('existing', 'zip');
    local.add('draft.txt', 'file', new Blob(['Saved ZIP text']));
    const draft = { text: 'Unsaved local draft', zipNeedsExport: true };
    const display = { workspace: local, draft, allowReplacement: true, confirmations: 0 };
    const reset = mountGitWorkspace(dialog, {
        canReplaceWorkspace() {
            display.confirmations++;
            return display.allowReplacement;
        },
        showWorkspace(workspace) {
            Object.assign(display, { workspace, draft: undefined });
            dialog.open = false;
            reset();
        },
    });
    const status = get('workspace-dialog-status');
    const repository = get('git-workspace-repository');
    const branch = get('git-workspace-branch');
    const approve = get('approve-git-workspace');
    const open = get('open-git-repository');

    function review(url = basePath) {
        base.value = url;
        secret.value = token;
        get('review-git-workspace').focus();
        form.dispatch('submit');
    }

    async function reply(path, response, call = calls.at(-1)) {
        assert.equal(call?.url, api + path);
        assert.equal(Object.hasOwn(call.options, 'body'), false);
        assert.equal(call.options.method, 'GET');
        assert.equal(call.options.credentials, 'omit');
        assert.equal(call.options.redirect, 'manual');
        assert.deepEqual(call.options.headers, { Accept: 'application/json', [authHeader]: authValue(token) });
        call.resolve(response instanceof Response ? response : Response.json(response));
        await settle();
    }

    async function assertExisting(confirmations = 0) {
        assert.equal(display.workspace, local);
        assert.equal(display.draft, draft);
        assert.deepEqual(display.draft, { text: 'Unsaved local draft', zipNeedsExport: true });
        assert.equal(await (await local.readFile('draft.txt')).text(), 'Saved ZIP text');
        assert.equal(display.confirmations, confirmations);
        assert.equal(dialog.open, true);
    }

    return { approve, assertExisting, base, branch, calls, display, document, get, open, repository, reply, review,
        secret, status };
}

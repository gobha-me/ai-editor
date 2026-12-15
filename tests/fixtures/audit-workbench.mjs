import '../_node-shim.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../workbench.html', import.meta.url), 'utf8');

function element(tagName, text = '') {
    const listeners = new Map();
    return {
        tagName,
        textContent: text,
        children: [],
        value: '',
        hidden: false,
        disabled: false,
        append(...nodes) { this.children.push(...nodes); },
        prepend(...nodes) { this.children.unshift(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; this.textContent = ''; },
        addEventListener(type, callback) {
            const callbacks = listeners.get(type) ?? [];
            callbacks.push(callback);
            listeners.set(type, callbacks);
        },
        async dispatch(type) {
            const event = { currentTarget: this, target: this, preventDefault() {} };
            await this['on' + type]?.(event);
            for (const callback of listeners.get(type) ?? []) await callback(event);
        },
        async click() { if (!this.disabled) await this.dispatch('click'); },
        querySelector(selector) {
            const named = /^\[name="(\w+)"\]$/.exec(selector);
            if (named) return [...descendants(this)].find(node => node.name === named[1]) ?? null;
            assert.equal(selector, 'button:not([type=button])');
            return this.submitButton ??= element('button');
        },
        setAttribute(name, value) { this[name] = value; },
        focus() {},
        select() {},
        scrollIntoView() {},
        close() {},
    };
}

export function* descendants(node) {
    for (const child of node.children ?? []) {
        yield child;
        yield* descendants(child);
    }
}

export async function connectWorkbench(t, { respond = () => undefined } = {}) {
    const nodes = new Map();
    for (const [, tag, id] of html.matchAll(/<([\w-]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
        const label = tag === 'button'
            ? html.match(new RegExp('<button\\b[^>]*\\bid="' + id + '"[^>]*>([^<]*)</button>'))?.[1]
            : '';
        nodes.set(id, element(tag, label));
    }
    const get = (id) => nodes.get(id);
    const document = {
        documentElement: { hasAttribute: () => false },
        getElementById: get,
        createElement: element,
        createTextNode: (text) => ({ textContent: String(text) }),
    };
    const originalDocument = globalThis.document;
    globalThis.document = document;
    t.after(() => { globalThis.document = originalDocument; });

    const unexpected = [];
    t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
        const url = new URL(input);
        const result = respond(url, options);
        if (result !== undefined) return result;
        if (url.origin === 'https://llm.example' && url.pathname === '/v1/chat/completions') {
            return Response.json({ choices: [{ message: { content: JSON.stringify({
                assessment: 'Export is missing',
                issues: [{ title: 'Add export', body: 'Add an export command.' }],
            }) } }] });
        }
        if (url.origin === 'https://gitlab.example') {
            switch (url.pathname) {
                case '/api/v4/projects/org%2Frepo':
                    return Response.json({ path_with_namespace: 'org/repo', default_branch: 'main' });
                case '/api/v4/projects/org%2Frepo/repository/branches/main':
                    return Response.json({ name: 'main', commit: { id: 'a'.repeat(40) } });
                case '/api/v4/projects/org%2Frepo/repository/tree':
                    return Response.json([{ type: 'blob', path: 'index.js', name: 'index.js' }]);
                case '/api/v4/projects/org%2Frepo/repository/files/index.js':
                    return Response.json({ content: 'Y29uc29sZS5sb2coMSk7' });
                case '/api/graphql':
                    return Response.json({ data: { namespace: { workItem: {
                        workItemType: { name: 'Epic' },
                        title: 'Old epic',
                        features: { description: { description: 'Unrelated requirements.' } },
                    } } } });
            }
        }
        unexpected.push(url.href);
        return new Response(null, { status: 404 });
    });
    t.after(() => assert.deepEqual(unexpected, [], 'Unexpected fixture requests'));

    await import('../../js/workbench.js');
    for (const [id, value] of Object.entries({
        'workspace-source': 'gitlab',
        'git-url': 'https://gitlab.example',
        'git-project': 'org/repo',
        'git-token': 'fake-audit-token',
        'llm-url': 'https://llm.example/v1',
        'llm-model': 'fixture',
    })) get(id).value = value;
    await get('connect-form').dispatch('submit');

    return {
        get,
        nodes,
        async includeSource() {
            assert.equal(get('connect-error').textContent, '');
            const source = [...descendants(get('file-list'))].find((node) => node.textContent === 'index.js');
            assert.ok(source, 'The fixture source must be listed');
            await source.click();
            assert.equal(get('include-file').disabled, false, get('status').textContent);
            await get('include-file').click();
        },
        async draft(requirements) {
            const field = get('requirements');
            field.value = requirements;
            await field.dispatch('input');
            await field.dispatch('change');
            await get('epic-form').dispatch('submit');
            const card = get('drafts').children[0];
            assert.ok(card, get('status').textContent);
            return [...descendants(card)];
        },
    };
}

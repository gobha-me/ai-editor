import { ConnectionError, createConnection, normalizeBaseUrl } from './connection-client.js';
import { mountGitConnection } from './git-connection-ui.mjs';

// Presets populate a field. Only the two explicit network actions use these destinations.
const presets = {
    ollama: { scheme: 'http:', host: 'localhost:11434', path: '/v1' },
    openrouter: { scheme: 'https:', host: 'openrouter.ai', path: '/api/v1' },
    venice: { scheme: 'https:', host: 'api.venice.ai', path: '/api/v1' },
};

const launcher = document.querySelector('.settings-toggle');
const dialog = document.getElementById('settings');
const closeSettings = document.getElementById('close-settings');
const settingsTabs = [...dialog.querySelectorAll('[role="tab"]')];
const settingsPanels = settingsTabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
const preset = document.getElementById('provider-preset');
const base = document.getElementById('connection-base-url');
const key = document.getElementById('connection-key');
const model = document.getElementById('connection-model');
const list = document.getElementById('listed-models');
const listField = document.getElementById('model-list');
const context = document.getElementById('context-limit');
const reserve = document.getElementById('reply-reserve');
const fetchModels = document.getElementById('fetch-models');
const testConnection = document.getElementById('test-connection');
const cancel = document.getElementById('cancel-connection');
const status = document.getElementById('connection-status');
const defaults = { context: context.valueAsNumber, reserve: reserve.valueAsNumber };
const limitsByModel = new Map();

let keyEndpoint;
let active;

function presetBase() {
    const choice = presets[preset.value];
    return choice ? choice.scheme + '//' + choice.host + choice.path : '';
}

function announce(text, kind = '') {
    status.textContent = text;
    status.dataset.kind = kind;
}

function revealStatus(element = status) {
    if (!element.getClientRects().length) return;
    const bounds = element.getBoundingClientRect();
    const top = dialog.getBoundingClientRect().top + dialog.clientTop;
    const bottom = top + dialog.clientHeight;
    if (bounds.top < top) dialog.scrollTop += Math.floor(bounds.top - top);
    else if (bounds.bottom > bottom) dialog.scrollTop += Math.ceil(bounds.bottom - bottom);
}

function modelKey() {
    const id = model.value.trim();
    if (!id) return null;
    try {
        return JSON.stringify([normalizeBaseUrl(base.value), id]);
    } catch {
        return null;
    }
}

function showLimits() {
    const limits = limitsByModel.get(modelKey()) ?? defaults;
    context.value = limits.context;
    reserve.value = limits.reserve;
}

function setRequestControls(running) {
    for (const button of [fetchModels, testConnection]) {
        if (running) button.setAttribute('aria-disabled', 'true');
        else button.removeAttribute('aria-disabled');
    }
    cancel.hidden = !running;
}

function finishRequest(request) {
    if (active !== request) return false;
    const restoreFocus = cancel === document.activeElement && dialog.open;
    active = undefined;
    setRequestControls(false);
    if (restoreFocus) request.button.focus({ preventScroll: true });
    return true;
}

function stopRequest() {
    const request = active;
    if (!request) return false;
    finishRequest(request);
    request.controller.abort();
    return true;
}

function clearKey() {
    key.value = '';
    keyEndpoint = undefined;
}

function showModelList(ids) {
    list.replaceChildren();
    if (ids.length) list.append(new Option('Choose a model', ''));
    for (const id of ids) list.append(new Option(id, id));
    list.value = ids.includes(model.value.trim()) ? model.value.trim() : '';
    listField.hidden = !ids.length;
}

function endpointChanged() {
    const hadKey = Boolean(key.value);
    const interrupted = stopRequest();
    clearKey();
    showModelList([]);
    showLimits();
    if (hadKey) announce('Endpoint changed. The API key was cleared. Enter a key for this endpoint if needed.');
    else announce(interrupted ? 'Endpoint changed. Request cancelled.' : '');
}

function modelChanged() {
    const interrupted = stopRequest();
    list.value = model.value.trim();
    if (list.selectedIndex < 0) list.value = '';
    showLimits();
    announce(interrupted ? 'Model changed. Request cancelled.' : '');
}

function saveLimits() {
    const id = modelKey();
    if (!id) {
        announce('Enter a valid base URL and model ID before saving model limits.', 'error');
        return;
    }
    const tokens = context.valueAsNumber;
    const replyTokens = reserve.valueAsNumber;
    if (!Number.isSafeInteger(tokens) || tokens < 2 || !Number.isSafeInteger(replyTokens) || replyTokens < 1) {
        announce('Enter whole token counts. The context limit must be at least 2 and the reserved reply room at least 1.', 'error');
        return;
    }
    if (replyTokens >= tokens) {
        announce('Reserved reply room must be smaller than the context limit.', 'error');
        return;
    }
    stopRequest();
    limitsByModel.set(id, { context: tokens, reserve: replyTokens });
    announce('Model limits saved for this tab.', 'success');
}

async function runRequest(button) {
    if (active) return;
    const listing = button === fetchModels;
    const id = model.value.trim();
    if (!listing && !id) {
        announce('Enter a model ID before testing the connection.', 'error');
        model.focus();
        return;
    }
    if (key.value && keyEndpoint !== base.value) {
        clearKey();
        announce('Enter the API key again for this base URL.', 'error');
        key.focus();
        return;
    }

    const controller = new AbortController();
    const request = { controller, button };
    active = request;
    setRequestControls(true);
    if (listing) showModelList([]);
    announce(listing ? 'Fetching models…' : 'Testing connection…');

    try {
        const connection = createConnection({ baseUrl: base.value, apiKey: key.value, preset: preset.value });
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        if (listing) {
            const ids = await connection.listModels({ signal });
            if (active !== request || !dialog.open) return;
            showModelList(ids);
            announce(ids.length ? 'Model list loaded. Choose a listed model or type a model ID.'
                : 'No models were listed. Type a model ID.', 'success');
        } else {
            const start = performance.now();
            const { reserve } = limitsByModel.get(modelKey()) ?? defaults;
            const stream = connection.streamChat({
                model: id,
                messages: [{ role: 'user', content: 'Reply with OK.' }],
                maxTokens: Math.min(8, reserve),
                signal,
            });
            // Consume the complete probe without putting provider output in the interface.
            for await (const _ of stream) { /* Wait for the final stream event. */ }
            if (active !== request || !dialog.open) return;
            const latency = Math.round(performance.now() - start);
            announce('Connected to ' + id + ' (' + latency + ' ms).', 'success');
        }
    } catch (error) {
        if (active !== request || !dialog.open) return;
        // Only this client’s fixed, actionable messages can reach the screen.
        announce(error instanceof ConnectionError ? error.message : 'The request failed. Check the endpoint and try again.', 'error');
    } finally {
        if (finishRequest(request) && dialog.open) revealStatus();
    }
}

const git = mountGitConnection(dialog, revealStatus);

function selectSettingsTab(index) {
    settingsTabs.forEach((tab, current) => {
        const selected = current === index;
        tab.setAttribute('aria-selected', selected);
        tab.tabIndex = selected ? 0 : -1;
        settingsPanels[current].hidden = !selected;
    });
    if (index === 0) git.deactivate();
    dialog.scrollTop = 0;
}

settingsTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectSettingsTab(index));
    tab.addEventListener('keydown', event => {
        const indexes = {
            ArrowLeft: (index + settingsTabs.length - 1) % settingsTabs.length,
            ArrowRight: (index + 1) % settingsTabs.length,
            Home: 0,
            End: settingsTabs.length - 1,
        };
        if (!Object.hasOwn(indexes, event.key)) return;
        event.preventDefault();
        const next = indexes[event.key];
        selectSettingsTab(next);
        settingsTabs[next].focus();
    });
});

launcher.addEventListener('click', () => dialog.showModal());
closeSettings.addEventListener('click', () => {
    git.reset();
    dialog.close();
});
dialog.addEventListener('cancel', () => git.reset());
dialog.addEventListener('close', () => {
    if (stopRequest()) announce('Request cancelled.');
    git.reset();
    selectSettingsTab(0);
    launcher.focus();
});
preset.addEventListener('change', () => {
    base.value = presetBase();
    endpointChanged();
});
base.addEventListener('input', endpointChanged);
key.addEventListener('input', () => {
    const interrupted = stopRequest();
    keyEndpoint = base.value;
    if (!listField.hidden) showModelList([]);
    announce(interrupted ? 'API key changed. Request cancelled.' : '');
});
model.addEventListener('input', modelChanged);
list.addEventListener('change', () => {
    if (list.value) model.value = list.value;
    modelChanged();
});
document.getElementById('save-model-limits').addEventListener('click', saveLimits);
fetchModels.addEventListener('click', () => runRequest(fetchModels));
testConnection.addEventListener('click', () => runRequest(testConnection));
cancel.addEventListener('click', () => {
    if (stopRequest()) announce('Request cancelled.');
});
window.addEventListener('pagehide', () => {
    if (stopRequest()) announce('Request cancelled.');
    clearKey();
    git.reset();
});

base.value = presetBase();

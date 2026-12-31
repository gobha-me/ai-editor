import { previewGitConnection, testGitConnection } from './git-connection.mjs';

export function mountGitConnection(dialog, revealStatus) {
    const form = dialog.querySelector('#git-connection-form');
    const provider = form.querySelector('#git-provider');
    const base = form.querySelector('#git-base-url');
    const token = form.querySelector('#git-token');
    const test = form.querySelector('#test-git-connection');
    const approval = form.querySelector('#git-approval');
    const destination = form.querySelector('#git-destination');
    const approve = form.querySelector('#approve-git-connection');
    const cancel = form.querySelector('#cancel-git-connection');
    const status = form.querySelector('#git-connection-status');
    const routePolicy = {
        appOrigin: location.origin,
        routePrefix: document.querySelector('meta[name="git-connection-route-prefix"]')?.content || undefined,
    };
    let pendingApproval;
    let active;

    function readDraft() {
        return { provider: provider.value, url: base.value, token: token.value };
    }

    function announce(text, kind = '') {
        status.textContent = text;
        status.dataset.kind = kind;
    }

    function clearApproval() {
        pendingApproval = undefined;
        if (approve === document.activeElement) test.focus({ preventScroll: true });
        approval.hidden = true;
        destination.textContent = '';
    }

    function finishRequest(controller) {
        if (active !== controller) return false;
        active = undefined;
        test.removeAttribute('aria-disabled');
        if (cancel === document.activeElement) test.focus({ preventScroll: true });
        cancel.hidden = true;
        return true;
    }

    function stopRequest() {
        const controller = active;
        if (!controller) return false;
        finishRequest(controller);
        controller.abort();
        return true;
    }

    function deactivate() {
        stopRequest();
        clearApproval();
        announce('');
    }

    function draftEdited() {
        const interrupted = stopRequest();
        const wasAwaitingApproval = Boolean(pendingApproval);
        clearApproval();
        if (interrupted) announce('Draft changed. Connection check cancelled.');
        else if (wasAwaitingApproval) announce('Draft changed. Review the destination again.');
        else announce('');
    }

    provider.addEventListener('change', draftEdited);
    base.addEventListener('input', draftEdited);
    token.addEventListener('input', draftEdited);

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (active || !dialog.open) return;
        clearApproval();
        const preview = previewGitConnection(readDraft(), routePolicy);
        if (!preview.ok) {
            announce(preview.error, 'error');
        } else {
            pendingApproval = preview;
            destination.textContent = `${provider.selectedOptions[0].textContent} · ${preview.baseUrl}`;
            approval.hidden = false;
            announce('Approve this destination to send the token for one read-only identity check.');
        }
        revealStatus(status);
    });

    approve.addEventListener('click', async () => {
        const approved = pendingApproval;
        if (!approved || active || !dialog.open) return;
        clearApproval();
        const draft = readDraft();
        const current = previewGitConnection(draft, routePolicy);
        if (!current.ok || current.provider !== approved.provider || current.baseUrl !== approved.baseUrl) {
            announce('Draft changed. Review the destination again.', 'error');
            revealStatus(status);
            return;
        }

        const controller = new AbortController();
        active = controller;
        test.setAttribute('aria-disabled', 'true');
        cancel.hidden = false;
        announce('Testing Git connection…');
        revealStatus(status);

        const result = await testGitConnection({ provider: approved.provider, url: approved.baseUrl, token: draft.token }, {
            approvedOrigin: approved.origin,
            routePrefix: approved.routePrefix,
            signal: controller.signal,
        });
        if (!finishRequest(controller) || !dialog.open) return;
        if (result.ok) announce('Git connection verified.', 'success');
        else announce(result.error, 'error');
        revealStatus(status);
    });

    cancel.addEventListener('click', () => {
        if (stopRequest()) announce('Connection check cancelled.');
    });

    return {
        deactivate,
        reset() {
            deactivate();
            form.reset();
        },
    };
}

import { previewGitConnection } from './git-connection.mjs';
import { createGiteaAdapter } from './git-gitea.mjs';
import { createGitHubAdapter } from './git-github.mjs';
import { createGitLabAdapter } from './git-gitlab.mjs';
import { createGitWorkspaceChooser } from './workspace-git.mjs';

const providers = {
    github: { name: 'GitHub', item: 'repository', items: 'repositories', createAdapter: createGitHubAdapter },
    gitlab: { name: 'GitLab', item: 'project', items: 'projects', createAdapter: createGitLabAdapter },
    gitea: { name: 'Gitea', item: 'repository', items: 'repositories', createAdapter: createGiteaAdapter },
};

export function mountGitWorkspace(dialog, { canReplaceWorkspace, showWorkspace }) {
    const byId = id => dialog.querySelector('#' + id);
    const panel = byId('git-workspace');
    const form = byId('git-workspace-connection');
    const base = byId('git-workspace-base');
    const baseLabel = byId('git-workspace-base-label');
    const token = byId('git-workspace-token');
    const review = byId('review-git-workspace');
    const approval = byId('git-workspace-approval');
    const destination = byId('git-workspace-destination');
    const approve = byId('approve-git-workspace');
    const selection = byId('git-workspace-selection');
    const repository = byId('git-workspace-repository');
    const repositoryLabel = byId('git-workspace-repository-label');
    const branch = byId('git-workspace-branch');
    const refreshRepos = byId('refresh-git-repositories');
    const refreshBranches = byId('refresh-git-branches');
    const open = byId('open-git-repository');
    const status = byId('workspace-dialog-status');
    const routePolicy = {
        appOrigin: location.origin,
        routePrefix: document.querySelector('meta[name="git-connection-route-prefix"]')?.content || undefined,
    };
    let provider;
    let approved;
    let chooser;
    let pending;
    let repositories = [];
    let branches = [];

    function announce(message) {
        status.textContent = message;
    }

    function readDraft() {
        return { provider, url: base.value, token: token.value };
    }

    function clearApproval() {
        approved = undefined;
        if (document.activeElement === approve) review.focus();
        approval.hidden = true;
        destination.textContent = '';
    }

    function setOptions(select, placeholder, labels, fallback) {
        if (!labels.length && document.activeElement === select) fallback.focus();
        select.replaceChildren(new Option(placeholder, ''), ...labels.map(label => new Option(label)));
        select.disabled = !labels.length;
    }

    function setBranches(items) {
        branches = items;
        setOptions(branch, 'Choose a branch', items.map(item => item.name),
            repository.value ? refreshBranches : refreshRepos);
        if (!repository.value && document.activeElement === refreshBranches) refreshRepos.focus();
        refreshBranches.disabled = !repository.value;
        open.setAttribute('aria-disabled', 'true');
    }

    function setRepositories(items) {
        repositories = items;
        setOptions(repository, 'Choose a ' + providers[provider].item, items.map(item => item.fullName), refreshRepos);
        setBranches([]);
    }

    function reset() {
        if (panel.hidden) return;
        const toggle = byId('pick-' + provider);
        if (dialog.open && panel.contains(document.activeElement)) toggle.focus();
        pending = undefined;
        chooser?.cancel();
        chooser = undefined;
        panel.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        clearApproval();
        form.reset();
        form.hidden = false;
        selection.hidden = true;
        setRepositories([]);
        provider = undefined;
        announce('');
    }

    async function run(message, read, apply) {
        const request = {};
        pending = request;
        announce(message);
        const result = await read();
        if (pending !== request || !dialog.open) return;
        pending = undefined;
        apply(result);
    }

    function listRepositories() {
        const { name, item, items } = providers[provider];
        setRepositories([]);
        return run(`Loading ${name} ${items}…`, () => chooser.listRepositories(), result => {
            if (!result.ok) return announce(result.error);
            setRepositories(result.repositories);
            announce(repositories.length ? `Choose a ${item}.` : `No ${name} ${items} available.`);
        });
    }

    function listBranches(read) {
        const { name, item } = providers[provider];
        setBranches([]);
        return run(`Loading ${name} branches…`, read, result => {
            if (!result.ok) return announce(result.error);
            setBranches(result.branches);
            announce(branches.length ? 'Choose a branch.' : `No branches in this ${item}.`);
        });
    }

    for (const [key, { name, item, items }] of Object.entries(providers)) {
        const toggle = byId('pick-' + key);
        toggle.addEventListener('click', () => {
            if (!dialog.open || toggle.getAttribute('aria-disabled') === 'true') return;
            const collapse = key === provider;
            reset();
            if (collapse) {
                toggle.focus();
                return;
            }
            provider = key;
            baseLabel.textContent = name + ' base URL';
            repositoryLabel.textContent = item[0].toUpperCase() + item.slice(1);
            approve.textContent = 'Approve and list ' + items;
            refreshRepos.textContent = 'Refresh ' + items;
            open.textContent = 'Open ' + item;
            announce('');
            panel.hidden = false;
            toggle.setAttribute('aria-expanded', 'true');
            base.focus();
        });
    }
    form.addEventListener('input', () => {
        clearApproval();
        announce('');
    });
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!dialog.open || panel.hidden || form.hidden) return;
        clearApproval();
        const preview = previewGitConnection(readDraft(), routePolicy);
        if (!preview.ok) return announce(preview.error);
        approved = preview;
        destination.textContent = preview.baseUrl;
        approval.hidden = false;
        const { name, items } = providers[provider];
        announce(`Approve this destination to list read-only ${name} ${items}.`);
    });
    approve.addEventListener('click', () => {
        if (!approved || !dialog.open) return;
        const draft = readDraft();
        const preview = previewGitConnection(draft, routePolicy);
        const previous = approved;
        clearApproval();
        if (!preview.ok || preview.baseUrl !== previous.baseUrl) {
            return announce('Draft changed. Review the destination again.');
        }
        const adapter = providers[provider].createAdapter({ ...draft, url: previous.baseUrl }, {
            approvedOrigin: previous.origin,
            routePrefix: previous.routePrefix,
            fetcher: window.fetch.bind(window),
        });
        if (!adapter.ok) return announce(adapter.error);
        chooser = createGitWorkspaceChooser(provider, adapter, {
            canReplaceWorkspace: () => dialog.open && canReplaceWorkspace(),
            showWorkspace,
        });
        form.reset();
        selection.hidden = false;
        refreshRepos.focus();
        form.hidden = true;
        listRepositories();
    });
    refreshRepos.addEventListener('click', () => listRepositories());
    repository.addEventListener('change', () => {
        const selected = repositories[repository.selectedIndex - 1];
        if (selected) {
            listBranches(() => chooser.selectRepository(selected));
        } else {
            pending = undefined;
            chooser.cancel();
            setBranches([]);
            announce(`Choose a ${providers[provider].item}.`);
        }
    });
    refreshBranches.addEventListener('click', () => listBranches(() => chooser.refreshBranches()));
    branch.addEventListener('change', () => open.setAttribute('aria-disabled', !branch.value));
    open.addEventListener('click', () => {
        if (open.getAttribute('aria-disabled') === 'true') return;
        const selected = branches[branch.selectedIndex - 1];
        open.setAttribute('aria-disabled', 'true');
        if (document.activeElement === branch) open.focus();
        branch.disabled = true;
        run(`Opening ${providers[provider].name} workspace…`, () => chooser.open(selected), result => {
            branch.disabled = false;
            open.removeAttribute('aria-disabled');
            if (!result.ok) announce(result.code === 'cancelled' ? 'Current workspace kept.' : result.error);
        });
    });

    return reset;
}

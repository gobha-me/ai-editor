import { gitFailure } from './git-connection.mjs';
import { Workspace } from './workspace.mjs';

function cancelled() {
    return { ok: false, code: 'cancelled', error: 'Git workspace selection cancelled.' };
}

function createWorkspace(adapter, pin, entries) {
    const workspace = new Workspace(pin.owner + '/' + pin.repo, pin.provider);
    workspace.revision = pin;
    for (const { path, type, size } of entries) {
        if (type === 'dir') {
            workspace.add(path, 'directory');
        } else if (type === 'file') {
            workspace.addEntry({
                path, kind: 'file', size,
                async read(options) {
                    const result = await adapter.readFile(pin, path, options);
                    if (!result.ok) throw new Error(result.error);
                    return new Blob([result.file.bytes]);
                },
            });
        } else if (type === 'symlink' || type === 'submodule') {
            workspace.addEntry({ path, kind: type });
        } else {
            throw new Error('Unsupported Git tree entry.');
        }
    }
    return workspace;
}

/**
 * Stage selection with an approved adapter supplied by the caller.
 * A new listing invalidates the choices it is replacing as soon as it starts.
 * The workspace callbacks are synchronous so the replacement decision and activation stay together.
 */
export function createGitWorkspaceChooser(provider, adapter, { canReplaceWorkspace, showWorkspace }) {
    let repositories = new Set();
    let branches = new Set();
    let repository;
    let active;

    function setActive(controller) {
        const previous = active;
        active = controller;
        previous?.abort();
    }

    async function request(read, apply) {
        const controller = new AbortController();
        setActive(controller);
        const { signal } = controller;
        if (signal.aborted) return cancelled();

        let onAbort;
        const aborted = new Promise(resolve => {
            onAbort = () => resolve(cancelled());
            signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
            let result;
            try {
                result = await Promise.race([aborted, read(signal)]);
            } catch {
                result = gitFailure('network');
            }
            if (signal.aborted) return cancelled();
            return result.ok ? apply(result, signal) : result;
        } finally {
            signal.removeEventListener('abort', onAbort);
            if (active === controller) active = undefined;
        }
    }

    function refreshBranches() {
        if (!repository) return gitFailure('repository');
        const selected = repository;
        branches.clear();
        return request(signal => provider === 'github'
            ? adapter.listBranches(selected.owner, selected.name, { signal })
            : adapter.listBranches(selected, { signal }), result => {
            branches = new Set(result.branches);
            return result;
        });
    }

    return {
        listRepositories() {
            repositories.clear();
            repository = undefined;
            branches.clear();
            return request(signal => adapter.listRepos({ signal }), result => {
                repositories = new Set(result.repositories);
                return result;
            });
        },
        selectRepository(selected) {
            if (!repositories.has(selected)) return gitFailure('repository');
            repository = selected;
            return refreshBranches();
        },
        refreshBranches,
        open(branch) {
            if (!branches.has(branch)) return gitFailure('branch');
            return request(async signal => {
                const pinned = adapter.pinBranch(branch);
                if (!pinned.ok) return pinned;
                const result = await adapter.listTree(pinned.pin, { signal });
                return result.ok ? { ...result, pin: pinned.pin } : result;
            }, ({ pin, entries }, signal) => {
                let workspace;
                try {
                    workspace = createWorkspace(adapter, pin, entries);
                } catch {
                    return gitFailure('tree', provider);
                }
                if (!canReplaceWorkspace() || signal.aborted) return cancelled();
                showWorkspace(workspace);
                return { ok: true, workspace };
            });
        },
        cancel() {
            setActive(undefined);
        },
    };
}

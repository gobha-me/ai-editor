import { commitSha, createGitReader, gitFailure, hasNextLink, isBranchName, isGitPathSegment } from './git-connection.mjs';
import { limits, validatePath } from './workspace.mjs';

const pageSize = 100;
const pageLimit = 10;
const visibilityLevels = new Set(['private', 'internal', 'public']);
const treeTypes = new Map([
    ['tree:040000', 'dir'],
    ['blob:100644', 'file'],
    ['blob:100755', 'file'],
    ['blob:120000', 'symlink'],
    ['commit:160000', 'submodule'],
]);

function normalizeWebUrl(value, token) {
    const url = typeof value === 'string' && /^https?:\/\//iu.test(value) && URL.parse(value);
    if (!url || url.username || url.password || url.search || url.hash) return null;
    try {
        if ([value, url.href, decodeURIComponent(url.href)].some(text => text.includes(token))) return null;
    } catch {
        return null;
    }
    return url.href;
}

function normalizeRepository(record, token) {
    const { id, path: name, path_with_namespace: fullName, namespace, description, default_branch: defaultBranch,
        visibility, web_url: webUrl } = record ?? {};
    if (!Number.isSafeInteger(id) || id < 1 || String(id).includes(token) || typeof fullName !== 'string' ||
        !(description === null || typeof description === 'string') ||
        !(defaultBranch === null || isBranchName(defaultBranch)) || !visibilityLevels.has(visibility)) return null;

    const parts = fullName.split('/');
    if (parts.length < 2 || parts.at(-1) !== name ||
        !parts.every(part => isGitPathSegment(part) && part === part.trim())) return null;
    const owner = parts.slice(0, -1).join('/');
    if ((namespace?.full_path ?? owner) !== owner ||
        [fullName, encodeURIComponent(fullName), description, defaultBranch].some(value => value?.includes(token))) {
        return null;
    }

    const url = normalizeWebUrl(webUrl, token);
    if (!url) return null;
    return Object.freeze({ id, owner, name, fullName, description, defaultBranch, private: visibility === 'private', url });
}

function normalizeBranch(record, token) {
    const { name, protected: isProtected, commit } = record ?? {};
    const sha = commit?.id;
    if (!isBranchName(name) || typeof isProtected !== 'boolean' || typeof sha !== 'string' ||
        !commitSha.test(sha) || name.includes(token) || sha.includes(token)) return null;
    return Object.freeze({ name, protected: isProtected, sha });
}

function filePathParts(path, token) {
    if (typeof path !== 'string' || path.includes(token)) return null;
    try {
        const parts = validatePath(path);
        if (parts.every(isGitPathSegment) && !parts.map(encodeURIComponent).join('/').includes(token)) return parts;
    } catch {
        // Workspace path validation throws for unsupported paths.
    }
    return null;
}

function normalizeTreeEntry(record, token) {
    const { id: sha, name, path, type, mode } = record ?? {};
    const parts = filePathParts(path, token);
    if (!parts || name !== parts.at(-1) || typeof sha !== 'string' || !commitSha.test(sha) || sha.includes(token) ||
        typeof type !== 'string' || typeof mode !== 'string') return null;
    const kind = treeTypes.get(type + ':' + mode);
    if (!kind) return null;
    // GitLab's tree entries have object IDs but omit file sizes.
    return Object.freeze(kind === 'dir' ? { name, path, type: kind, sha, size: 0 } : { name, path, type: kind, sha });
}

async function list(reader, segments, parameters, invalidCode, normalizeItem, { signal, timeoutMs }, unavailableCodes) {
    const items = [];
    const names = new Set();
    const ids = new Set();
    for (let page = 1; page <= pageLimit; page++) {
        const result = await reader.getJson(segments, {
            query: { ...parameters, per_page: pageSize, page }, signal, timeoutMs, invalidCode, unavailableCodes,
            normalize(payload, headers) {
                if (!Array.isArray(payload) || payload.length > pageSize) return gitFailure(invalidCode, 'gitlab');
                const nextPage = headers.get('X-Next-Page');
                if (nextPage && nextPage !== String(page + 1)) return gitFailure(invalidCode, 'gitlab');
                const next = nextPage === null
                    ? payload.length === pageSize || hasNextLink(headers.get('Link') ?? '')
                    : nextPage !== '';
                return { ok: true, records: payload, next };
            },
        });
        if (!result.ok) return result;
        if (signal?.aborted) return gitFailure('cancelled');
        for (const record of result.records) {
            const item = normalizeItem(record);
            const name = item?.path ?? item?.fullName ?? item?.name;
            if (!item || names.has(name) || ids.has(item.id)) return gitFailure(invalidCode, 'gitlab');
            names.add(name);
            if (item.id !== undefined) ids.add(item.id);
            items.push(item);
        }
        if (!result.next) return { ok: true, items };
    }
    return gitFailure('pagination');
}

/** List GitLab projects and branches and read pinned workspaces through an approved, injected transport. */
export function createGitLabAdapter(draft, { approvedOrigin, routePrefix, fetcher } = {}) {
    if (draft?.provider !== 'gitlab') return gitFailure('gitlab-provider');
    if (typeof fetcher !== 'function') return gitFailure('transport');
    const reader = createGitReader(draft, { approvedOrigin, routePrefix, fetcher });
    if (!reader.ok) return reader;
    const { token } = draft;
    const repositories = new WeakSet();
    const pins = new WeakMap();
    const trees = new WeakMap();

    return {
        ok: true,
        async listRepos(options = {}) {
            const result = await list(reader, ['projects'], { membership: true, order_by: 'last_activity_at' },
                'repositories', record => normalizeRepository(record, token), options);
            if (!result.ok) return result;
            for (const repository of result.items) repositories.add(repository);
            return { ok: true, repositories: result.items };
        },
        async listBranches(repository, options = {}) {
            if (!repositories.has(repository)) return gitFailure('repository');
            const { id, owner, name } = repository;
            const result = await list(reader, ['projects', String(id), 'repository', 'branches'], {},
                'branches', record => normalizeBranch(record, token), options);
            if (!result.ok) return result;
            for (const branch of result.items) {
                const pin = Object.freeze({
                    provider: 'gitlab', projectId: id, owner, repo: name, branch: branch.name, sha: branch.sha,
                });
                pins.set(branch, pin);
                trees.set(pin, null);
            }
            return { ok: true, branches: result.items };
        },
        pinBranch(branch) {
            const pin = pins.get(branch);
            return pin ? { ok: true, pin } : gitFailure('branch');
        },
        async listTree(pin, { signal, timeoutMs } = {}) {
            if (!trees.has(pin)) return gitFailure('pin');
            const { projectId, sha } = pin;
            const result = await list(reader, ['projects', String(projectId), 'repository', 'tree'],
                { ref: sha, recursive: true }, 'tree', record => normalizeTreeEntry(record, token),
                { signal, timeoutMs }, { 404: 'tree-missing', default: 'tree-unavailable' });
            if (!result.ok) return result;
            if (signal?.aborted) return gitFailure('cancelled');
            if (result.items.length > limits.entries) return gitFailure('tree-limit', 'gitlab');

            const tree = new Map(result.items.map(entry => [entry.path, entry]));
            for (const path of tree.keys()) {
                const separator = path.lastIndexOf('/');
                if (separator !== -1 && tree.get(path.slice(0, separator))?.type !== 'dir') {
                    return gitFailure('tree', 'gitlab');
                }
            }
            trees.set(pin, tree);
            return { ok: true, entries: result.items.filter(({ type }) => type === 'file' || type === 'dir') };
        },
        async readFile(pin, path, { signal, timeoutMs } = {}) {
            if (!trees.has(pin)) return gitFailure('pin');
            if (!filePathParts(path, token)) return gitFailure('path');
            const tree = trees.get(pin);
            if (!tree) return gitFailure('tree-required');
            const entry = tree.get(path);
            if (!entry) return gitFailure('file-missing');
            if (entry.type !== 'file') return gitFailure('unsupported-entry', 'gitlab');

            const result = await reader.getBytes(['projects', String(pin.projectId), 'repository', 'blobs', entry.sha, 'raw'], {
                signal, timeoutMs, maxBytes: limits.fileBytes,
                unavailableCodes: { 404: 'file-missing', default: 'file-unavailable' },
            });
            if (!result.ok) return result;
            const { bytes } = result;
            return { ok: true, file: { ...entry, size: bytes.byteLength, bytes } };
        },
    };
}

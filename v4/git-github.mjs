import { commitSha, createGitReader, gitFailure, hasNextLink, isBranchName } from './git-connection.mjs';
import { decodeFileBytes, filePathParts, isRepository, normalizeRepository } from './git-workspace-data.mjs';
import { limits } from './workspace.mjs';

const pageSize = 100;
const pageLimit = 10;
const contentsLimit = 1024 * 1024;
const treeTypes = new Map([
    ['tree:040000', 'dir'],
    ['blob:100644', 'file'],
    ['blob:100755', 'file'],
    ['blob:120000', 'symlink'],
    ['commit:160000', 'submodule'],
]);

function normalizeBranch(record, token) {
    const { name, protected: isProtected, commit } = record ?? {};
    const sha = commit?.sha;
    if (!isBranchName(name) || typeof isProtected !== 'boolean' || typeof sha !== 'string' ||
        !commitSha.test(sha) || name.includes(token) || sha.includes(token)) return null;
    return Object.freeze({ name, protected: isProtected, sha });
}

function normalizeTree(payload, token) {
    const { sha, tree, truncated } = payload ?? {};
    if (typeof sha !== 'string' || !commitSha.test(sha) || !Array.isArray(tree) || typeof truncated !== 'boolean') {
        return gitFailure('tree');
    }
    // A partial tree cannot establish whether paths are missing or point to regular files.
    if (truncated) return gitFailure('tree-truncated');
    if (tree.length > limits.entries) return gitFailure('tree-limit');

    const entries = new Map();
    for (const record of tree) {
        const { path, sha, mode, type, size } = record ?? {};
        const parts = filePathParts(path, token);
        if (!parts || entries.has(path) || typeof sha !== 'string' || !commitSha.test(sha) || sha.includes(token) ||
            typeof type !== 'string' || typeof mode !== 'string') return gitFailure('tree');

        const kind = treeTypes.get(type + ':' + mode);
        if (!kind) return gitFailure('unsupported-entry');
        if (type === 'blob' && (!Number.isSafeInteger(size) || size < 0)) return gitFailure('tree');
        entries.set(path, Object.freeze({ name: parts.at(-1), path, type: kind, sha, size: type === 'blob' ? size : 0 }));
    }
    for (const path of entries.keys()) {
        const separator = path.lastIndexOf('/');
        if (separator !== -1 && entries.get(path.slice(0, separator))?.type !== 'dir') return gitFailure('tree');
    }
    return { ok: true, entries };
}

function normalizeFile(payload, entry) {
    if (!payload || typeof payload !== 'object') return gitFailure('file');
    if (Array.isArray(payload) || ['dir', 'symlink', 'submodule'].includes(payload.type) ||
        Object.hasOwn(payload, 'submodule_git_url') || Object.hasOwn(payload, 'target')) {
        return gitFailure('unsupported-entry');
    }
    const { name, path, type, sha, size, encoding, content } = payload;
    if (type !== 'file' || name !== entry.name || path !== entry.path || sha !== entry.sha || size !== entry.size) {
        return gitFailure('file');
    }
    if (encoding !== 'base64') return gitFailure('unsupported-encoding');
    const bytes = decodeFileBytes(content, size);
    return bytes ? { ok: true, file: { ...entry, bytes } } : gitFailure('file');
}

async function list(reader, segments, parameters, invalidCode, normalizeItem, { signal, timeoutMs }) {
    const items = [];
    const names = new Set();
    for (let page = 1; page <= pageLimit; page++) {
        const result = await reader.getJson(segments, {
            query: { ...parameters, per_page: pageSize, page }, signal, timeoutMs, invalidCode,
            normalize(payload, headers) {
                if (!Array.isArray(payload) || payload.length > pageSize) return gitFailure(invalidCode);
                for (const record of payload) {
                    const item = normalizeItem(record);
                    const name = item?.fullName ?? item?.name;
                    if (!item || names.has(name)) return gitFailure(invalidCode);
                    names.add(name);
                    items.push(item);
                }
                // A next relation indicates more results. Build the request from the approved base.
                const next = hasNextLink(headers?.get('Link') ?? '');
                return { ok: true, next };
            },
        });
        if (!result.ok) return result;
        if (!result.next) return { ok: true, items };
    }
    return gitFailure('pagination');
}

/**
 * Create a read-only GitHub adapter for an explicitly approved base and injected transport.
 * Keep the returned branch record to obtain its pin, then list that pin's tree before reading files.
 */
export function createGitHubAdapter(draft, { approvedOrigin, routePrefix, fetcher } = {}) {
    if (draft?.provider !== 'github') return gitFailure('github-provider');
    if (typeof fetcher !== 'function') return gitFailure('transport');
    const reader = createGitReader(draft, { approvedOrigin, routePrefix, fetcher });
    if (!reader.ok) return reader;
    const { token } = draft;
    const pins = new WeakMap();
    const trees = new WeakMap();

    return {
        ok: true,
        async listRepos(options = {}) {
            const result = await list(reader, ['user', 'repos'], { sort: 'pushed', type: 'all' },
                'repositories', record => normalizeRepository(record, token), options);
            return result.ok ? { ok: true, repositories: result.items } : result;
        },
        async listBranches(owner, repo, options = {}) {
            if (!isRepository(owner, repo, token)) return gitFailure('repository');
            const result = await list(reader, ['repos', owner, repo, 'branches'], {},
                'branches', record => normalizeBranch(record, token), options);
            if (!result.ok) return result;
            for (const branch of result.items) {
                const pin = Object.freeze({ provider: 'github', owner, repo, branch: branch.name, sha: branch.sha });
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
            const { owner, repo, sha } = pin;
            const result = await reader.getJson(['repos', owner, repo, 'git', 'trees', sha], {
                query: { recursive: 1 }, signal, timeoutMs, invalidCode: 'tree',
                unavailableCodes: { 404: 'tree-missing', default: 'tree-unavailable' },
                normalize: payload => normalizeTree(payload, token),
            });
            if (!result.ok) return result;
            trees.set(pin, result.entries);
            return { ok: true, entries: [...result.entries.values()] };
        },
        async readFile(pin, path, { signal, timeoutMs } = {}) {
            if (!trees.has(pin)) return gitFailure('pin');
            const parts = filePathParts(path, token);
            if (!parts) return gitFailure('path');
            const tree = trees.get(pin);
            if (!tree) return gitFailure('tree-required');
            const entry = tree.get(path);
            if (!entry) return gitFailure('file-missing');
            // The Contents API can dereference symlinks and report a submodule as a file.
            if (entry.type !== 'file') return gitFailure('unsupported-entry');
            if (entry.size > contentsLimit) return gitFailure('file-limit');

            const { owner, repo, sha } = pin;
            return reader.getJson(['repos', owner, repo, 'contents', ...parts], {
                query: { ref: sha }, signal, timeoutMs, invalidCode: 'file',
                unavailableCodes: { 404: 'file-missing', default: 'file-unavailable' },
                normalize: payload => normalizeFile(payload, entry),
            });
        },
    };
}

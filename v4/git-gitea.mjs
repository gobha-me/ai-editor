import { commitSha, createGitReader, gitFailure, hasNextLink, isBranchName } from './git-connection.mjs';
import { decodeFileBytes, filePathParts, normalizeRepository } from './git-workspace-data.mjs';
import { limits } from './workspace.mjs';

const listingSize = 50;
const treePageSize = 100;
const pageLimit = 20;
const treeTypes = new Map([
    ['tree:040000', 'dir'],
    ['blob:100644', 'file'],
    ['blob:100755', 'file'],
    ['blob:120000', 'symlink'],
    ['commit:160000', 'submodule'],
]);

function failure(code) {
    return gitFailure(code, 'gitea');
}

function normalizeGiteaRepository(record, token) {
    if (record?.default_branch === '') record = { ...record, default_branch: null };
    return normalizeRepository(record, token);
}

function normalizeBranch(record, token) {
    const { name, protected: isProtected, commit } = record ?? {};
    const sha = commit?.id;
    if (!isBranchName(name) || typeof isProtected !== 'boolean' || typeof sha !== 'string' ||
        !commitSha.test(sha) || name.includes(token) || sha.includes(token)) return null;
    return Object.freeze({ name, protected: isProtected, sha });
}

async function list(reader, route, invalidCode, normalizeItem, { signal, timeoutMs }) {
    const items = new Map();
    let expectsMore = false;
    for (let page = 1; page <= pageLimit; page++) {
        const result = await reader.getJson(route, {
            query: { limit: listingSize, page }, signal, timeoutMs, invalidCode,
            normalize(records, headers) {
                if (!Array.isArray(records) || records.length > listingSize) return failure(invalidCode);
                return { ok: true, records, next: hasNextLink(headers.get('Link') ?? '') };
            },
        });
        if (!result.ok) return result;
        if (signal?.aborted) return failure('cancelled');
        // A server may clamp the requested limit or omit pagination headers.
        if (!result.records.length) {
            return expectsMore || result.next ? failure(invalidCode) : { ok: true, items: [...items.values()] };
        }
        expectsMore = result.next;
        for (const record of result.records) {
            const item = normalizeItem(record);
            const name = item?.fullName ?? item?.name;
            if (!item || items.has(name)) return failure(invalidCode);
            items.set(name, item);
        }
    }
    return failure('pagination');
}

function normalizeTreePage(payload, page) {
    const { sha, tree, page: returnedPage, total_count: total, truncated } = payload ?? {};
    if (typeof sha !== 'string' || !commitSha.test(sha) || returnedPage !== page ||
        !Array.isArray(tree) || tree.length > treePageSize || !Number.isSafeInteger(total) || total < 0 ||
        typeof truncated !== 'boolean' || (truncated && tree.length === 0)) return failure('tree');
    return { ok: true, sha, tree, total, truncated };
}

function normalizeTreeEntry(record, token) {
    const { path, sha, mode, type, size } = record ?? {};
    const parts = filePathParts(path, token);
    if (!parts || typeof sha !== 'string' || !commitSha.test(sha) || sha.includes(token) ||
        typeof type !== 'string' || typeof mode !== 'string') return null;
    const kind = treeTypes.get(type + ':' + mode);
    if (!kind || (kind === 'file' && (!Number.isSafeInteger(size) || size < 0))) return null;
    return Object.freeze({ name: parts.at(-1), path, type: kind, sha, size: kind === 'file' ? size : 0 });
}

async function readTree(reader, pin, token, { signal, timeoutMs }) {
    const entries = new Map();
    let firstPage;
    for (let page = 1; page <= pageLimit; page++) {
        const result = await reader.getJson(['repos', pin.owner, pin.repo, 'git', 'trees', pin.sha], {
            query: { recursive: true, per_page: treePageSize, page }, signal, timeoutMs, invalidCode: 'tree',
            unavailableCodes: { 404: 'tree-missing', default: 'tree-unavailable' },
            normalize: payload => normalizeTreePage(payload, page),
        });
        if (!result.ok) return result;
        if (signal?.aborted) return failure('cancelled');
        firstPage ??= result;
        if (result.sha !== firstPage.sha || result.total !== firstPage.total) return failure('tree');
        if (result.total > limits.entries) return failure('tree-limit');
        const count = entries.size + result.tree.length;
        if (count > result.total || (count < result.total) !== result.truncated) return failure('tree');
        for (const record of result.tree) {
            const entry = normalizeTreeEntry(record, token);
            if (!entry || entries.has(entry.path)) return failure('tree');
            entries.set(entry.path, entry);
        }
        if (result.truncated) continue;
        for (const path of entries.keys()) {
            const separator = path.lastIndexOf('/');
            if (separator !== -1 && entries.get(path.slice(0, separator))?.type !== 'dir') return failure('tree');
        }
        return { ok: true, entries };
    }
    return failure('pagination');
}

function normalizeFile(payload, entry) {
    const { name, path, type, sha, size, encoding, content, target, submodule_git_url: submoduleUrl } = payload ?? {};
    if (['dir', 'symlink', 'submodule'].includes(type) || target != null || submoduleUrl != null) {
        return failure('unsupported-entry');
    }
    if (type !== 'file' || name !== entry.name || path !== entry.path || sha !== entry.sha || size !== entry.size) {
        return failure('file');
    }
    if (encoding !== 'base64') return failure('unsupported-encoding');
    const bytes = decodeFileBytes(content, size);
    return bytes ? { ok: true, file: { ...entry, bytes } } : failure('file');
}

/** List Gitea repositories and read workspaces pinned to a branch's listed commit. */
export function createGiteaAdapter(draft, { approvedOrigin, routePrefix, fetcher } = {}) {
    if (draft?.provider !== 'gitea') return failure('gitea-provider');
    if (typeof fetcher !== 'function') return failure('transport');
    const reader = createGitReader(draft, { approvedOrigin, routePrefix, fetcher });
    if (!reader.ok) return reader;
    const { token } = draft;
    const repositories = new WeakSet();
    const pins = new WeakMap();
    const trees = new WeakMap();

    return {
        ok: true,
        async listRepos(options = {}) {
            const result = await list(reader, ['user', 'repos'], 'repositories',
                record => normalizeGiteaRepository(record, token), options);
            if (!result.ok) return result;
            for (const repository of result.items) repositories.add(repository);
            return { ok: true, repositories: result.items };
        },
        async listBranches(repository, options = {}) {
            if (!repositories.has(repository)) return failure('repository');
            const { owner, name: repo } = repository;
            const result = await list(reader, ['repos', owner, repo, 'branches'], 'branches',
                record => normalizeBranch(record, token), options);
            if (!result.ok) return result;
            for (const branch of result.items) {
                const pin = Object.freeze({ provider: 'gitea', owner, repo, branch: branch.name, sha: branch.sha });
                pins.set(branch, pin);
                trees.set(pin, null);
            }
            return { ok: true, branches: result.items };
        },
        pinBranch(branch) {
            const pin = pins.get(branch);
            return pin ? { ok: true, pin } : failure('branch');
        },
        async listTree(pin, options = {}) {
            if (!trees.has(pin)) return failure('pin');
            const result = await readTree(reader, pin, token, options);
            if (!result.ok) return result;
            trees.set(pin, result.entries);
            return { ok: true, entries: [...result.entries.values()] };
        },
        async readFile(pin, path, { signal, timeoutMs } = {}) {
            if (!trees.has(pin)) return failure('pin');
            const parts = filePathParts(path, token);
            if (!parts) return failure('path');
            const tree = trees.get(pin);
            if (!tree) return failure('tree-required');
            const entry = tree.get(path);
            if (!entry) return failure('file-missing');
            if (entry.type !== 'file') return failure('unsupported-entry');
            if (entry.size > limits.fileBytes) return failure('file-limit');

            return reader.getJson(['repos', pin.owner, pin.repo, 'contents', ...parts], {
                query: { ref: pin.sha }, signal, timeoutMs, invalidCode: 'file',
                unavailableCodes: { 404: 'file-missing', default: 'file-unavailable' },
                normalize: payload => normalizeFile(payload, entry),
            });
        },
    };
}

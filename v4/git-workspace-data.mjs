import { isBranchName, isGitPathSegment } from './git-connection.mjs';
import { validatePath } from './workspace.mjs';

export function isRepository(owner, repo, token) {
    const segments = [owner, repo];
    return segments.every(value => isGitPathSegment(value) && value === value.trim()) &&
        ![segments.join('/'), segments.map(encodeURIComponent).join('/')].some(path => path.includes(token));
}

export function normalizeRepository(record, token) {
    const owner = record?.owner?.login;
    const { id, name, full_name: fullName, description, default_branch: defaultBranch, private: isPrivate,
        html_url: htmlUrl } = record ?? {};
    const url = typeof htmlUrl === 'string' && /^https?:\/\//iu.test(htmlUrl) && URL.parse(htmlUrl);
    if (!Number.isSafeInteger(id) || id < 1 || !isRepository(owner, name, token) ||
        fullName !== owner + '/' + name || !(description === null || typeof description === 'string') ||
        !(defaultBranch === null || isBranchName(defaultBranch)) || typeof isPrivate !== 'boolean' ||
        !url || url.username || url.password || url.search || url.hash) return null;
    if ([description, defaultBranch, htmlUrl, url.href].some(value => value?.includes(token))) return null;
    return Object.freeze({ id, owner, name, fullName, description, defaultBranch, private: isPrivate, url: url.href });
}

export function filePathParts(path, token) {
    if (typeof path !== 'string' || path.includes(token)) return null;
    try {
        const parts = validatePath(path);
        if (parts.every(isGitPathSegment) && !parts.map(encodeURIComponent).join('/').includes(token)) return parts;
    } catch {
        // Workspace path validation throws for unsupported paths.
    }
    return null;
}

export function decodeFileBytes(content, size) {
    if (typeof content !== 'string') return null;
    const encoded = content.replace(/[\r\n]/gu, '');
    if (encoded.length !== 4 * Math.ceil(size / 3)) return null;
    try {
        const binary = atob(encoded);
        if (binary.length !== size || btoa(binary) !== encoded) return null;
        return Uint8Array.from(binary, character => character.charCodeAt(0));
    } catch {
        return null;
    }
}

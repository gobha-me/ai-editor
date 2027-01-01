// API routes and authentication conventions from the Classic Git providers.
// The Git readers stay within the standalone v4 bundle.
const providers = new Map([
    ['github', {
        apiSuffix: '/api/v3',
        userField: 'login',
        headers: token => ({
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + token,
            'X-GitHub-Api-Version': '2022-11-28',
        }),
    }],
    ['gitlab', {
        apiSuffix: '/api/v4',
        userField: 'username',
        headers: token => ({ Accept: 'application/json', 'PRIVATE-TOKEN': token }),
    }],
    ['gitea', {
        apiSuffix: '/api/v1',
        userField: 'login',
        headers: token => ({ Accept: 'application/json', Authorization: 'token ' + token }),
    }],
]);

const errors = {
    provider: 'Choose GitHub, GitLab, or Gitea.',
    'base-url': 'Enter a direct HTTP or HTTPS Git base URL.',
    origin: 'The Git endpoint is outside the approved origin or route.',
    token: 'Enter a personal access token without spaces or line breaks.',
    'insecure-token': 'Use HTTPS to send a personal access token.',
    cancelled: 'Connection check cancelled.',
    timeout: 'The Git connection check timed out.',
    network: 'The browser could not reach the Git endpoint. Check the network and browser access.',
    redirect: 'The Git endpoint returned a redirect. Enter its direct base URL.',
    auth: 'The Git provider rejected the token. Check the token and its access.',
    'rate-limit': 'The Git provider rate limit was reached. Try again later.',
    unavailable: 'The Git identity endpoint is unavailable. Check the provider and base URL.',
    identity: 'The Git provider returned an invalid user identity.',
    'github-provider': 'Choose GitHub for repository selection.',
    'gitlab-provider': 'Choose GitLab for repository selection.',
    'gitea-provider': 'Choose Gitea for repository selection.',
    transport: 'Repository selection requires an injected Git transport.',
    repository: 'Choose a valid Git repository.',
    branch: 'Choose a branch returned by this Git connection.',
    repositories: 'The Git provider returned an invalid repository list.',
    branches: 'The Git provider returned an invalid branch list.',
    pagination: 'The Git provider listing exceeds the supported page limit.',
    pin: 'Choose a revision pinned by this Git connection.',
    path: 'Choose a valid repository file path.',
    tree: 'GitHub returned an invalid tree.',
    'tree-required': 'List the pinned tree before opening a file.',
    'tree-truncated': 'GitHub returned a truncated tree for this revision.',
    'tree-limit': 'The GitHub tree exceeds the 1,000-entry workspace limit.',
    'tree-missing': 'GitHub could not find the pinned tree.',
    'tree-unavailable': 'The GitHub tree endpoint is unavailable.',
    file: 'GitHub returned invalid contents for the pinned file.',
    'file-missing': 'The file is unavailable at the pinned revision.',
    'file-unavailable': 'The GitHub file endpoint is unavailable.',
    'file-limit': 'GitHub file reads are limited to 1 MiB.',
    'unsupported-entry': 'This GitHub entry type cannot be opened as a regular file.',
    'unsupported-encoding': 'GitHub did not return the file as Base64.',
};

const gitLabErrors = {
    tree: 'GitLab returned an invalid tree.',
    'tree-limit': 'The GitLab tree exceeds the 1,000-entry workspace limit.',
    'tree-missing': 'GitLab could not find the pinned tree.',
    'tree-unavailable': 'The GitLab tree endpoint is unavailable.',
    'file-unavailable': 'The GitLab raw blob endpoint is unavailable.',
    'file-limit': 'GitLab workspace file reads are limited to 8 MiB.',
    'unsupported-entry': 'This GitLab entry type cannot be opened as a regular file.',
};

const giteaErrors = {
    tree: 'Gitea returned an invalid or incomplete tree.',
    'tree-limit': 'The Gitea tree exceeds the 1,000-entry workspace limit.',
    'tree-missing': 'Gitea could not find the pinned tree.',
    'tree-unavailable': 'The Gitea tree endpoint is unavailable.',
    file: 'Gitea returned invalid contents for the pinned file.',
    'file-unavailable': 'The Gitea file endpoint is unavailable.',
    'file-limit': 'Gitea workspace file reads are limited to 8 MiB.',
    'unsupported-entry': 'This Gitea entry type cannot be opened as a regular file.',
    'unsupported-encoding': 'Gitea did not return the file as Base64.',
};

export function gitFailure(code, provider) {
    const providerErrors = provider === 'gitlab' ? gitLabErrors : provider === 'gitea' ? giteaErrors : null;
    const error = providerErrors?.[code] ?? errors[code];
    return { ok: false, code, error };
}

function parseBase(input, routeOrigin) {
    // Check the raw path before URL parsing can remove dot segments.
    if (typeof input !== 'string' || /[\\?#\s\u0000-\u001f\u007f]/u.test(input)) return null;
    const absolute = /^https?:\/\/([^/@]+)(\/.*)?$/iu.exec(input);
    const relative = routeOrigin && input.startsWith('/') && !input.startsWith('//');
    if (!absolute && !relative) return null;

    const path = absolute ? absolute[2] ?? '' : input;
    try {
        for (const segment of path.split('/')) {
            const decoded = decodeURIComponent(segment);
            // Also reject nested escapes that a proxy could decode a second time.
            if (decoded === '.' || decoded === '..' || /[\\/?#\u0000-\u001f\u007f]|%[\da-f]{2}/iu.test(decoded)) {
                return null;
            }
        }
    } catch {
        return null;
    }
    return URL.parse(input, relative ? routeOrigin : undefined);
}

function basePath(url) {
    return url.pathname.replace(/\/+$/, '');
}

function withinRoute(base, routePrefix) {
    if (typeof routePrefix !== 'string' || !routePrefix.startsWith('/')) return false;
    const proxy = parseBase(routePrefix, base.origin);
    const prefix = proxy && basePath(proxy);
    const path = basePath(base);
    return Boolean(prefix && (path === prefix || path.startsWith(prefix + '/')));
}

function validateDraft({ provider, url, token }, routeOrigin) {
    const adapter = providers.get(provider);
    if (!adapter) return gitFailure('provider');
    const base = parseBase(url, routeOrigin);
    if (!base) return gitFailure('base-url');
    if (typeof token !== 'string' || !/^[!-~]+$/u.test(token)) return gitFailure('token');
    if (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
        return gitFailure('insecure-token');
    }
    // Check the configured destination in both its entered and resolved forms before adding the provider route.
    const tokenInDestination = [url, base.href].some(value =>
        value.includes(token) || decodeURIComponent(value).includes(token));
    if (tokenInDestination) return gitFailure('base-url');
    return { ok: true, base, adapter };
}

// Prepare a displayable destination without authorizing a request or returning the token.
export function previewGitConnection(draft, { appOrigin, routePrefix } = {}) {
    const result = validateDraft(draft, routePrefix ? appOrigin : undefined);
    if (!result.ok) return result;
    const { base } = result;
    const sameOrigin = base.origin === appOrigin;
    if (sameOrigin && !withinRoute(base, routePrefix)) return gitFailure('origin');
    base.pathname = basePath(base) || '/';
    return {
        ok: true, provider: draft.provider, baseUrl: base.href, origin: base.origin,
        routePrefix: sameOrigin ? routePrefix : undefined,
    };
}

function httpFailure(response, provider) {
    if (response.redirected || response.type === 'opaqueredirect' ||
        (response.status >= 300 && response.status < 400)) return 'redirect';
    if (response.ok) return null;
    if (response.status === 429 || (provider === 'github' && response.status === 403 &&
        response.headers.get('X-RateLimit-Remaining') === '0')) return 'rate-limit';
    if (response.status === 401 || response.status === 403) return 'auth';
    return 'unavailable';
}

async function readResponse(endpoint, { provider, adapter, token, fetcher, signal, invalidCode, unavailableCodes, readBody }) {
    try {
        const response = await fetcher(endpoint.href, {
            method: 'GET',
            headers: adapter.headers(token),
            signal,
            mode: 'cors',
            credentials: 'omit',
            redirect: 'manual',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
        });
        const code = httpFailure(response, provider);
        if (code || signal.aborted) {
            void response.body?.cancel().catch(() => {});
            if (code === 'unavailable' && invalidCode !== 'identity') {
                if (unavailableCodes) {
                    return gitFailure(unavailableCodes[response.status] ?? unavailableCodes.default, provider);
                }
                return { ok: false, code, error: 'The Git listing endpoint is unavailable. Check the provider and access.' };
            }
            return gitFailure(code ?? 'cancelled');
        }

        return await readBody(response, signal);
    } catch {
        return gitFailure('network');
    }
}

async function readJson(response, invalidCode, normalize, provider) {
    let payload;
    try {
        payload = await response.json();
    } catch (error) {
        return gitFailure(error instanceof SyntaxError ? invalidCode : 'network', provider);
    }
    return normalize(payload, response.headers);
}

async function readBytes(response, signal, maxBytes, provider) {
    if (response.status === 206) {
        void response.body?.cancel().catch(() => {});
        return gitFailure('file-unavailable', provider);
    }
    if (!response.body) return { ok: true, bytes: new Uint8Array() };
    const stream = response.body.getReader();
    const cancel = () => { void stream.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        let bytes = new Uint8Array();
        let size = 0;
        while (true) {
            const { done, value } = await stream.read();
            if (signal.aborted) return gitFailure('cancelled');
            if (done) break;
            const end = size + value.byteLength;
            if (end > maxBytes) {
                cancel();
                return gitFailure('file-limit', provider);
            }
            if (end > bytes.byteLength) {
                const capacity = Math.min(maxBytes, Math.max(end, bytes.byteLength * 2));
                const expanded = new Uint8Array(capacity);
                expanded.set(bytes);
                bytes = expanded;
            }
            bytes.set(value, size);
            size = end;
        }
        return { ok: true, bytes: size === bytes.byteLength ? bytes : bytes.slice(0, size) };
    } finally {
        signal.removeEventListener('abort', cancel);
        stream.releaseLock();
    }
}

async function runGitRead(read, signal, timeoutMs) {
    if (signal?.aborted) return gitFailure('cancelled');
    const deadline = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let onAbort;
    const aborted = new Promise(resolve => {
        onAbort = () => resolve(gitFailure(deadline.signal.aborted ? 'timeout' : 'cancelled'));
        requestSignal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    try {
        return await Promise.race([aborted, read(requestSignal)]);
    } finally {
        clearTimeout(timer);
        requestSignal.removeEventListener('abort', onAbort);
    }
}

export function isGitPathSegment(value) {
    return typeof value === 'string' && value.length > 0 && value.isWellFormed() &&
        value !== '.' && value !== '..' && !/[\\/\p{Cc}\p{Cf}]|%[\da-f]{2}/iu.test(value);
}

export const commitSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

export function isBranchName(value) {
    return typeof value === 'string' && value.isWellFormed() && value !== '@' &&
        !value.endsWith('.') && !/[\s\p{Cc}\p{Cf}~^:?*\\\[]|\.\.|@\{/u.test(value) &&
        value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

export function hasNextLink(header) {
    // Commas in targets and punctuation in quoted values are part of the link.
    const links = /(?:^|,)\s*<[^>]*>((?:[^",]|"(?:[^"\\]|\\.)*")*)(?=,|$)/gu;
    const parameters = /;\s*([^\s;="]+)(?:\s*=\s*("(?:[^"\\]|\\.)*"|[^\s;"]+))?(?=\s*(?:;|$))/gu;
    for (const [, attributes] of header.matchAll(links)) {
        for (const [, name, value] of attributes.matchAll(parameters)) {
            if (name.toLowerCase() === 'rel' && /^(?:"next"|next)$/iu.test(value)) return true;
        }
    }
    return false;
}

// Bind all reads to the original approved API base and an explicit transport.
export function createGitReader(draft, { approvedOrigin, routePrefix, fetcher }) {
    const result = validateDraft(draft, routePrefix ? approvedOrigin : undefined);
    if (!result.ok) return result;
    const { base, adapter } = result;
    if (base.origin !== approvedOrigin) return gitFailure('origin');
    if (routePrefix !== undefined && !withinRoute(base, routePrefix)) return gitFailure('origin');

    const { provider, token } = draft;
    const path = basePath(base);
    // The public GitHub API uses its root. Enterprise and self-hosted APIs
    // keep their mount path and can be configured with or without the suffix.
    const githubCloud = provider === 'github' && base.protocol === 'https:' && base.host === 'api.github.com' && !path;
    const apiPath = path + (githubCloud || path.endsWith(adapter.apiSuffix) ? '' : adapter.apiSuffix);

    function get(segments, { query, invalidCode, unavailableCodes, signal, timeoutMs = 15_000 }, readBody) {
        if (!segments.every(isGitPathSegment)) return gitFailure('repository');
        const endpoint = URL.parse(base.href);
        endpoint.pathname = apiPath + '/' + segments.map(encodeURIComponent).join('/');
        if (query) endpoint.search = new URLSearchParams(query);
        return runGitRead(requestSignal => readResponse(endpoint, {
            provider, adapter, token, fetcher, signal: requestSignal, invalidCode, unavailableCodes, readBody,
        }), signal, timeoutMs);
    }

    return {
        ok: true,
        getJson(segments, options) {
            const { invalidCode, normalize } = options;
            return get(segments, options, response => readJson(response, invalidCode, normalize, provider));
        },
        getBytes(segments, options) {
            const { maxBytes } = options;
            return get(segments, options, (response, signal) => readBytes(response, signal, maxBytes, provider));
        },
    };
}

/**
 * Probe the draft with one bodyless GET and return a normalized result.
 * Pass approvedOrigin separately from the draft as a canonical URL origin.
 * For a same-origin proxy, pass the app origin and its configured routePrefix.
 */
export async function testGitConnection(draft, {
    approvedOrigin, routePrefix, fetcher = globalThis.fetch, signal, timeoutMs = 15_000,
} = {}) {
    if (signal?.aborted) return gitFailure('cancelled');
    const reader = createGitReader(draft, { approvedOrigin, routePrefix, fetcher });
    if (!reader.ok) return reader;
    const { userField } = providers.get(draft.provider);
    const { token } = draft;
    return reader.getJson(['user'], {
        signal, timeoutMs, invalidCode: 'identity',
        normalize(payload) {
            const value = payload?.[userField];
            const user = typeof value === 'string' ? value.trim() : '';
            if (!user || /[\s\p{Cc}\p{Cf}]/u.test(user) || user.includes(token)) return gitFailure('identity');
            return { ok: true, user };
        },
    });
}

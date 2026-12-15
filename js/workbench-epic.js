// Automatic context is deliberately narrower than the manual file picker.
const SOURCE = /\.(?:[cm]?js|jsx|ts|tsx|vue|svelte|py|rb|php|java|kt|cs|go|rs|c|cpp|h|hpp|swift|scala|sql|sh)$/i;
const OMIT_DIR = /^(?:node_modules|bower_components|vendor|third[-_]?party|deps|dist|build|target|out|bin|obj|coverage|__pycache__|venv|env|__generated__|generated|gen)$/i;
const GENERATED = /(?:^|[./_-])(?:min|bundle|generated|gen|pb|vendor|lock)\.|\.g\.|\.d\.ts$/i;
const SENSITIVE = /(?:secret|credential|password|passwd|private[-_. ]?key|api[-_. ]?key|access[-_. ]?key|service[-_. ]?account|id_(?:rsa|ed25519|ecdsa)|(?:^|[^a-z])(?:env|keys?|pem|p12|pfx|tokens?|auth)(?:[^a-z]|$))/i;
const STOP = new Set(('the and for with from this that when then should must can all any not are has have into ' +
    'add use support implement extend existing new allow ensure tests test file src function class const return import export').split(' '));
const MAX_PATHS = 96;
const MAX_PATH_BYTES = 12 * 1024;
const MAX_READS = 8;
const MAX_FALLBACK = 3;
const MAX_EXCERPTS = 4;
const MAX_BYTES = 2048;
const encoder = new TextEncoder();

function splitCase(text) {
    return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
}

function eligible(path) {
    if (typeof path !== 'string' || path.length > 512 || /[\ud800-\udfff]/u.test(path) || !SOURCE.test(path) || GENERATED.test(path) ||
        /%[0-9a-f]{2}|[\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/i.test(path)) return false;
    return path.split('/').every(part => part && !part.startsWith('.') &&
        !OMIT_DIR.test(part) && !SENSITIVE.test(splitCase(part)));
}

function terms(text) {
    return new Set(splitCase(text).toLowerCase().match(/\p{L}[\p{L}\p{N}]{2,}/gu) || []);
}

function score(text, query) {
    let hits = 0;
    for (const word of terms(text)) if (query.has(word)) hits++;
    return hits;
}

function byPath(a, b) {
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

// Only explicit model choices may contribute a short opening without a term match.
function excerpt(text, query, allowOpening) {
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.at(-1) === '') lines.pop();
    const numbered = i => `${i+1}: ${lines[i]}`;
    let best = 0, anchor = -1;
    for (let i = 0; i < lines.length; i++) {
        const hits = score(lines[i], query);
        if (hits > best && encoder.encode(numbered(i)).length <= MAX_BYTES) {
            best = hits;
            anchor = i;
        }
    }
    if (anchor < 0) {
        if (!allowOpening || !text.trim()) return null;
        anchor = 0;
        if (encoder.encode(numbered(0)).length > MAX_BYTES) return null;
    }
    let content = numbered(anchor);
    for (let i = anchor - 1; i >= Math.max(0, anchor - 3); i--) {
        const next = numbered(i) + '\n' + content;
        if (encoder.encode(next).length > MAX_BYTES) break;
        content = next;
    }
    for (let i = anchor + 1; i < Math.min(lines.length, anchor + 9); i++) {
        const next = content + '\n' + numbered(i);
        if (encoder.encode(next).length > MAX_BYTES) break;
        content = next;
    }
    return content.replace(/^\d+: /gm, '').trim() ? {content, hits:best} : null;
}

function shortlist(ranked) {
    const paths = [];
    let bytes = 2; // Array brackets, plus the encoded strings and commas below.
    // Reserve some space for tests even if a large source directory sorts first.
    const tests = ranked.filter(file => /(?:^|[./_-])(?:tests?|specs?)(?:[./_-]|$)/i.test(file.path));
    const ordered = new Set([...ranked.slice(0, 4), ...tests.slice(0, 4), ...ranked]);
    for (const {path} of ordered) {
        const size = encoder.encode(JSON.stringify(path)).length + (paths.length ? 1 : 0);
        if (bytes + size > MAX_PATH_BYTES) continue;
        paths.push(path);
        bytes += size;
        if (paths.length === MAX_PATHS) break;
    }
    return paths;
}

function parseSelection(reply, offered) {
    if (typeof reply !== 'string' || reply.length > 16384) return null;
    const data = JSON.parse(reply);
    if (!Array.isArray(data?.paths) || Object.keys(data).length !== 1) return null;
    const allowed = new Set(offered);
    const picks = [];
    for (const path of data.paths) {
        if (allowed.delete(path)) picks.push({path});
        if (picks.length === MAX_READS) break;
    }
    // An explicit empty result is different from a list of invalid picks.
    return picks.length || !data.paths.length ? picks : null;
}

const denied = error => error?.status === 401 || error?.status === 403;

async function selectCandidates(ranked, requirements, query, selectPaths) {
    const matching = ranked.filter(file => file.rank).slice(0, MAX_READS);
    if (!selectPaths) {
        const sample = query.size > 0 && ranked[0]?.rank === 0;
        return {candidates:sample ? ranked.slice(0, MAX_FALLBACK) : matching, fallback:sample};
    }

    const offered = shortlist(ranked);
    const shortlisted = offered.length;
    if (!shortlisted) return {candidates:[], shortlisted, selection:'none', fallback:false};
    try {
        const picks = parseSelection(await selectPaths(requirements, offered), offered);
        if (picks) return {candidates:picks, shortlisted, selection:'model', fallback:false};
    } catch (error) {
        if (denied(error)) return {candidates:[], shortlisted, selection:'denied', fallback:false};
    }
    // A failed model request needs both a path match and matching content.
    const candidates = matching.filter(file => offered.includes(file.path));
    return {candidates, shortlisted, selection:'fallback', fallback:true};
}

export async function scanEpicSources(listing, requirements, readPrefix, selectPaths) {
    const query = terms(requirements);
    for (const word of STOP) query.delete(word);
    const paths = [...new Set(listing.map(file => file.path).filter(eligible))];
    const ranked = paths.map(path => ({path, rank:score(path.slice(0, path.lastIndexOf('.')), query)}))
        .sort((a,b) => b.rank - a.rank || byPath(a,b));
    const {candidates, ...method} = await selectCandidates(ranked, requirements, query, selectPaths);
    const modelPicked = method.selection === 'model';
    let accessDenied = method.selection === 'denied';
    const results = await Promise.allSettled(candidates.map(async ({path}) => readPrefix(path)));
    const matches = [];
    let scanned = 0;
    for (const [i, result] of results.entries()) {
        if (result.status !== 'fulfilled') {
            if (denied(result.reason)) accessDenied = true;
            continue;
        }
        scanned++;
        const match = excerpt(result.value, query, modelPicked);
        if (match) matches.push({...candidates[i], ...match});
    }
    if (!modelPicked) matches.sort((a,b) => b.hits - a.hits || b.rank - a.rank || byPath(a,b));
    const files = accessDenied ? [] : matches.slice(0, MAX_EXCERPTS).map(({path, content, hits}) =>
        selectPaths ? {path, content, kind:hits ? 'match' : 'opening'} : {path, content});
    const unavailable = accessDenied || !paths.length || (candidates.length > 0 && !scanned);
    const status = unavailable ? 'unavailable' : files.length ? 'scanned' : 'no_hits';
    const grounding = {status, partial:true, scanned, attempted:candidates.length, eligible:paths.length, ...method};
    if (accessDenied) grounding.selection = 'denied';
    return {files, grounding};
}

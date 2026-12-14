const splitLines = text => text.split(/\r\n|\n|\r/);
const escapePattern = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indent = line => line.match(/^[ \t]*/)[0].replace(/\t/g, '        ').length;
const indentWidth = line => line.match(/^[ \t]*/)[0].length;

export function sliceLines(text, start, end) {
    if (typeof text !== 'string') throw new Error('Expected source text as a string.');
    const lines = splitLines(text);
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        start < 1 || end < start || end > lines.length) {
        throw new Error('Enter a valid line range between 1 and ' + lines.length + '.');
    }
    return lines.slice(start - 1, end).join('\n');
}

function pythonEnd(lines, start, headerEnd) {
    const baseIndent = indent(lines[start]);
    let end = headerEnd;
    for (let i = headerEnd + 1; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        if (indent(lines[i]) <= baseIndent) break;
        end = i;
    }
    return end + 1;
}

function closingDelimiter(source, start, open, close) {
    let depth = 0;
    for (let i = start; i < source.length; i++) {
        if (source[i] === open) depth++;
        if (source[i] === close && --depth === 0) return i;
    }
    return -1;
}

function sqlEnd(source, start) {
    // Consume quoted tokens and comments before interpreting punctuation.
    const tokens = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[(?:\]\]|[^\]])*(?:\]|$)|(\$(?:[a-z_][\w]*)?\$)[\s\S]*?(?:\1|$)|[();]/gi;
    tokens.lastIndex = start;
    let depth = 0;
    for (const {0: token, index} of source.matchAll(tokens)) {
        if (token === '(') depth++;
        if (token === ')') depth--;
        if (token === ';' && depth === 0) return index;
    }
    return source.length;
}

export function findBlock(text, name) {
    if (typeof text !== 'string' || typeof name !== 'string' || !name.trim()) return null;

    const lines = splitLines(text);
    const source = lines.join('\n');
    const target = escapePattern(name.trim());
    const identifier = '[\\w$]+';
    const quoted = part => '(?:"' + part + '"|`' + part + '`|\\[' + part + '\\]|' + part + ')';
    const schema = '(?:"[^"\\n]+"|`[^`\\n]+`|\\[[^\\]\\n]+\\]|[\\w$]+)';
    const sql = new RegExp(
        '^create\\s+(?:or\\s+replace\\s+)?(?:temp(?:orary)?\\s+)?(?:table|view|function|procedure)\\s+' +
        '(?:if\\s+not\\s+exists\\s+)?(?:' + schema + '\\s*\\.\\s*)?' +
        quoted(target) + '(?![\\w$.])', 'i'
    );
    const python = new RegExp('^(?:(?:async\\s+)?def\\s+' + target + '\\s*\\(|class\\s+' + target + '(?=\\s*[:(]))');
    const callable = new RegExp(
        '^(?:(?:[\\w$*&<>\\[\\],.:]+\\s+)+[*&]*|func\\s*\\([^()]*\\)\\s*)?' + target + '\\s*\\('
    );
    const assigned = new RegExp(
        '^(?:export\\s+)?(?:const|let|var)\\s+' + target +
        '\\s*=\\s*(?:async\\s+)?(?:(function\\s*(?:' + identifier + '\\s*)?)?\\(|' + identifier + '\\s*=>)'
    );
    const classHeader = new RegExp('^(?:(?:export|default|abstract|public|private|final|sealed)\\s+)*class\\s+' + target + '(?![\\w$])');

    // Keep offsets stable so masked matches still map to the original lines.
    const masked = source.replace(
        /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g,
        token => token.replace(/[^\n]/g, ' ')
    );
    const lineAt = offset => source.slice(0, offset).split('\n').length;

    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
        const start = offset + indentWidth(lines[i]);
        offset += lines[i].length + 1;
        const header = masked.slice(start, offset - 1);
        if (/^create\b/i.test(header)) {
            const match = source.slice(start).match(sql);
            if (match) return {start: i + 1, end: lineAt(sqlEnd(source, start + match[0].length))};
        }

        if (python.test(header)) {
            const paren = header.indexOf('(');
            const close = paren < 0 ? start - 1 : closingDelimiter(masked, start + paren, '(', ')');
            if (close >= start - 1) {
                const suffix = masked.slice(close + 1).split('\n', 1)[0];
                if (/^(?:\s*->[^:]+)?\s*:/.test(suffix) || (paren < 0 && header.includes(':'))) {
                    return {start: i + 1, end: pythonEnd(lines, i, lineAt(close + 1) - 1)};
                }
            }
        }

        const assignment = header.match(assigned);
        const signature = assignment || header.match(callable);
        let bodyStart;
        if (signature) {
            const paren = signature[0].lastIndexOf('(');
            const close = paren < 0 ? start + signature[0].length - 1 :
                closingDelimiter(masked, start + paren, '(', ')');
            if (close < 0) continue;
            const suffix = masked.slice(close + 1).split('\n', 1)[0];
            const arrow = assignment && !assignment[1];
            const arrowHead = arrow && (paren < 0 ? '' : suffix.match(/^(?:\s*:[^={]+)?\s*=>/)?.[0]);
            if (arrow && arrowHead !== undefined) {
                const expression = close + 1 + arrowHead.length;
                const first = masked.slice(expression).search(/\S/);
                if (first >= 0 && masked[expression + first] === '{') {
                    bodyStart = expression + first;
                } else if (first >= 0 && masked[expression + first] === '(') {
                    const end = closingDelimiter(masked, expression + first, '(', ')');
                    if (end >= 0) return {start: i + 1, end: lineAt(end)};
                } else if (source.slice(expression).split('\n', 1)[0].trim()) {
                    return {start: i + 1, end: lineAt(expression)};
                }
            } else if (!arrow) {
                const tail = suffix.match(/^[\w\s$*&<>\[\],.:?()-]*\{/);
                if (tail) bodyStart = close + tail[0].length;
            }
        } else if (classHeader.test(header)) {
            const brace = header.indexOf('{');
            if (brace >= 0) bodyStart = start + brace;
        }
        if (bodyStart !== undefined) {
            const end = closingDelimiter(masked, bodyStart, '{', '}');
            if (end >= 0) return {start: i + 1, end: lineAt(end)};
        }
    }
    return null;
}

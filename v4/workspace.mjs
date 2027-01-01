export const limits = Object.freeze({
    entries: 1000,
    depth: 24,
    pathBytes: 512,
    fileBytes: 8 * 1024 * 1024,
    totalBytes: 32 * 1024 * 1024,
    archiveBytes: 34 * 1024 * 1024,
    previewBytes: 1024 * 1024,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const gitProviderNames = new Map([['github', 'GitHub'], ['gitlab', 'GitLab'], ['gitea', 'Gitea']]);
let folderSaveQueue = Promise.resolve();

function withFolderSaveLock(save) {
    // Different handles and folder roots can refer to the same file. Use one lock for all folder saves.
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request === 'function') return locks.request('ai-editor-v4-folder-save', save);

    const pending = folderSaveQueue.then(save);
    folderSaveQueue = pending.catch(() => {});
    return pending;
}

export function validatePath(path) {
    const parts = path.split('/');
    const encoded = encoder.encode(path);
    if (parts.length > limits.depth || encoded.length > limits.pathBytes
        || decoder.decode(encoded) !== path
        || parts.some(part => part === '' || part === '.' || part === '..'
            || /[\\:\u0000-\u001f\u007f-\u009f]/u.test(part))) {
        throw new Error('A workspace entry has an unsafe or unsupported path.');
    }
    return parts;
}

export class Workspace {
    entries = new Map();
    size = 0;

    constructor(name, source) {
        this.name = name;
        this.source = source;
    }

    get readOnly() {
        return this.source === 'folder-input' || Boolean(this.gitProviderName);
    }

    get gitProviderName() {
        return gitProviderNames.get(this.source);
    }

    add(path, kind, blob, handle) {
        this.addEntry({ path, kind, blob, handle });
    }

    addEntry(entry) {
        const { path, kind, blob } = entry;
        const parts = validatePath(path);
        if (this.entries.get(path) && (kind !== 'directory' || this.entries.get(path).kind !== kind)) {
            throw new Error('Workspace paths conflict.');
        }
        // Pinned repository entries load their bytes on demand.
        const size = kind === 'file' && !entry.read ? blob.size : 0;
        this.checkSize(size);
        for (let depth = 1; depth < parts.length; depth++) {
            const parent = parts.slice(0, depth).join('/');
            const existing = this.entries.get(parent);
            if (existing && existing.kind !== 'directory') throw new Error('Workspace paths conflict.');
            if (!existing) this.insert({ path: parent, kind: 'directory' });
        }
        if (!this.entries.has(path)) this.insert(entry);
        this.size += size;
    }

    insert(entry) {
        if (this.entries.size >= limits.entries) throw new Error('The workspace has too many entries.');
        this.entries.set(entry.path, entry);
    }

    checkSize(size, previousSize = 0) {
        if (size > limits.fileBytes) throw new Error('A workspace file exceeds 8 MiB.');
        if (this.size - previousSize + size > limits.totalBytes) {
            throw new Error('The workspace exceeds 32 MiB.');
        }
    }

    async readFile(path, options) {
        const entry = this.entries.get(path);
        if (entry?.kind !== 'file') throw new Error('Choose a regular file in this workspace.');
        return entry.read ? entry.read(options) : entry.blob;
    }

    replaceFile(entry, blob) {
        if (this.readOnly) throw new Error('This workspace is read-only.');
        this.checkSize(blob.size, entry.blob.size);
        this.size += blob.size - entry.blob.size;
        entry.blob = blob;
    }
}

export async function readDirectory(root) {
    const workspace = new Workspace(root.name, 'folder');
    async function walk(directory, prefix) {
        for await (const handle of directory.values()) {
            const path = prefix + handle.name;
            validatePath(path);
            if (handle.kind === 'directory') {
                workspace.add(path, 'directory');
                await walk(handle, path + '/');
            } else if (handle.kind === 'file') {
                workspace.add(path, 'file', await handle.getFile(), handle);
            } else {
                throw new Error('The folder contains an unsupported entry.');
            }
        }
    }
    await walk(root, '');
    return workspace;
}

export function readFolderInput(files) {
    if (!files.length) throw new Error('Choose a folder containing files.');
    const [name] = files[0].webkitRelativePath.split('/');
    validatePath(name);
    const workspace = new Workspace(name, 'folder-input');
    for (const file of files) {
        const path = file.webkitRelativePath;
        if (!path.startsWith(name + '/')) throw new Error('Choose a single workspace folder.');
        workspace.add(path.slice(name.length + 1), 'file', file);
    }
    return workspace;
}

export async function readText(blob) {
    if (blob.size > limits.previewBytes) return null;
    const bytes = await blob.arrayBuffer();
    try {
        const content = decoder.decode(bytes);
        if (content.includes('\u0000')) return null;
        const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
        const text = content.slice(bom.length);
        const newline = text.includes('\r\n') && !/(^|[^\r])\n|\r(?!\n)/.test(text) ? '\r\n' : '\n';
        return { text: text.replace(/\r\n?/g, '\n'), bom, newline, bytes };
    } catch {
        return null;
    }
}

export async function saveText(workspace, entry, original, text) {
    if (workspace.readOnly) throw new Error('This workspace is read-only.');
    if (text.includes('\u0000')) throw new Error('Text files cannot contain null characters.');
    const blob = new Blob([original.bom, text.replaceAll('\n', original.newline)]);
    if (blob.size > limits.previewBytes) throw new Error('Text edits are limited to 1 MiB.');
    async function save() {
        workspace.checkSize(blob.size, entry.blob.size);
        if (entry.handle) {
            const originalBytes = new Uint8Array(original.bytes);
            const current = await entry.handle.getFile();
            if (current.size !== originalBytes.length
                || new Uint8Array(await current.arrayBuffer()).some((value, index) =>
                    value !== originalBytes[index])) {
                throw new Error('This file changed outside the editor. Reopen the folder before editing it again.');
            }
            const stream = await entry.handle.createWritable();
            try {
                await stream.write(blob);
                await stream.close();
            } catch (error) {
                await stream.abort().catch(() => {});
                throw error;
            }
        }
        workspace.replaceFile(entry, blob);
        return readText(blob);
    }
    return entry.handle ? withFolderSaveLock(save) : save();
}

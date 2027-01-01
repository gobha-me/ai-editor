import { limits, validatePath, Workspace } from './workspace.mjs';

const localSignature = 0x04034b50;
const centralSignature = 0x02014b50;
const endSignature = 0x06054b50;
const descriptorSignature = 0x08074b50;
const utf8Flag = 0x0800;
const descriptorFlag = 0x0008;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) {
        value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return value;
});

function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    return (crc ^ 0xffffffff) >>> 0;
}

function requireZip(condition, message = 'The ZIP archive is damaged or unsupported.') {
    if (!condition) throw new Error(message);
}

function indexZip(bytes) {
    const view = new DataView(bytes.buffer);
    const u16 = offset => view.getUint16(offset, true);
    const u32 = offset => view.getUint32(offset, true);
    let end = bytes.length - 22;
    const minimum = Math.max(0, end - 0xffff);
    for (; end >= minimum; end--) {
        if (u32(end) === endSignature && end + 22 + u16(end + 20) === bytes.length) break;
    }
    requireZip(end >= minimum);
    const count = u16(end + 10);
    const directory = u32(end + 16);
    requireZip(!u16(end + 4) && !u16(end + 6) && u16(end + 8) === count
        && directory + u32(end + 12) === end);
    requireZip(count <= limits.entries, 'The ZIP contains too many entries.');

    const records = [];
    const paths = new Set();
    let total = 0;
    let offset = directory;
    for (let index = 0; index < count; index++) {
        requireZip(offset + 46 <= end && u32(offset) === centralSignature);
        const flags = u16(offset + 8);
        const method = u16(offset + 10);
        const crc = u32(offset + 16);
        const compressed = u32(offset + 20);
        const size = u32(offset + 24);
        const nameLength = u16(offset + 28);
        const attributes = u32(offset + 38);
        const platform = bytes[offset + 5];
        const start = u32(offset + 42);
        const nameStart = offset + 46;
        const next = nameStart + nameLength + u16(offset + 30) + u16(offset + 32);
        requireZip(nameLength <= limits.pathBytes + 1 && next <= end && !u16(offset + 34));
        requireZip((method === 0 || method === 8) && !(flags & ~(utf8Flag | descriptorFlag | 6)),
            'The ZIP uses unsupported compression or encryption.');
        let name;
        try {
            name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
        } catch {
            throw new Error('The ZIP contains a path that is not UTF-8.');
        }
        const folder = name.endsWith('/');
        const path = folder ? name.slice(0, -1) : name;
        validatePath(path);
        const unixType = platform === 3 || platform === 19 ? attributes >>> 28 : 0;
        requireZip((!unixType || unixType === (folder ? 4 : 8)) && (!(attributes & 16) || folder),
            'The ZIP contains a link or an unsupported entry type.');
        requireZip(!paths.has(path), 'The ZIP contains duplicate paths.');
        paths.add(path);
        total += size;
        requireZip(size <= limits.fileBytes && total <= limits.totalBytes, 'The expanded ZIP exceeds workspace limits.');
        requireZip((!folder || size === 0) && (method !== 0 || size === compressed));

        requireZip(start + 30 <= directory && u32(start) === localSignature
            && u16(start + 6) === flags && u16(start + 8) === method && u16(start + 26) === nameLength);
        const data = start + 30 + nameLength + u16(start + 28);
        const dataEnd = data + compressed;
        requireZip(dataEnd <= directory && bytes.subarray(nameStart, nameStart + nameLength)
            .every((byte, index) => byte === bytes[start + 30 + index]));
        let finish = dataEnd;
        if (flags & descriptorFlag) {
            // The optional descriptor signature may also be the CRC itself.
            const matches = at => at + 12 <= directory
                && u32(at) === crc && u32(at + 4) === compressed && u32(at + 8) === size;
            if (!matches(finish) && finish + 4 <= directory && u32(finish) === descriptorSignature) finish += 4;
            requireZip(matches(finish));
            finish += 12;
        } else {
            requireZip(u32(start + 14) === crc && u32(start + 18) === compressed && u32(start + 22) === size);
        }
        records.push({ path, folder, method, crc, size, start, data, dataEnd, finish });
        offset = next;
    }
    requireZip(offset === end);
    records.sort((a, b) => a.start - b.start);
    requireZip(records.every((record, index) => !index || records[index - 1].finish <= record.start));
    return records;
}

async function inflate(bytes, size) {
    let decoder;
    try {
        decoder = new DecompressionStream('deflate-raw');
    } catch {
        throw new Error('This browser cannot open DEFLATE ZIPs. Try a stored ZIP or a different browser.');
    }
    let offset = 0;
    const input = new ReadableStream({
        pull(controller) {
            // Small compressed chunks bound decoder work before backpressure.
            if (offset === bytes.length) return controller.close();
            const end = Math.min(offset + 1024, bytes.length);
            controller.enqueue(bytes.subarray(offset, end));
            offset = end;
        },
    });
    const reader = input.pipeThrough(decoder).getReader();
    const output = new Uint8Array(size);
    let written = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (written + value.length > size) {
                throw new Error('Expanded data exceeds the declared entry size.');
            }
            output.set(value, written);
            written += value.length;
        }
    } catch {
        await reader.cancel().catch(() => {});
        throw new Error('The ZIP contains invalid or oversized compressed data.');
    } finally {
        reader.releaseLock();
    }
    requireZip(written === size);
    return output;
}

export async function importZip(file) {
    requireZip(file.size <= limits.archiveBytes, 'The ZIP exceeds 34 MiB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const workspace = new Workspace(file.name.replace(/\.zip$/i, '') || 'Workspace', 'zip');
    for (const record of indexZip(bytes)) {
        const compressed = bytes.subarray(record.data, record.dataEnd);
        const content = record.method === 8 ? await inflate(compressed, record.size) : compressed;
        requireZip(checksum(content) === record.crc, 'The ZIP contains a file with a bad checksum.');
        workspace.add(record.path, record.folder ? 'directory' : 'file', new Blob([content]));
    }
    return workspace;
}

export async function exportZip(workspace) {
    if (workspace.gitProviderName) throw new Error(`ZIP export is unavailable for ${workspace.gitProviderName} workspaces.`);
    const files = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;
    for (const entry of workspace.entries.values()) {
        const folder = entry.kind === 'directory';
        const name = encoder.encode(entry.path + (folder ? '/' : ''));
        const size = folder ? 0 : entry.blob.size;
        const crc = folder ? 0 : checksum(new Uint8Array(await entry.blob.arrayBuffer()));
        // Stored entries keep the standalone export independent of a compressor.
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, localSignature, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, utf8Flag, true);
        local.setUint16(12, 0x21, true); // 1980-01-01
        local.setUint32(14, crc, true);
        local.setUint32(18, size, true);
        local.setUint32(22, size, true);
        local.setUint16(26, name.length, true);
        files.push(local.buffer, name);
        if (!folder) files.push(entry.blob);

        const central = new Uint8Array(46);
        const header = new DataView(central.buffer);
        header.setUint32(0, centralSignature, true);
        header.setUint16(4, 20, true);
        central.set(new Uint8Array(local.buffer, 4, 26), 6);
        header.setUint32(38, folder ? 16 : 0, true);
        header.setUint32(42, offset, true);
        directory.push(central, name);
        directorySize += central.length + name.length;
        offset += 30 + name.length + size;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, endSignature, true);
    end.setUint16(8, workspace.entries.size, true);
    end.setUint16(10, workspace.entries.size, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...directory, end.buffer], { type: 'application/zip' });
}

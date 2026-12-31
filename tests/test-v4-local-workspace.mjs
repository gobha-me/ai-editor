import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limits, readDirectory, readFolderInput, readText, saveText, Workspace } from '../v4/workspace.mjs';
import { exportZip, importZip } from '../v4/workspace-zip.mjs';

// Python zipfile output from a non-seekable stream, with DEFLATE and descriptors.
const deflated = Buffer.from(
    'UEsDBBQACAAIAAAAIQAAAAAAAAAAAAAAAAANAAAAc3JjL2hlbGxvLnR4dEs5vDItJ7EkNUWhJLWihAsAUEsHCACk4CoRAAAADwAAAFBLAwQUAAgACAAAACEAAAAAAAAAAAAAAAAABgAAAGVtcHR5LwMAUEsHCAAAAAACAAAAAAAAAFBLAwQUAAgACAAAACEAAAAAAAAAAAAAAAAACQAAAGFzc2V0LmJpbmP43+AIAFBLBwi8AoSlBgAAAAQAAABQSwECFAMUAAgACAAAACEAAKTgKhEAAAAPAAAADQAAAAAAAAAAAAAAgAEAAAAAc3JjL2hlbGxvLnR4dFBLAQIUAxQACAAIAAAAIQAAAAAAAgAAAAAAAAAGAAAAAAAAAAAAAACAAUwAAABlbXB0eS9QSwECFAMUAAgACAAAACEAvAKEpQYAAAAEAAAACQAAAAAAAAAAAAAAgAGCAAAAYXNzZXQuYmluUEsFBgAAAAADAAMApgAAAL8AAAAAAA==',
    'base64',
);

test('folder input strips one root and retains read-only file bytes', async () => {
    const file = new File(['original'], 'hello.txt');
    Object.defineProperty(file, 'webkitRelativePath', { value: 'demo/src/hello.txt' });
    const workspace = readFolderInput([file]);
    assert.equal(workspace.name, 'demo');
    assert.equal(workspace.readOnly, true);
    assert.deepEqual([...workspace.entries.keys()], ['src', 'src/hello.txt']);
    const entry = workspace.entries.get('src/hello.txt');
    assert.equal(await workspace.readFile(entry.path), file);
    await assert.rejects(saveText(workspace, entry, await readText(file), 'edit'), /read-only/);
    const zip = await exportZip(workspace);
    const reopened = await importZip(new File([zip], 'folder-copy.zip'));
    assert.equal(await (await reopened.readFile(entry.path)).text(), 'original');
    assert.throws(() => readFolderInput([file, { webkitRelativePath: 'another/file' }]), /single workspace/);
    assert.throws(() => readFolderInput([{ webkitRelativePath: 'demo/../file' }]), /unsafe/);
});

test('folder save preserves UTF-8 BOM and CRLF and catches external changes', async () => {
    let disk = new File(['\uFEFFone\r\ntwo\r\n'], 'hello.txt');
    let writes = 0;
    const handle = {
        name: 'hello.txt', kind: 'file',
        async getFile() { return disk; },
        async createWritable() {
            let pending;
            return {
                async write(blob) { pending = new File([blob], 'hello.txt'); },
                async close() { disk = pending; writes++; },
            };
        },
    };
    const workspace = await readDirectory({
        name: 'demo', async *values() {
            yield handle;
            yield { kind: 'directory', name: 'empty', async *values() {} };
        },
    });
    assert.equal(workspace.readOnly, false);
    assert.deepEqual([...workspace.entries.keys()], ['hello.txt', 'empty']);
    const entry = workspace.entries.get('hello.txt');
    const original = await readText(await workspace.readFile(entry.path));
    assert.equal(original.text, 'one\ntwo\n');
    const saved = await saveText(workspace, entry, original, 'one\nedit\n');
    assert.deepEqual(new Uint8Array(await disk.arrayBuffer()), new TextEncoder().encode('\uFEFFone\r\nedit\r\n'));
    const snapshot = entry.blob;
    disk = new File(['external'], 'hello.txt');
    await assert.rejects(saveText(workspace, entry, saved, 'another edit'), /changed outside/);
    assert.equal(writes, 1);
    assert.equal(entry.blob, snapshot);
    assert.equal(await workspace.readFile(entry.path), snapshot);
    assert.equal(await disk.text(), 'external');
});

test('folder save aborts a failed write without changing the snapshot', async () => {
    const workspace = new Workspace('demo', 'folder');
    const snapshot = new File(['before'], 'one.txt');
    let aborted = false;
    workspace.add('one.txt', 'file', snapshot, {
        async getFile() { return snapshot; },
        async createWritable() {
            return {
                async write() { throw new Error('disk failure'); },
                async abort() { aborted = true; },
            };
        },
    });
    const entry = workspace.entries.get('one.txt');
    await assert.rejects(saveText(workspace, entry, await readText(snapshot), 'after'), /disk failure/);
    assert.equal(aborted, true);
    assert.equal(entry.blob, snapshot);
    assert.equal(workspace.size, snapshot.size);
});

test('ZIP import reads standard DEFLATE and descriptors and exports byte-identical files', async () => {
    const workspace = await importZip(new File([deflated], 'demo.zip'));
    assert.equal(workspace.name, 'demo');
    assert.equal(await workspace.entries.get('src/hello.txt').blob.text(), 'déflated text\n');
    assert.equal(workspace.entries.get('empty').kind, 'directory');
    assert.equal(await readText(workspace.entries.get('asset.bin').blob), null);
    workspace.add('src/日本語.txt', 'file', new Blob(['untouched']));
    const zip = await exportZip(workspace);
    assert.equal(zip.type, 'application/zip');
    const reopened = await importZip(new File([zip], 'round-trip.zip'));
    for (const [path, entry] of workspace.entries) {
        assert.equal(reopened.entries.get(path).kind, entry.kind);
        if (entry.kind === 'file') {
            assert.deepEqual(await reopened.entries.get(path).blob.arrayBuffer(), await entry.blob.arrayBuffer());
        }
    }
    const empty = await exportZip(new Workspace('empty', 'folder'));
    assert.equal((await importZip(new File([empty], 'empty.zip'))).entries.size, 0);
});

test('ZIP edits stay in memory and are included when the snapshot is exported', async () => {
    const file = new File([deflated], 'demo.zip');
    const workspace = await importZip(file);
    const path = 'src/hello.txt';
    assert.equal(workspace.readOnly, false);
    const original = await workspace.readFile(path);
    const binary = await workspace.readFile('asset.bin');
    await saveText(workspace, workspace.entries.get(path), await readText(original), 'edited\n');
    assert.equal(await (await workspace.readFile(path)).text(), 'edited\n');
    const untouched = await importZip(file);
    assert.equal(await (await untouched.readFile(path)).text(), 'déflated text\n');

    const exported = await exportZip(workspace);
    const reopened = await importZip(new File([exported], 'edited.zip'));
    assert.equal(await (await reopened.readFile(path)).text(), 'edited\n');
    assert.deepEqual(await (await reopened.readFile('asset.bin')).arrayBuffer(), await binary.arrayBuffer());
    assert.equal(reopened.entries.get('empty').kind, 'directory');
});

test('ZIP import rejects unsafe paths, duplicate paths, symlinks, and inconsistent headers', async () => {
    const central = deflated.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    for (const path of ['../unsafe.txt', '/absolute.txt', 'C:\\unsafe.txt', 'src/../go.txt']) {
        const archive = Buffer.from(deflated);
        assert.equal(Buffer.byteLength(path), 13);
        archive.write(path, central + 46);
        await assert.rejects(importZip(new File([archive], 'unsafe.zip')), /unsafe/);
    }
    const link = Buffer.from(deflated);
    link.writeUInt32LE(0xa1ff0000, central + 38);
    await assert.rejects(importZip(new File([link], 'link.zip')), /unsupported entry type/);
    const mismatch = Buffer.from(deflated);
    mismatch[30] = 0x6e;
    await assert.rejects(importZip(new File([mismatch], 'mismatch.zip')), /damaged/);

    const workspace = new Workspace('demo', 'zip');
    workspace.add('a.txt', 'file', new Blob(['a']));
    workspace.add('b.txt', 'file', new Blob(['b']));
    const duplicate = Buffer.from(await (await exportZip(workspace)).arrayBuffer());
    const secondCentral = duplicate.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    duplicate[secondCentral + 46] = 0x61;
    await assert.rejects(importZip(new File([duplicate], 'duplicate.zip')), /duplicate paths/);
});

test('ZIP import checks CRC, declared bounds, and actual expanded size', async () => {
    const central = deflated.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const descriptor = deflated.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
    const corrupted = Buffer.from(deflated);
    corrupted.writeUInt32LE(1, central + 16);
    corrupted.writeUInt32LE(1, descriptor + 4);
    await assert.rejects(importZip(new File([corrupted], 'corrupt.zip')), /bad checksum/);
    const oversized = Buffer.from(deflated);
    oversized.writeUInt32LE(limits.fileBytes + 1, central + 24);
    await assert.rejects(importZip(new File([oversized], 'oversized.zip')), /expanded ZIP exceeds/);
    const understated = Buffer.from(deflated);
    understated.writeUInt32LE(1, central + 24);
    understated.writeUInt32LE(1, descriptor + 12);
    await assert.rejects(importZip(new File([understated], 'understated.zip')), /oversized compressed data/);
    await assert.rejects(importZip({ size: limits.archiveBytes + 1 }), /exceeds 34 MiB/);
});

test('workspace bounds count implicit entries and reject file-directory collisions', () => {
    const workspace = new Workspace('demo', 'zip');
    const empty = new Blob();
    workspace.add('a/b.txt', 'file', empty);
    assert.throws(() => workspace.add('a', 'file', empty), /paths conflict/);
    assert.throws(() => workspace.add('a/b.txt/c.txt', 'file', empty), /paths conflict/);
    assert.throws(() => workspace.add('a/'.repeat(limits.depth) + 'file', 'file', empty), /unsupported path/);
    for (let index = workspace.entries.size; index < limits.entries; index++) {
        workspace.add(String(index), 'file', empty);
    }
    assert.throws(() => workspace.add('extra', 'file', empty), /too many entries/);
    const large = new Workspace('large', 'zip');
    for (let index = 0; index < limits.totalBytes / limits.fileBytes; index++) {
        large.add(String(index), 'file', { size: limits.fileBytes });
    }
    assert.throws(() => large.add('extra', 'file', { size: 1 }), /exceeds 32 MiB/);
});

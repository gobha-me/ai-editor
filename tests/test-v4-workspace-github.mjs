import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitFailure } from '../v4/git-connection.mjs';
import { createGitWorkspaceChooser } from '../v4/workspace-git.mjs';
import { limits, readText, saveText, Workspace } from '../v4/workspace.mjs';
import { exportZip } from '../v4/workspace-zip.mjs';

const repository = Object.freeze({ owner: 'team', name: 'notes' });
const otherRepository = Object.freeze({ owner: 'team', name: 'other' });
const branch = Object.freeze({ name: 'topic/notes', sha: '1'.repeat(40) });
const movedBranch = Object.freeze({ ...branch, sha: '2'.repeat(40) });
const pin = Object.freeze({ provider: 'github', owner: repository.owner, repo: repository.name,
    branch: branch.name, sha: branch.sha });
const movedPin = Object.freeze({ ...pin, sha: movedBranch.sha });

function fixture(t, canReplace = () => true) {
    const existing = new Workspace('existing', 'zip');
    const blob = new Blob(['saved ZIP text']);
    existing.add('draft.txt', 'file', blob);
    const entry = existing.entries.get('draft.txt');
    const editor = { entry, draft: 'unsaved editor text' };
    const display = { workspace: existing, editor, zipNeedsExport: true };
    const events = [];
    const replies = [];
    const calls = [];
    const adapter = Object.fromEntries(['listRepos', 'listBranches', 'pinBranch', 'listTree', 'readFile']
        .map(method => [method, (...args) => {
            calls.push({ method, args });
            const reply = replies.shift();
            assert.equal(reply?.method, method, 'unexpected provider call');
            return reply.result;
        }]));
    t.after(() => assert.deepEqual(replies, [], 'unused provider replies'));
    const chooser = createGitWorkspaceChooser('github', adapter, {
        canReplaceWorkspace() {
            events.push('confirm');
            return canReplace();
        },
        showWorkspace(workspace) {
            events.push('show');
            Object.assign(display, { workspace, editor: undefined, zipNeedsExport: false });
        },
    });
    function reply(method, result) {
        replies.push({ method, result });
    }
    async function select() {
        reply('listRepos', { ok: true, repositories: [repository, otherRepository] });
        assert.equal((await chooser.listRepositories()).ok, true);
        reply('listBranches', { ok: true, branches: [branch] });
        assert.equal((await chooser.selectRepository(repository)).ok, true);
    }
    function assertExisting(expectedEvents = []) {
        assert.equal(display.workspace, existing);
        assert.equal(display.editor, editor);
        assert.equal(display.editor.draft, 'unsaved editor text');
        assert.equal(display.zipNeedsExport, true);
        assert.deepEqual([...existing.entries], [['draft.txt', entry]]);
        assert.equal(entry.blob, blob);
        assert.equal(existing.size, blob.size);
        assert.deepEqual(events, expectedEvents);
    }
    return { chooser, reply, select, calls, display, events, assertExisting };
}

function assertCode(result, code) {
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(typeof result.error, 'string');
}

test('repository, branch, pin and tree failures preserve the current workspace without a prompt', async t => {
    const { chooser, reply, select, assertExisting } = fixture(t);
    const denied = gitFailure('auth');
    reply('listRepos', denied);
    assert.equal(await chooser.listRepositories(), denied);
    assertExisting();

    reply('listRepos', { ok: true, repositories: [repository] });
    await chooser.listRepositories();
    reply('listBranches', denied);
    assert.equal(await chooser.selectRepository(repository), denied);
    assertExisting();

    await select();
    reply('pinBranch', gitFailure('branch'));
    assertCode(await chooser.open(branch), 'branch');
    assertExisting();

    reply('pinBranch', { ok: true, pin });
    const unavailable = gitFailure('tree-truncated');
    reply('listTree', unavailable);
    assert.equal(await chooser.open(branch), unavailable);
    assertExisting();

    reply('pinBranch', { ok: true, pin });
    reply('listTree', { ok: true, entries: [
        { path: 'a', type: 'symlink' }, { path: 'a/child', type: 'file', size: 0 },
    ] });
    assertCode(await chooser.open(branch), 'tree');
    assertExisting();

    reply('pinBranch', { ok: true, pin });
    reply('listTree', Promise.reject(new Error('fixture transport detail')));
    assert.deepEqual(await chooser.open(branch), gitFailure('network'));
    assertExisting();
});

test('waiting for the tree, cancelling, and declining replacement preserve the current workspace', async t => {
    const { chooser, reply, select, calls, assertExisting } = fixture(t, () => false);
    await select();
    const tree = Promise.withResolvers();
    reply('pinBranch', { ok: true, pin });
    reply('listTree', tree.promise);
    const pending = chooser.open(branch);
    const { signal } = calls.at(-1).args[1];
    assertExisting();
    chooser.cancel();
    assert.equal(signal.aborted, true);
    assertCode(await pending, 'cancelled');
    tree.resolve({ ok: true, entries: [] });

    reply('pinBranch', { ok: true, pin });
    reply('listTree', { ok: true, entries: [] });
    assertCode(await chooser.open(branch), 'cancelled');
    assertExisting(['confirm']);
});

test('repository reload revokes old choices and ignores superseded repository responses', async t => {
    const { chooser, reply, select, calls, assertExisting } = fixture(t);
    await select();
    const older = Promise.withResolvers();
    const newer = Promise.withResolvers();
    reply('listRepos', older.promise);
    const pending = chooser.listRepositories();
    const oldSignal = calls.at(-1).args[0].signal;
    assertCode(await chooser.selectRepository(repository), 'repository');
    assertCode(await chooser.open(branch), 'branch');
    assert.equal(oldSignal.aborted, false);

    reply('listRepos', newer.promise);
    const latest = chooser.listRepositories();
    const newSignal = calls.at(-1).args[0].signal;
    assert.equal(oldSignal.aborted, true);
    assertCode(await pending, 'cancelled');
    newer.resolve({ ok: true, repositories: [otherRepository] });
    assert.equal((await latest).ok, true);
    older.resolve({ ok: true, repositories: [repository] });
    await older.promise;
    assert.equal(newSignal.aborted, false);
    assertCode(await chooser.selectRepository(repository), 'repository');
    assertCode(await chooser.selectRepository({ ...otherRepository }), 'repository');
    reply('listBranches', { ok: true, branches: [] });
    assert.equal((await chooser.selectRepository(otherRepository)).ok, true);
    assert.deepEqual(calls.at(-1).args.slice(0, 2), ['team', 'other']);
    assertExisting();
});

test('switching repositories discards a late branch list from the earlier repository', async t => {
    const { chooser, reply, calls, assertExisting } = fixture(t);
    const slow = Promise.withResolvers();
    reply('listRepos', { ok: true, repositories: [repository, otherRepository] });
    await chooser.listRepositories();
    reply('listBranches', slow.promise);
    const pending = chooser.selectRepository(repository);
    const previous = calls.at(-1);
    assert.deepEqual(previous.args.slice(0, 2), ['team', 'notes']);
    reply('listBranches', { ok: true, branches: [movedBranch] });
    assert.equal((await chooser.selectRepository(otherRepository)).ok, true);
    assert.deepEqual(calls.at(-1).args.slice(0, 2), ['team', 'other']);
    assert.equal(previous.args[2].signal.aborted, true);
    assertCode(await pending, 'cancelled');
    slow.resolve({ ok: true, branches: [branch] });
    assertCode(await chooser.open(branch), 'branch');
    assertExisting();
});

test('refresh revokes stale branch choices and aborts an in-flight open, including on refresh failure', async t => {
    const { chooser, reply, select, calls, assertExisting } = fixture(t);
    await select();
    const tree = Promise.withResolvers();
    reply('pinBranch', { ok: true, pin });
    reply('listTree', tree.promise);
    const opening = chooser.open(branch);
    const treeSignal = calls.at(-1).args[1].signal;
    const branches = Promise.withResolvers();
    reply('listBranches', branches.promise);
    const refreshing = chooser.refreshBranches();
    const refreshSignal = calls.at(-1).args[2].signal;
    assert.equal(treeSignal.aborted, true);
    assertCode(await opening, 'cancelled');
    tree.reject(new Error('late tree failure'));
    assertCode(await chooser.open(branch), 'branch');
    assert.equal(refreshSignal.aborted, false);
    branches.resolve(gitFailure('rate-limit'));
    assertCode(await refreshing, 'rate-limit');
    assertCode(await chooser.open(branch), 'branch');
    assertExisting();
});

test('a superseded refresh cannot replace the latest branch choices', async t => {
    const { chooser, reply, select, calls, assertExisting } = fixture(t);
    await select();
    const older = Promise.withResolvers();
    reply('listBranches', older.promise);
    const pending = chooser.refreshBranches();
    const { signal } = calls.at(-1).args[2];
    reply('listBranches', { ok: true, branches: [movedBranch] });
    assert.equal((await chooser.refreshBranches()).ok, true);
    assert.equal(signal.aborted, true);
    assertCode(await pending, 'cancelled');
    older.resolve({ ok: true, branches: [branch] });
    await older.promise;

    assertCode(await chooser.open(branch), 'branch');
    reply('pinBranch', { ok: true, pin: movedPin });
    reply('listTree', gitFailure('tree-missing'));
    assertCode(await chooser.open(movedBranch), 'tree-missing');
    assert.equal(calls.at(-1).args[0], movedPin);
    assertExisting();
});

test('another open supersedes a pending tree even if pinning the new choice fails', async t => {
    const { chooser, reply, select, calls, assertExisting } = fixture(t);
    await select();
    const nextBranch = Object.freeze({ name: 'main', sha: '3'.repeat(40) });
    reply('listBranches', { ok: true, branches: [branch, nextBranch] });
    await chooser.refreshBranches();
    const tree = Promise.withResolvers();
    reply('pinBranch', { ok: true, pin });
    reply('listTree', tree.promise);
    const previous = chooser.open(branch);
    const { signal } = calls.at(-1).args[1];
    reply('pinBranch', gitFailure('branch'));
    assertCode(await chooser.open(nextBranch), 'branch');
    assert.equal(signal.aborted, true);
    assertCode(await previous, 'cancelled');
    tree.resolve({ ok: true, entries: [] });
    assertExisting();
});

test('refresh keeps the displayed pin and exact lazy reads until the updated branch is opened', async t => {
    const { chooser, reply, select, calls, display, events } = fixture(t);
    await select();
    const path = 'docs/café #? 100%.txt';
    const bytes = new TextEncoder().encode('\uFEFFone\r\ntwo\r\n');
    const binary = Uint8Array.of(0, 255, 128);
    reply('pinBranch', { ok: true, pin });
    reply('listTree', { ok: true, entries: [
        { path, type: 'file', size: bytes.length },
        { path: 'docs', type: 'dir' }, { path: 'empty-dir', type: 'dir' },
        { path: 'asset.bin', type: 'file', size: binary.length },
        { path: 'empty.txt', type: 'file', size: 0 },
        { path: 'too-big', type: 'file', size: limits.fileBytes + 1 },
        { path: 'link', type: 'symlink' }, { path: 'module', type: 'submodule' },
    ] });
    const { workspace } = await chooser.open(branch);
    assert.equal(display.workspace, workspace);
    assert.equal(workspace.name, 'team/notes');
    assert.equal(workspace.source, 'github');
    assert.equal(workspace.readOnly, true);
    assert.equal(workspace.revision, pin);
    assert.equal(workspace.size, 0);
    assert.deepEqual(events, ['confirm', 'show']);
    assert.deepEqual(calls.map(call => call.method), ['listRepos', 'listBranches', 'pinBranch', 'listTree']);
    assert.equal(calls[2].args[0], branch);
    assert.equal(calls[3].args[0], pin);
    assert.ok(calls[3].args[1].signal instanceof AbortSignal);
    assert.equal(workspace.entries.get(path).size, bytes.length);
    assert.deepEqual([...workspace.entries].map(([name, entry]) => [name, entry.kind]), [
        ['docs', 'directory'], [path, 'file'], ['empty-dir', 'directory'], ['asset.bin', 'file'],
        ['empty.txt', 'file'], ['too-big', 'file'], ['link', 'symlink'], ['module', 'submodule'],
    ]);
    await assert.rejects(saveText(workspace, workspace.entries.get(path), null, 'edit'), /read-only/);
    await assert.rejects(exportZip(workspace), /unavailable for GitHub/);
    for (const unavailable of ['docs', 'empty-dir', 'link', 'module', 'Docs/café #? 100%.txt']) {
        await assert.rejects(workspace.readFile(unavailable), /regular file/);
    }
    assert.equal(calls.length, 4);

    reply('listBranches', { ok: true, branches: [movedBranch] });
    assert.equal((await chooser.refreshBranches()).ok, true);
    assert.equal(display.workspace, workspace);
    assert.equal(workspace.revision, pin);
    assertCode(await chooser.open(branch), 'branch');
    assertCode(await chooser.open({ ...movedBranch }), 'branch');
    assert.deepEqual(events, ['confirm', 'show']);

    const signal = new AbortController().signal;
    for (const [filePath, data] of [[path, bytes], ['asset.bin', binary], ['empty.txt', new Uint8Array()]]) {
        reply('readFile', { ok: true, file: { bytes: data } });
        const blob = await workspace.readFile(filePath, { signal });
        assert.ok(blob instanceof Blob);
        assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), data);
        assert.equal(calls.at(-1).args[0], pin);
        assert.equal(calls.at(-1).args[1], filePath);
        assert.equal(calls.at(-1).args[2].signal, signal);
        if (filePath === path) assert.equal((await readText(blob)).text, 'one\ntwo\n');
    }
    assert.equal(workspace.size, 0);
    assert.equal(workspace.entries.get(path).blob, undefined);
    reply('readFile', gitFailure('file-limit'));
    await assert.rejects(workspace.readFile('too-big'), /limited to 1 MiB/);
    assert.equal(display.workspace, workspace);

    reply('pinBranch', { ok: true, pin: movedPin });
    reply('listTree', { ok: true, entries: [{ path: 'empty.txt', type: 'file', size: 0 }] });
    const opened = await chooser.open(movedBranch);
    assert.equal(opened.workspace, display.workspace);
    assert.equal(opened.workspace.revision, movedPin);
    assert.equal(workspace.revision, pin);
    reply('readFile', { ok: true, file: { bytes: new Uint8Array() } });
    await opened.workspace.readFile('empty.txt');
    assert.equal(calls.at(-1).args[0], movedPin);
    assert.deepEqual(events, ['confirm', 'show', 'confirm', 'show']);
});

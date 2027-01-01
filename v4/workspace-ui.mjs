import { limits, readDirectory, readFolderInput, readText, saveText } from './workspace.mjs';
import { mountGitWorkspace } from './workspace-git-ui.mjs';
import { exportZip, importZip } from './workspace-zip.mjs';

export function mountWorkspace({ focusEditor, focusFiles }) {
    const byId = id => document.getElementById(id);
    const launcher = byId('workspace-open');
    const dialog = byId('workspace-dialog');
    const dialogStatus = byId('workspace-dialog-status');
    const directoryPicker = byId('pick-directory');
    const folderPicker = byId('pick-folder-input');
    const zipPicker = byId('pick-zip');
    const githubPicker = byId('pick-github');
    const gitlabPicker = byId('pick-gitlab');
    const giteaPicker = byId('pick-gitea');
    const folderInput = byId('folder-input');
    const zipInput = byId('zip-input');
    const download = byId('download-zip');
    const close = byId('close-workspace-dialog');
    const sourceStatus = byId('workspace-status');
    const tree = byId('workspace-tree');
    const fileEditor = document.querySelector('.file-editor');
    const emptyEditor = document.querySelector('.editor-canvas');
    const filePath = byId('open-file-path');
    const fileStatus = byId('file-status');
    const content = byId('file-content');
    const save = byId('save-file');
    let workspace;
    let workspaceSummary;
    let current;
    let busy = false;
    let fileBusy = false;
    let zipHasSavedChanges = false;

    directoryPicker.hidden = typeof window.showDirectoryPicker !== 'function';
    folderPicker.hidden = !('webkitdirectory' in folderInput);
    const resetGit = mountGitWorkspace(dialog, { canReplaceWorkspace, showWorkspace: activateWorkspace });

    function dirty() {
        return current?.text && !content.readOnly && content.value !== current.text.text;
    }

    function canReplace() {
        return !dirty() || window.confirm('Discard unsaved edits?');
    }

    function canReplaceWorkspace() {
        if (zipHasSavedChanges) {
            return window.confirm('Discard changes to this ZIP copy and any unsaved edits? To keep saved ZIP changes, make sure the exported ZIP has downloaded.');
        }
        return canReplace();
    }

    function updateSave() {
        save.setAttribute('aria-disabled', !dirty() || fileBusy);
    }

    function showWorkspace(next) {
        workspace = next;
        current = undefined;
        zipHasSavedChanges = false;
        emptyEditor.hidden = false;
        fileEditor.hidden = true;
        content.value = '';
        fileStatus.textContent = '';
        byId('workspace-name').textContent = workspace.name;
        byId('workspace-mode').textContent = workspace.readOnly ? 'Read-only' : workspace.source === 'zip' ? 'ZIP copy' : 'Edit';
        launcher.textContent = 'Workspace options';
        download.disabled = Boolean(workspace.gitProviderName);

        const entries = [...workspace.entries.values()].sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
        const elements = document.createDocumentFragment();
        const lists = new Map([['', elements]]);
        let count = 0;
        for (const entry of entries) {
            const item = document.createElement('li');
            const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/')));
            const name = entry.path.split('/').at(-1);
            lists.get(parent).append(item);
            if (entry.kind === 'directory') {
                const details = document.createElement('details');
                details.open = true;
                const summary = document.createElement('summary');
                summary.textContent = name;
                const children = document.createElement('ul');
                lists.set(entry.path, children);
                details.append(summary, children);
                item.append(details);
            } else {
                if (entry.kind === 'file') count++;
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = name;
                if (parent) button.setAttribute('aria-label', entry.path);
                button.addEventListener('click', () => openFile(entry, button));
                item.append(button);
            }
        }
        tree.replaceChildren(elements);
        tree.hidden = entries.length === 0;
        workspaceSummary = count ? `${count} ${count === 1 ? 'file' : 'files'} loaded` : 'No files in this workspace';
        if (workspace.revision) {
            const { branch, sha } = workspace.revision;
            workspaceSummary += ` · ${branch} (${sha.slice(0, 12)})`;
        }
        sourceStatus.textContent = workspaceSummary;
    }

    async function openFile(entry, button) {
        if (busy || fileBusy) return;
        const gitProvider = workspace.gitProviderName;
        if (current?.entry === entry) {
            if (gitProvider) sourceStatus.textContent = workspaceSummary;
            focusEditor(content.hidden ? filePath : content);
            return;
        }
        fileBusy = true;
        updateSave();
        const sizeKnownTooLarge = entry.size > limits.previewBytes;
        if (gitProvider && entry.kind === 'file' && !sizeKnownTooLarge) {
            sourceStatus.textContent = `Reading ${gitProvider} file…`;
        }
        try {
            const blob = entry.kind === 'file' && !sizeKnownTooLarge ? await workspace.readFile(entry.path) : undefined;
            const text = blob ? await readText(blob) : null;
            if (!canReplace()) return;
            current?.button.removeAttribute('aria-current');
            button.setAttribute('aria-current', 'true');
            current = { entry, button, text };
            emptyEditor.hidden = true;
            fileEditor.hidden = false;
            filePath.textContent = entry.path;
            content.hidden = !text;
            content.readOnly = workspace.readOnly;
            content.value = text?.text ?? '';
            save.hidden = !text || content.readOnly;
            if (text) {
                const readOnlyStatus = gitProvider ? `Read-only ${gitProvider} preview` : 'Read-only folder copy';
                fileStatus.textContent = content.readOnly ? readOnlyStatus : '';
            } else if (entry.kind === 'symlink') {
                fileStatus.textContent = 'Preview is unavailable for symbolic links.';
            } else if (entry.kind === 'submodule') {
                fileStatus.textContent = 'Preview is unavailable for submodules.';
            } else {
                fileStatus.textContent = sizeKnownTooLarge || blob?.size > limits.previewBytes
                    ? 'Preview is limited to files up to 1 MiB.'
                    : 'Preview is available for UTF-8 text files.';
            }
            if (gitProvider) sourceStatus.textContent = workspaceSummary;
            focusEditor(text ? content : filePath);
        } catch {
            sourceStatus.textContent = gitProvider ? `This ${gitProvider} file could not be read. Try opening it again.`
                : 'This file could not be read. Try reopening the workspace.';
        } finally {
            fileBusy = false;
            updateSave();
        }
    }

    function activateWorkspace(next) {
        showWorkspace(next);
        dialog.close();
        focusFiles(launcher);
    }

    async function loadWorkspace(load) {
        await runAction('Opening workspace…', async () => {
            const next = await load();
            if (!canReplaceWorkspace()) {
                dialogStatus.textContent = '';
                return;
            }
            activateWorkspace(next);
        });
    }

    async function runAction(message, action) {
        if (busy) return;
        busy = true;
        resetGit();
        dialogStatus.textContent = message;
        const buttons = [directoryPicker, folderPicker, zipPicker, githubPicker, gitlabPicker, giteaPicker, download, close];
        for (const button of buttons) {
            button.setAttribute('aria-disabled', 'true');
        }
        try {
            await action();
        } catch (error) {
            dialogStatus.textContent = error.name === 'AbortError' ? '' : error.message;
        } finally {
            busy = false;
            for (const button of buttons) {
                button.removeAttribute('aria-disabled');
            }
        }
    }

    launcher.addEventListener('click', () => {
        if (fileBusy || busy) return;
        resetGit();
        dialogStatus.textContent = '';
        dialog.showModal();
        (directoryPicker.hidden ? (folderPicker.hidden ? zipPicker : folderPicker) : directoryPicker).focus();
    });
    close.addEventListener('click', () => {
        if (busy) return;
        resetGit();
        dialog.close();
    });
    dialog.addEventListener('cancel', event => {
        if (busy) event.preventDefault();
        else resetGit();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        resetGit();
        // The launcher may have been hidden by a panel or viewport change.
        if (document.activeElement === document.body) focusFiles(launcher);
    });
    directoryPicker.addEventListener('click', () => loadWorkspace(async () => {
        let root;
        try {
            root = await window.showDirectoryPicker({ mode: 'readwrite' });
        } catch (error) {
            directoryPicker.focus();
            if (error.name === 'AbortError') throw error;
            throw new Error(folderPicker.hidden
                ? 'Folder access is unavailable. You can import a ZIP.'
                : 'Folder access is unavailable. Try opening the folder read-only.');
        }
        return readDirectory(root);
    }));

    for (const [button, input, load] of [
        [folderPicker, folderInput, readFolderInput],
        [zipPicker, zipInput, files => importZip(files[0])],
    ]) {
        button.addEventListener('click', () => {
            if (busy) return;
            resetGit();
            input.click();
        });
        input.addEventListener('change', () => {
            const tooMany = input.files.length > limits.entries;
            const files = tooMany ? [] : [...input.files];
            input.value = '';
            if (tooMany) dialogStatus.textContent = 'The workspace has too many entries.';
            else if (files.length) loadWorkspace(() => load(files));
        });
        input.addEventListener('cancel', () => button.focus());
    }

    download.addEventListener('click', () => runAction('Preparing ZIP…', async () => {
        if (dirty()) throw new Error('Save your file before exporting.');
        const blob = await exportZip(workspace);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = workspace.name + '.zip';
        // An anchor click requests a download. Keep the guard until the workspace is replaced.
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        dialogStatus.textContent = 'ZIP download started.';
    }));

    byId('back-to-files').addEventListener('click', () => {
        const { button } = current;
        for (let folder = button.closest('details'); folder; folder = folder.parentElement.closest('details')) {
            folder.open = true;
        }
        focusFiles(button);
    });
    content.addEventListener('input', () => {
        if (content.readOnly) return;
        updateSave();
        const status = dirty() ? 'Unsaved edits' : '';
        if (status !== fileStatus.textContent) fileStatus.textContent = status;
    });
    save.addEventListener('click', async () => {
        if (fileBusy || !dirty()) return;
        fileBusy = true;
        content.readOnly = true;
        updateSave();
        fileStatus.textContent = 'Saving file…';
        try {
            current.text = await saveText(workspace, current.entry, current.text, content.value);
            if (content.value !== current.text.text) content.value = current.text.text;
            if (workspace.source === 'zip') {
                zipHasSavedChanges = true;
                fileStatus.textContent = 'Saved to ZIP copy. Export ZIP to keep your changes.';
            } else {
                fileStatus.textContent = 'File saved.';
            }
        } catch (error) {
            fileStatus.textContent = error.message;
        } finally {
            content.readOnly = false;
            fileBusy = false;
            updateSave();
        }
    });
}

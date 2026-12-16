import {DEMO_REQUIREMENTS, demoWorkbench, openLiveWorkbench, parseEpicDrafts, connectSampleModel, localWorkbench, epicIssueWeight, projectInGroup, issuesToGitLabMarkdown} from './workbench-services.js';
import {findBlock, sliceLines} from './workbench-excerpt.js';
import {scanEpicSources} from './workbench-epic.js';
import {createBatchPanel} from './workbench-batch-ui.js';

const $ = id => document.getElementById(id);
const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
};
const value = id => $(id).value.trim();
const MAX_INCLUDED = 4;
const portable = document.documentElement.hasAttribute('data-portable');
const MAX_SOURCE = 16000;
let active = demoWorkbench;
let files = [], selected = null, selectedContent = '', fileRequest = 0, busy = false;
let conversation = [], epicLabel = '', contextVersion = 0;
function resetHistory() { conversation = []; ++contextVersion; }
// Until the first GitLab epic or lookup, pasted requirements can reuse the
// workspace's manual selection. Once scoped, even detaching stays isolated.
const context = new Map();
let epicContext = null, coverage = null, cleared = false, epicVersion = 0;
let epicTab = false, lastRequirements = '', lastRef = '', notesVersion = 0, drafting = false;
const epicSources = () => epicContext ?? context;
const sourceTarget = () => epicTab ? epicSources() : context;
const requirementsOnly = () => !active.demo && !!$('epic-requirements-only').checked;
const setStatus = message => { $('status').textContent = message; };
const batch = createBatchPanel({$,el,isBusy:() => busy, capture:() => currentRequest(true),
    run:work => submit(null,work)});

function message(target, from, text, css = '') {
    const item = el('p', null, ('message ' + css).trim());
    item.append(el('strong', from), document.createTextNode(text));
    $(target).append(item);
    item.scrollIntoView({block:'nearest'});
}

function show(which) {
    const review = which === 'review';
    epicTab = !review;
    drawContext();
    $('review').hidden = !review;
    $('epic').hidden = review;
    $('review-tab').setAttribute('aria-pressed', String(review));
    $('epic-tab').setAttribute('aria-pressed', String(!review));
    $('heading').textContent = review ? 'Review the default branch' : 'Turn requirements into issues';
    $('subheading').textContent = review ? 'Check the evidence before deciding what needs fixing.' : 'Keep existing work, evidence gaps, and decisions separate.';
}

function drawFiles() {
    const needle = value('filter').toLowerCase();
    const matches = files.filter(f => f.path.toLowerCase().includes(needle));
    $('file-summary').textContent = matches.length + (matches.length === 1 ? ' file' : ' files') + (matches.length > 100 ? ' · showing first 100' : '');
    const entries = matches.slice(0,100).map(f => {
        const item = el('li');
        const button = el('button', f.path);
        button.type = 'button';
        button.setAttribute('aria-current', String(f.path === selected));
        button.addEventListener('click', () => read(f.path));
        item.append(button);
        return item;
    });
    $('file-list').replaceChildren(...entries);
}

function drawContext() {
    const target = sourceTarget();
    const included = target.has(selected);
    if (!active.demo) {
        $('source-help').textContent = target === epicContext
            ? 'Include files or lines in this Epic only. Review keeps its own selection.'
            : 'Include files or lines for Review'+(epicContext ? '' : ' and pasted requirements')+'. Review sends these and recent turns to '+active.inferenceOrigin+'.';
    }
    $('include-file').textContent = included ? 'Included ✓' : 'Include file';
    $('include-file').setAttribute('aria-pressed', String(included));
    $('include-file').disabled = !selected || !selectedContent;
    $('excerpt-controls').disabled = !selected || !selectedContent;
    // Scoped selections have their own removal controls beside Draft issues.
    const paths = target === context ? [...context.keys()] : [];
    $('included-files').replaceChildren(...paths.map(path => {
        const li = el('li');
        const button = el('button', path+' ×');
        button.type = 'button';
        button.setAttribute('aria-label','Remove '+path+' from model context');
        button.addEventListener('click', () => removeContext(context, path));
        li.append(button);
        return li;
    }));
    drawEvidence();
}

function clearExcerptFields() {
    $('block-name').value = $('from-line').value = $('to-line').value = '';
}

async function read(path) {
    const request = ++fileRequest;
    selected = path;
    selectedContent = '';
    clearExcerptFields();
    $('file-name').textContent = path;
    $('code').textContent = 'Reading pinned source…';
    drawFiles();
    drawContext();
    try {
        const doc = await active.readFile(path);
        if (request !== fileRequest) return;
        const raw = String(doc.content ?? '');
        if (raw.includes('\0')) throw new Error('Binary file cannot be included as review context.');
        selectedContent = raw;
        const numbered = raw.slice(0,MAX_SOURCE).split(/\r\n|\n|\r/).map((line,i) => String(i+1).padStart(4)+'  '+line).join('\n');
        $('code').textContent = numbered + (raw.length > MAX_SOURCE ? '\n… truncated to first '+MAX_SOURCE+' characters' : '');
        drawContext();
    } catch (error) {
        if (request !== fileRequest) return;
        $('code').textContent = 'Could not load this file.';
        setStatus(error.message);
    }
}

function resetState(service, listing) {
    ++fileRequest;
    active = service;
    files = listing.filter(f => f.type === 'file' && typeof f.path === 'string');
    selected = null; selectedContent = ''; resetHistory(); epicLabel = '';
    clearExcerptFields();
    context.clear();
    $('project-name').textContent = active.project;
    $('workspace-kind').textContent = {
        demo:'Demo · no network', sample:'Sample · live model', local:'Local folder · live model',
        gitlab:'Pinned · read-only source'
    }[active.kind];
    $('snapshot-meta').textContent = active.sha ? active.branch + ' @ ' + active.sha.slice(0,12) : 'Untied to a Git commit';
    $('snapshot-meta').title = active.sha || '';
    $('epic-load').hidden = !active.epic;
    $('epic-scope').textContent = active.rootGroup ? '· '+active.rootGroup+' · enter epic number' : '';
    $('source-help').textContent = 'Review the sample or change which files are included. Demo replies never leave your browser.';
    $('epic-source-options').hidden = active.demo;
    $('epic-actions').hidden = active.kind !== 'gitlab';
    $('epic-source-help').textContent = active.kind === 'gitlab'
        ? active.project+' · branch '+active.branch+' · commit '+active.sha.slice(0,12)+' · '+active.model+' at '+active.endpoint+
          '\nLoad epic and Find relevant files replace Epic evidence and send requirements and up to 96 candidate paths to this model. Workbench checks the first 12 KiB of up to 8 pinned files.'+
          '\nDraft issues sends selected source, including up to 4 automatic excerpts of 2 KiB each. Fresh requirements without a selection trigger lookup unless you cleared evidence.'
        : 'Drafts send only the source you include to '+active.inferenceOrigin+'. Automatic lookup is off.';
    $('filter').value = '';
    $('question').value = '';
    $('requirements').value = ['demo','sample'].includes(active.kind) ? DEMO_REQUIREMENTS : '';
    $('epic-ref').value = ['demo','sample'].includes(active.kind) ? '12' : '';
    $('file-name').textContent = '';
    $('code').textContent = 'Choose a file from the snapshot.';
    $('messages').replaceChildren();
    $('epic-notes').value = '';
    resetEpic(false);
    message('messages','Ready',active.demo ? 'Try a review with the included retry example. Demo answers are scripted and no GitLab writes are available.' : 'Choose source files, then ask for a second opinion. Code goes to '+active.inferenceOrigin+'.','empty');
    drawFiles();
    drawContext();
    setStatus(active.demo ? 'Demo data stays in this browser.' : 'Model: '+active.model+' · '+active.inferenceOrigin+' · tokens are not saved');
}

function numbered(content, start = 1) {
    return content.split(/\r\n|\n|\r/).map((line,i) => `${start+i}: ${line}`).join('\n');
}

function payload(target = context) {
    return [...target].map(([path,{content}]) => ({path, content}));
}

function contextChanged(target) {
    if (target === context) resetHistory();
    if (target === epicSources()) {
        ++epicVersion;
        if (busy) setStatus('Selection changed. Review the evidence before drafting.');
    }
    drawContext();
}

function removeContext(target, path) {
    if (!target.delete(path)) return;
    if (target === epicSources() && !target.size) {
        coverage = null;
        cleared = true;
    }
    contextChanged(target);
}

function includeContext(path, content, start = 1) {
    const target = sourceTarget();
    if (!target.has(path) && target.size >= MAX_INCLUDED) {
        setStatus('Include up to '+MAX_INCLUDED+' files or excerpts per request.');
        return;
    }
    target.set(path,{content:numbered(content, start)});
    contextChanged(target);
}
function updateEpicButtons() {
    $('epic-find').disabled = busy || requirementsOnly();
    $('epic-form').querySelector('button:not([type=button])').disabled = busy;
    $('epic-load').querySelector('button:not([type=button])').disabled = busy;
}

async function submit(form, work, isDraft = false) {
    if (busy) return;
    busy = true;
    drafting = isDraft;
    const button = form?.querySelector('button:not([type=button])');
    if (button) button.disabled = true;
    $('connect').disabled = true;
    updateEpicButtons();
    try { await work(); }
    catch (e) { setStatus(e.message || 'The operation failed.'); }
    finally {
        busy = false;
        drafting = false;
        if (button) button.disabled = false;
        $('connect').disabled = false;
        updateEpicButtons();
    }
}

function downloadMarkdown(markdown, filename) {
    const url = URL.createObjectURL(new Blob([markdown+'\n'], {type:'text/markdown'}));
    const link = el('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),30000);
}

function readDraft(card) {
    return {
        title:card.querySelector('[name="title"]').value,
        body:card.querySelector('[name="body"]').value,
        weight:epicIssueWeight(card.querySelector('[name="weight"]').value)
    };
}

function draftCard(issue, index, approvedSource) {
    const section = el('section', null, 'draft');
    const title = el('input');
    const titleLabel = el('label','Issue '+(index+1)+' title');
    title.maxLength = 255;
    title.name = 'title';
    title.value = issue.title;
    titleLabel.append(title);
    const body = el('textarea');
    body.name = 'body';
    const bodyLabel = el('label','Issue '+(index+1)+' body');
    body.value = issue.body + (approvedSource ? '\n\nSource requirements: '+approvedSource : '') +
        '\n\nReview source: '+active.project+(active.sha ? ' @ '+active.sha : ' (local folder; no Git commit)');
    bodyLabel.append(body);
    const project = el('input');
    project.name = 'project';
    const projectLabel = el('label','Target project');
    project.placeholder = 'group/project';
    project.value = active.publish ? active.project : '';
    projectLabel.append(project);
    const weight = el('input');
    const weightLabel = el('label','Weight (whole number)');
    weight.type = 'number';
    weight.name = 'weight';
    weight.min = '1'; weight.step = '1';
    weight.max = '13';
    weight.value = issue.weight ?? '';
    weightLabel.append(weight);
    const parent = el('input');
    parent.name = 'parent';
    parent.type = 'checkbox';
    parent.checked = !!(approvedSource && active.publish);
    const parentLabel = el('label', 'Link to '+approvedSource,'parent-choice');
    parentLabel.prepend(parent);
    parentLabel.hidden = !approvedSource || !active.publish;
    const routing = el('div',null,'draft-routing');
    const weightField = el('div');
    const sizing = el('p', issue.weight_warning || 'Choose 1, 2, 3, 5, 8 or 13. One point = half a workday.', 'weight-guidance');
    sizing.id = 'draft-weight-guidance-'+index;
    weight.setAttribute('aria-describedby',sizing.id);
    weightField.append(weightLabel,sizing);
    if (issue.weight_rationale) {
        const rationale = el('p',issue.weight_rationale,'muted weight-rationale');
        rationale.id = 'draft-weight-rationale-'+index;
        weight.setAttribute('aria-describedby',sizing.id+' '+rationale.id);
        weightField.append(rationale);
    }
    routing.append(projectLabel,weightField);
    const button = el('button',active.publish ? 'Create this issue' : active.demo ? 'Demo · publishing disabled' : 'No GitLab connection');
    button.type = 'button';
    button.disabled = !active.publish;
    const out = el('output');
    const service = active;
    const card = {section,button,title,body,project,weight,parent,approvedSource,locked:false};
    const validateWeight = () => {
        try { epicIssueWeight(weight.value); weight.setAttribute('aria-invalid','false'); }
        catch { weight.setAttribute('aria-invalid','true'); }
        $('draft-export-text').value = '';
        $('draft-export-text').hidden = true;
    };
    validateWeight();
    weight.addEventListener('input',validateWeight);
    for (const field of [title, body]) field.addEventListener('input', () => {
        $('draft-export-text').value = '';
        $('draft-export-text').hidden = true;
    });
    button.addEventListener('click', async () => {
        if (busy || service !== active || card.locked || button.disabled || card.include?.checked ||
            $('drafts').children[index] !== section) return;
        if (!title.value.trim() || !body.value.trim()) { out.textContent = 'Title and body are required.'; return; }
        let approved;
        try {
            approved = {title:title.value,body:body.value,
                project:projectInGroup(project.value,service.rootGroup),
                weight:epicIssueWeight(weight.value),parentRef:parent.checked ? approvedSource : ''};
        } catch (error) { out.textContent = error.message; return; }
        if (!window.confirm(`Create exactly one issue in ${approved.project} at ${service.gitOrigin}?\nWeight: ${approved.weight}\nParent epic: ${approved.parentRef || 'none'}\n\n${approved.title}\n\n${approved.body}`)) return;
        batch.invalidate();
        card.locked = true;
        card.include.disabled = true;
        busy = true;
        button.disabled = true;
        $('connect').disabled = true;
        out.textContent = 'Submitting to GitLab…';
        try {
            const result = await service.publish(approved);
            const link = el('a','Open GitLab issue #'+result.number);
            link.href = result.url;
            link.rel = 'noopener noreferrer';
            out.replaceChildren(link);
            if (result.warnings.length) out.append(el('p',result.warnings.join(' ')));
            button.textContent = 'Created';
        } catch (e) {
            // Unknown network outcomes are not safe to retry automatically.
            if (e.notSubmitted) {
                out.textContent = e.message;
                card.locked = false;
                button.disabled = false;
                card.include.disabled = false;
            } else {
                out.textContent = (e.message || 'Issue creation was not confirmed.') + ' Check GitLab before submitting again.';
                button.textContent = 'Submission unconfirmed';
            }
        } finally { busy = false; $('connect').disabled = false; }
    });
    const download = el('button','Download Markdown');
    download.type = 'button';
    download.addEventListener('click', () => {
        const metadata = [project.value && 'Target project: '+project.value,
            parent.checked && 'Parent epic: '+approvedSource].filter(Boolean).join('\n');
        let draft;
        try { draft = readDraft(section); }
        catch (error) { out.textContent = error.message; return; }
        if (metadata) draft.body = metadata+'\n\n'+draft.body;
        downloadMarkdown(issuesToGitLabMarkdown([draft]).replace(/^## /,'# '),'issue-'+(index+1)+'.md');
    });
    const actions = el('div',null,'draft-actions');
    actions.append(download,button);
    section.append(routing,parentLabel,titleLabel,bodyLabel,actions,out);
    return card;
}

function allDraftMarkdown() {
    return issuesToGitLabMarkdown([...$('drafts').children].map(readDraft));
}

$('copy-drafts').addEventListener('click', async () => {
    const fallback = $('draft-export-text');
    fallback.hidden = true;
    fallback.value = '';
    let markdown;
    try { markdown = allDraftMarkdown(); }
    catch (error) { setStatus(error.message); return; }
    try {
        await navigator.clipboard.writeText(markdown);
        setStatus('Copied all drafts as GitLab Markdown.');
    } catch {
        try { if ($('draft-export-actions').hidden || allDraftMarkdown() !== markdown) return; }
        catch { return; }
        fallback.value = markdown;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        setStatus('Could not copy automatically. Use your copy shortcut to copy the selected Markdown.');
    }
});
$('download-drafts').addEventListener('click', () => {
    try { downloadMarkdown(allDraftMarkdown(),'gitlab-issues.md'); }
    catch (error) { setStatus(error.message); }
});

$('review-tab').onclick = () => show('review');
$('epic-tab').onclick = () => show('epic');
$('filter').oninput = drawFiles;
$('include-file').onclick = () => {
    if (!selected || !selectedContent) return;
    if (sourceTarget().has(selected)) removeContext(sourceTarget(), selected);
    else includeContext(selected,selectedContent.slice(0,MAX_SOURCE));
};
$('find-block').onclick = () => {
    if (!selected || !selectedContent) return;
    const name = value('block-name');
    const block = findBlock(selectedContent,name);
    if (!block) {
        $('from-line').value = $('to-line').value = '';
        setStatus(name ? 'No matching definition found in '+selected+'.' : 'Enter a function or table name.');
        return;
    }
    $('from-line').value = block.start;
    $('to-line').value = block.end;
    setStatus('Found '+name+' on lines '+block.start+'–'+block.end+'.');
};
$('include-lines').onclick = () => {
    if (!selected || !selectedContent) return;
    const start = $('from-line').valueAsNumber;
    const end = $('to-line').valueAsNumber;
    try {
        const content = sliceLines(selectedContent,start,end);
        if (content.length > MAX_SOURCE) throw new Error('Choose a range of up to '+MAX_SOURCE+' characters.');
        includeContext(selected+'#L'+start+'-L'+end,content,start);
    } catch (error) {
        setStatus(error.message);
    }
};
function updateSource() {
    const source = value('workspace-source');
    $('git-fields').hidden = $('git-fields').disabled = source !== 'gitlab';
    $('local-field').hidden = source !== 'local';
    $('local-picker').required = source === 'local';
    $('sample-note').hidden = source !== 'sample';
    $('connect-submit').textContent = {gitlab:'Pin default branch',sample:'Use sample with model',local:'Open folder'}[source];
}
$('workspace-source').onchange = updateSource;
$('connect').onclick = () => { $('connect-error').textContent = ''; updateSource(); $('connections').showModal(); };
$('cancel-connect').onclick = () => $('connections').close();
$('connections').addEventListener('close',() => {
    $('git-token').value = $('llm-key').value = $('local-picker').value = '';
});
async function openWorkspace(next) {
    resetState(next,await next.listFiles());
    if (['demo','sample'].includes(next.kind)) {
        await read('src/retry.js');
        context.set('src/retry.js',{content:numbered(selectedContent.slice(0,MAX_SOURCE))});
        const test = await next.readFile('tests/retry.test.js');
        context.set('tests/retry.test.js',{content:numbered(test.content)});
        drawContext();
    }
}
$('reset-demo').onclick = async () => {
    if (busy) return;
    await openWorkspace(demoWorkbench);
    $('connections').close();
};
$('connect-form').onsubmit = event => {
    event.preventDefault();
    $('connect-error').textContent = '';
    return submit(event.currentTarget,async () => {
        const source = value('workspace-source');
        const cfg = {llm:value('llm-url'), model:value('llm-model'), llmKey:value('llm-key')};
        try {
            let next;
            if (source === 'sample') next = connectSampleModel(cfg);
            else if (source === 'local') next = localWorkbench([...$('local-picker').files],cfg);
            else next = await openLiveWorkbench({...cfg, git:value('git-url'), project:value('git-project'),
                gitToken:value('git-token')});
            await openWorkspace(next);
            $('connections').close();
        } catch (e) { $('connect-error').textContent = e.message; }
    });
};
if (portable) {
    $('connect').hidden = $('classic-link').hidden = true;
    $('portable-note').hidden = false;
    document.querySelector('.brand').removeAttribute('href');
}
$('review-form').onsubmit = event => {
    event.preventDefault();
    const question = value('question');
    if (!question || !context.size) { setStatus('Enter a question and include a source file first.'); return; }
    return submit(event.currentTarget, async () => {
        const version = contextVersion;
        setStatus(active.demo ? 'Reading the demo answer…' : 'Waiting for '+active.inferenceOrigin+'…');
        const answer = await active.ask('review',question,payload(),conversation);
        message('messages','You',question);
        message('messages',active.demo ? 'Demo reviewer' : 'Reviewer',answer);
        if (version === contextVersion) conversation = [...conversation,{role:'user',content:question},{role:'assistant',content:answer.slice(0,8000)}].slice(-6);
        if (value('question') === question) $('question').value = '';
        setStatus('Review returned. No changes were made in GitLab.');
    });
};

function resetEvidence(scoped, suppressLookup = false) {
    ++epicVersion;
    epicContext = scoped ? new Map() : null;
    coverage = null;
    cleared = suppressLookup;
    lastRequirements = value('requirements');
    lastRef = value('epic-ref');
}

function resetEpic(scoped, suppressLookup = false) {
    resetEvidence(scoped, suppressLookup);
    batch.show(active,[]);
    $('assessment').replaceChildren();
    $('drafts').replaceChildren();
    $('draft-export-actions').hidden = $('draft-export-text').hidden = true;
    $('draft-export-text').value = '';
}

function evidenceSummary() {
    if (requirementsOnly()) return 'Requirements only by choice. No lookup or source will be sent.';
    const count = epicSources().size;
    if (!coverage) {
        if (count) return count+' manually included · partial coverage.';
        if (cleared) return 'Evidence cleared. Draft will use requirements only until you add source or find relevant files.';
        return active.kind === 'gitlab' ? 'No evidence selected. Find relevant files to preview before drafting.' : 'No source included.';
    }
    const {scanned, attempted, eligible, shortlisted, selection, status} = coverage;
    let summary = 'Partial coverage · '+shortlisted+' paths shortlisted. Read prefixes of '+scanned+' of '+eligible+' eligible files.';
    if (coverage.fallback) summary += ' Model selection failed. Used deterministic fallback requiring path and content matches.';
    if (selection === 'denied') summary += ' Access denied.';
    else if (selection === 'model') summary += ' Model selection.';
    if (status === 'unavailable') summary += ' Source unavailable.';
    else if (attempted > scanned) summary += ' Could not read '+(attempted-scanned)+' file(s).';
    if (!count) summary += ' No usable excerpts. Draft will use requirements only.';
    return summary+' This partial check cannot rule out existing work.';
}

function drawEvidence() {
    const only = requirementsOnly();
    $('epic-evidence').textContent = active.demo ? '' : evidenceSummary();
    const items = [];
    if (!only && !active.demo) {
        for (const [path,{content, kind}] of epicSources()) {
            const start = parseInt(content,10);
            const end = start + content.split('\n').length - 1;
            const range = start === end ? 'line '+start : 'lines '+start+'–'+end;
            const provenance = kind === 'opening' ? 'model pick · opening only, no term match'
                : kind === 'match' ? coverage.selection+' · matching lines' : 'manual';
            const li = el('li');
            const details = el('details');
            details.append(el('summary',path+' · '+range+' · '+provenance),el('pre',content));
            const remove = el('button','Remove');
            remove.type = 'button';
            remove.setAttribute('aria-label','Remove '+path+' from issue drafts');
            remove.onclick = () => {
                if (!epicContext && active.kind === 'gitlab') epicContext = new Map(context);
                removeContext(epicSources(),path);
            };
            li.append(details,remove);
            items.push(li);
        }
    }
    $('epic-files').replaceChildren(...items);
}

// Guard each async boundary, including the gap between ranking and raw reads.
function currentRequest(forDraft = false) {
    const version = epicVersion, service = active, ref = value('epic-ref');
    const requirements = value('requirements'), only = requirementsOnly();
    const notes = $('epic-notes').value, revision = notesVersion;
    return () => version === epicVersion && service === active && ref === value('epic-ref') &&
        requirements === value('requirements') && only === requirementsOnly() &&
        (!forDraft || (revision === notesVersion && notes === $('epic-notes').value));
}

function syncEpicInputs() {
    const detached = lastRef !== value('epic-ref');
    if (!detached && lastRequirements === value('requirements')) return;
    if (detached) { epicLabel = ''; $('epic-notes').value = ''; }
    resetEpic(!!epicContext, cleared);
    drawContext();
    setStatus(detached ? 'Epic detached. Load an epic or edit the requirements.'
        : 'Requirements changed. Review the evidence before drafting.');
}

$('epic-notes').addEventListener('input', () => {
    batch.invalidate();
    // Also invalidate a pending Draft if notes change and then change back.
    ++notesVersion;
    if (drafting) setStatus('Draft instructions changed. Submit Draft again to use the current notes.');
});
$('requirements').addEventListener('input', syncEpicInputs);
$('epic-ref').addEventListener('input', syncEpicInputs);
$('epic-requirements-only').onchange = () => {
    batch.invalidate();
    ++epicVersion;
    if (busy) setStatus('Source preference changed. Check the evidence before drafting.');
    updateEpicButtons();
    drawEvidence();
};
$('epic-clear').onclick = () => {
    syncEpicInputs();
    resetEvidence(true, true);
    drawContext();
    setStatus('Epic evidence cleared. Review selection unchanged.');
};

async function findEvidence(forDraft = false) {
    const service = active;
    const requirements = value('requirements');
    if (!requirements || requirementsOnly() || service.kind !== 'gitlab') return false;
    resetEvidence(true);
    const current = currentRequest(forDraft);
    drawContext();
    $('epic-evidence').textContent = 'Selecting paths and checking pinned source…';
    const result = await scanEpicSources(files, requirements, path => {
        if (!current()) throw new Error('Selection changed.');
        return service.readPrefix(path);
    }, service.selectPaths);
    if (!current()) {
        drawEvidence();
        return false;
    }
    coverage = result.grounding;
    for (const {path, content, kind} of result.files) epicContext.set(path,{content, kind});
    drawContext();
    return true;
}

$('epic-load').onsubmit = event => {
    event.preventDefault();
    const ref = value('epic-ref');
    return submit(event.currentTarget, async () => {
        epicLabel = '';
        $('epic-notes').value = '';
        resetEpic(active.kind === 'gitlab');
        drawContext();
        setStatus('Loading epic…');
        const current = currentRequest();
        const epic = await active.epic(ref);
        if (!current()) return;
        epicLabel = epic.ref;
        $('requirements').value = (epic.title+'\n\n'+epic.description).slice(0,12000);
        lastRequirements = value('requirements');
        setStatus('Loaded '+epic.ref+'. Review the requirements and evidence before drafting.');
        if (!requirementsOnly() && active.kind === 'gitlab') await findEvidence();
    });
};

$('epic-find').onclick = () => {
    if (!value('requirements')) { setStatus('Enter requirements first.'); return; }
    return submit($('epic-form'), async () => {
        syncEpicInputs();
        if (await findEvidence()) setStatus('Lookup complete. Review the evidence before drafting.');
    });
};

$('epic-form').onsubmit = event => {
    event.preventDefault();
    const requirements = value('requirements');
    if (!requirements) { setStatus('Enter requirements first.'); return; }
    return submit(event.currentTarget, async () => {
        syncEpicInputs();
        const service = active;
        const only = requirementsOnly();
        const notes = $('epic-notes').value;
        if (notes.length > 2000) { setStatus('Draft instructions must be at most 2,000 characters.'); return; }
        if (!only && !epicSources().size && !cleared && !coverage && service.kind === 'gitlab') {
            if (!await findEvidence(true)) return;
        }
        const current = currentRequest(true);
        const approvedSource = epicLabel;
        const sources = only ? [] : payload(epicSources());
        const grounding = only || (cleared && !sources.length) ? {status:'requirements_only'}
            : coverage ? {...coverage, included:[...epicSources().values()].map(item => item.kind || 'manual')} : undefined;
        drawEvidence();
        setStatus(service.demo ? 'Preparing a demo draft…' : 'Waiting for '+service.inferenceOrigin+'…');
        const reply = await service.ask('epic',requirements,sources,[],grounding,notes);
        if (!current()) return;
        const result = parseEpicDrafts(reply);
        $('assessment').replaceChildren();
        message('assessment','Assessment',result.assessment);
        const cards = result.issues.map((issue,index) => draftCard(issue,index,approvedSource));
        $('drafts').replaceChildren(...cards.map(card => card.section));
        batch.show(service,cards);
        $('draft-export-actions').hidden = result.issues.length === 0;
        $('draft-export-text').hidden = true;
        setStatus(result.issues.length+' draft(s) prepared. Nothing was created in GitLab.');
    },true);
};
try {
    await openWorkspace(active);
} catch (error) { setStatus(error.message); }

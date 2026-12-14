import {DEMO_REQUIREMENTS, demoWorkbench, openLiveWorkbench, parseDrafts, connectSampleModel, localWorkbench, issueWeight, projectInGroup, issuesToGitLabMarkdown} from './workbench-services.js';
import {findBlock, sliceLines} from './workbench-excerpt.js';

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
const context = new Map();
const setStatus = message => { $('status').textContent = message; };

function message(target, from, text, css = '') {
    const item = el('p', null, ('message ' + css).trim());
    item.append(el('strong', from), document.createTextNode(text));
    $(target).append(item);
    item.scrollIntoView({block:'nearest'});
}

function show(which) {
    const review = which === 'review';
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
    const included = context.has(selected);
    $('include-file').textContent = included ? 'Included ✓' : 'Include file';
    $('include-file').setAttribute('aria-pressed', String(included));
    $('include-file').disabled = !selected || !selectedContent;
    $('excerpt-controls').disabled = !selected || !selectedContent;
    $('included-files').replaceChildren(...[...context.keys()].map(path => {
        const li = el('li');
        const button = el('button', path+' ×');
        button.type = 'button';
        button.setAttribute('aria-label','Remove '+path+' from model context');
        button.addEventListener('click', () => { context.delete(path); resetHistory(); drawContext(); });
        li.append(button);
        return li;
    }));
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
    $('source-help').textContent = active.demo
        ? 'Review the sample or change which files are included. Demo replies never leave your browser.'
        : 'Only included files, excerpts, and recent review turns go to ' + active.inferenceOrigin + '.';
    $('filter').value = '';
    $('question').value = '';
    $('requirements').value = ['demo','sample'].includes(active.kind) ? DEMO_REQUIREMENTS : '';
    $('epic-ref').value = ['demo','sample'].includes(active.kind) ? '12' : '';
    $('file-name').textContent = '';
    $('code').textContent = 'Choose a file from the snapshot.';
    $('messages').replaceChildren();
    $('assessment').replaceChildren();
    $('drafts').replaceChildren();
    $('draft-export-actions').hidden = $('draft-export-text').hidden = true;
    message('messages','Ready',active.demo ? 'Try a review with the included retry example. Demo answers are scripted and no GitLab writes are available.' : 'Choose source files, then ask for a second opinion. Code goes to '+active.inferenceOrigin+'.','empty');
    drawFiles();
    drawContext();
    setStatus(active.demo ? 'Demo data stays in this browser.' : 'Model: '+active.model+' · '+active.inferenceOrigin+' · tokens are not saved');
}

function payload() {
    return [...context].map(([path,{content,start}]) => ({
        path,
        content:content.split(/\r\n|\n|\r/).map((line,i) => `${start+i}: ${line}`).join('\n')
    }));
}

function includeContext(path, content, start = 1) {
    if (!context.has(path) && context.size >= MAX_INCLUDED) {
        setStatus('Include up to '+MAX_INCLUDED+' files or excerpts per request.');
        return;
    }
    context.set(path,{content,start});
    resetHistory();
    drawContext();
}
async function submit(form, work) {
    if (busy) return;
    busy = true;
    const button = form.querySelector('button:not([type=button])');
    button.disabled = true;
    $('connect').disabled = true;
    try { await work(); }
    catch (e) { setStatus(e.message || 'The operation failed.'); }
    finally { busy = false; button.disabled = false; $('connect').disabled = false; }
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
        weight:card.querySelector('[name="weight"]').value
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
    const projectLabel = el('label','Target project');
    project.placeholder = 'group/project';
    project.value = active.publish ? active.project : '';
    projectLabel.append(project);
    const weight = el('input');
    const weightLabel = el('label','Weight (whole number)');
    weight.type = 'number';
    weight.name = 'weight';
    weight.min = '0'; weight.step = '1';
    weight.max = String(active.publish ? 2147483647 : Number.MAX_SAFE_INTEGER);
    weight.value = issue.weight ?? '';
    weightLabel.append(weight);
    const parent = el('input');
    parent.type = 'checkbox';
    parent.checked = !!(approvedSource && active.publish);
    const parentLabel = el('label', 'Link to '+approvedSource,'parent-choice');
    parentLabel.prepend(parent);
    parentLabel.hidden = !approvedSource || !active.publish;
    const routing = el('div',null,'draft-routing');
    const weightField = el('div');
    weightField.append(weightLabel);
    if (issue.weight_rationale) {
        const rationale = el('p',issue.weight_rationale,'muted weight-rationale');
        rationale.id = 'draft-weight-rationale-'+index;
        weight.setAttribute('aria-describedby',rationale.id);
        weightField.append(rationale);
    }
    routing.append(projectLabel,weightField);
    const button = el('button',active.publish ? 'Create this issue' : active.demo ? 'Demo · publishing disabled' : 'No GitLab connection');
    button.type = 'button';
    button.disabled = !active.publish;
    const out = el('output');
    const service = active;
    button.addEventListener('click', async () => {
        if (busy || service !== active) return;
        if (!title.value.trim() || !body.value.trim()) { out.textContent = 'Title and body are required.'; return; }
        let approved;
        try {
            approved = {title:title.value,body:body.value,
                project:projectInGroup(project.value,service.rootGroup),
                weight:issueWeight(weight.value),parentRef:parent.checked ? approvedSource : ''};
        } catch (error) { out.textContent = error.message; return; }
        if (!window.confirm(`Create exactly one issue in ${approved.project} at ${service.gitOrigin}?\nWeight: ${approved.weight}\nParent epic: ${approved.parentRef || 'none'}\n\n${approved.title}\n\n${approved.body}`)) return;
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
                button.disabled = false;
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
        const draft = readDraft(section);
        if (metadata) draft.body = metadata+'\n\n'+draft.body;
        downloadMarkdown(issuesToGitLabMarkdown([draft]).replace(/^## /,'# '),'issue-'+(index+1)+'.md');
    });
    const actions = el('div',null,'draft-actions');
    actions.append(download,button);
    section.append(routing,parentLabel,titleLabel,bodyLabel,actions,out);
    return section;
}

function allDraftMarkdown() {
    return issuesToGitLabMarkdown([...$('drafts').children].map(readDraft));
}

$('copy-drafts').addEventListener('click', async () => {
    const markdown = allDraftMarkdown();
    const fallback = $('draft-export-text');
    fallback.hidden = true;
    try {
        await navigator.clipboard.writeText(markdown);
        setStatus('Copied all drafts as GitLab Markdown.');
    } catch {
        if ($('draft-export-actions').hidden || allDraftMarkdown() !== markdown) return;
        fallback.value = markdown;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        setStatus('Could not copy automatically. Use your copy shortcut to copy the selected Markdown.');
    }
});
$('download-drafts').addEventListener('click', () => downloadMarkdown(allDraftMarkdown(),'gitlab-issues.md'));

$('review-tab').onclick = () => show('review');
$('epic-tab').onclick = () => show('epic');
$('filter').oninput = drawFiles;
$('include-file').onclick = () => {
    if (!selected || !selectedContent) return;
    if (context.delete(selected)) { resetHistory(); drawContext(); }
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
        context.set('src/retry.js',{content:selectedContent.slice(0,MAX_SOURCE),start:1});
        const test = await next.readFile('tests/retry.test.js');
        context.set('tests/retry.test.js',{content:test.content,start:1});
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
$('epic-ref').addEventListener('input', () => {
    if (!value('epic-ref')) {
        epicLabel = '';
        setStatus('Epic detached. The requirements text is ready to edit.');
    }
});
$('epic-load').onsubmit = event => {
    event.preventDefault();
    const ref = value('epic-ref');
    return submit(event.currentTarget, async () => {
        const epic = await active.epic(ref);
        if (value('epic-ref') !== ref) return;
        epicLabel = epic.ref;
        $('requirements').value = (epic.title+'\n\n'+epic.description).slice(0,12000);
        setStatus('Loaded '+epic.ref+'. Review the requirements before asking for drafts.');
    });
};

$('epic-form').onsubmit = event => {
    event.preventDefault();
    const requirements = value('requirements');
    const approvedSource = epicLabel;
    if (!requirements) { setStatus('Enter requirements first.'); return; }
    return submit(event.currentTarget, async () => {
        setStatus(active.demo ? 'Preparing a demo draft…' : 'Waiting for '+active.inferenceOrigin+'…');
        const result = parseDrafts(await active.ask('epic',requirements,payload()));
        $('assessment').replaceChildren();
        message('assessment','Assessment',result.assessment);
        $('drafts').replaceChildren(...result.issues.map((issue,index) => draftCard(issue,index,approvedSource)));
        $('draft-export-actions').hidden = result.issues.length === 0;
        $('draft-export-text').hidden = true;
        setStatus(result.issues.length+' draft(s) prepared. Nothing was created in GitLab.');
    });
};
try {
    await openWorkspace(active);
} catch (error) { setStatus(error.message); }

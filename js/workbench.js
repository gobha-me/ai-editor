import {DEMO_REQUIREMENTS, demoWorkbench, openLiveWorkbench, parseDrafts} from './workbench-services.js';

const $ = id => document.getElementById(id);
const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
};
const value = id => $(id).value.trim();
const MAX_INCLUDED = 4;
const MAX_SOURCE = 16000;
let active = demoWorkbench;
let files = [], selected = null, selectedContent = '', fileRequest = 0, busy = false;
let conversation = [], epicLabel = '';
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
    $('included-files').replaceChildren(...[...context.keys()].map(path => {
        const li = el('li');
        const button = el('button', path+' ×');
        button.type = 'button';
        button.setAttribute('aria-label','Remove '+path+' from model context');
        button.addEventListener('click', () => { context.delete(path); conversation = []; drawContext(); });
        li.append(button);
        return li;
    }));
}

async function read(path) {
    const request = ++fileRequest;
    selected = path;
    selectedContent = '';
    $('file-name').textContent = path;
    $('code').textContent = 'Reading pinned source…';
    drawFiles();
    drawContext();
    try {
        const doc = await active.readFile(path);
        if (request !== fileRequest) return;
        const raw = String(doc.content ?? '');
        if (raw.includes('\0')) throw new Error('Binary file cannot be included as review context.');
        selectedContent = raw.slice(0,MAX_SOURCE);
        const numbered = selectedContent.split('\n').map((line,i) => String(i+1).padStart(4)+'  '+line).join('\n');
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
    selected = null; selectedContent = ''; conversation = []; epicLabel = '';
    context.clear();
    $('project-name').textContent = active.project;
    $('workspace-kind').textContent = active.demo ? 'Demo · no network' : 'Pinned · read-only source';
    $('snapshot-meta').textContent = active.branch + ' @ ' + active.sha.slice(0,12);
    $('snapshot-meta').title = active.sha;
    $('filter').value = '';
    $('question').value = '';
    $('requirements').value = active.demo ? DEMO_REQUIREMENTS : '';
    $('epic-ref').value = active.demo ? 'relay/planning&12' : '';
    $('file-name').textContent = '';
    $('code').textContent = 'Choose a file from the snapshot.';
    $('messages').replaceChildren();
    $('assessment').replaceChildren();
    $('drafts').replaceChildren();
    message('messages','Ready',active.demo ? 'Try a review with the included retry example. Demo answers are scripted and no GitLab writes are available.' : 'Choose source files, then ask for a second opinion. Code goes to '+active.inferenceOrigin+'.','empty');
    drawFiles();
    drawContext();
    setStatus(active.demo ? 'Demo data stays in this browser.' : 'Model: '+active.model+' · '+active.inferenceOrigin+' · tokens are not saved');
}

function payload() {
    return [...context].map(([path,content]) => ({path,content:content.split('\n').map((l,i)=>`${i+1}: ${l}`).join('\n')}));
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

function draftCard(issue, index, approvedSource) {
    const section = el('section', null, 'draft');
    const title = el('input');
    const titleLabel = el('label','Issue '+(index+1)+' title');
    title.maxLength = 255;
    title.value = issue.title;
    titleLabel.append(title);
    const body = el('textarea');
    const bodyLabel = el('label','Issue '+(index+1)+' body');
    body.value = issue.body + (approvedSource ? '\n\nSource requirements: '+approvedSource : '') +
        '\n\nReview snapshot: '+active.project+' @ '+active.sha;
    bodyLabel.append(body);
    const button = el('button',active.demo ? 'Demo · publishing disabled' : 'Create this issue');
    button.type = 'button';
    button.disabled = active.demo;
    const out = el('output');
    const service = active;
    button.addEventListener('click', async () => {
        if (busy || service !== active) return;
        if (!title.value.trim() || !body.value.trim()) { out.textContent = 'Title and body are required.'; return; }
        const approved = {title:title.value,body:body.value};
        if (!window.confirm(`Create exactly one issue in ${service.project} at ${service.gitOrigin}?\n\n${approved.title}\n\n${approved.body}`)) return;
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
            button.textContent = 'Created';
        } catch (e) {
            // Unknown network outcomes are not safe to retry automatically.
            out.textContent = (e.message || 'Issue creation was not confirmed.') + ' Check GitLab before submitting again.';
            button.textContent = 'Submission unconfirmed';
        } finally { busy = false; $('connect').disabled = false; }
    });
    section.append(titleLabel,bodyLabel,button,out);
    return section;
}

$('review-tab').onclick = () => show('review');
$('epic-tab').onclick = () => show('epic');
$('filter').oninput = drawFiles;
$('include-file').onclick = () => {
    if (!selected || !selectedContent) return;
    if (context.has(selected)) { context.delete(selected); conversation = []; }
    else if (context.size >= MAX_INCLUDED) { setStatus('Include up to '+MAX_INCLUDED+' files per request.'); return; }
    else context.set(selected,selectedContent);
    drawContext();
};
$('connect').onclick = () => { $('connect-error').textContent = ''; $('connections').showModal(); };
$('cancel-connect').onclick = () => { $('git-token').value = $('llm-key').value = ''; $('connections').close(); };
$('connections').addEventListener('close',() => { $('git-token').value = $('llm-key').value = ''; });
$('connect-form').onsubmit = event => {
    event.preventDefault();
    $('connect-error').textContent = '';
    return submit(event.currentTarget,async () => {
        try {
            const next = await openLiveWorkbench({git:value('git-url'), project:value('git-project'),
                gitToken:value('git-token'), llm:value('llm-url'), model:value('llm-model'), llmKey:value('llm-key')});
            resetState(next,await next.listFiles());
            $('connections').close();
        } catch (e) { $('connect-error').textContent = e.message; }
    });
};
$('review-form').onsubmit = event => {
    event.preventDefault();
    const question = value('question');
    if (!question || !context.size) { setStatus('Enter a question and include a source file first.'); return; }
    return submit(event.currentTarget, async () => {
        const answer = await active.ask('review',question,payload(),conversation);
        message('messages','You',question);
        message('messages',active.demo ? 'Demo reviewer' : 'Reviewer',answer);
        conversation = [...conversation,{role:'user',content:question},{role:'assistant',content:answer.slice(0,8000)}].slice(-6);
        $('question').value = '';
        setStatus('Review returned. No changes were made in GitLab.');
    });
};
$('epic-load').onsubmit = event => {
    event.preventDefault();
    const ref = value('epic-ref');
    return submit(event.currentTarget, async () => {
        const epic = await active.epic(ref);
        epicLabel = ref;
        $('requirements').value = (epic.title+'\n\n'+epic.description).slice(0,12000);
        setStatus('Loaded '+ref+'. Review the requirements before asking for drafts.');
    });
};
$('requirements').addEventListener('input',() => { epicLabel = ''; });
$('epic-form').onsubmit = event => {
    event.preventDefault();
    const requirements = value('requirements');
    const approvedSource = epicLabel;
    if (!requirements || !context.size) { setStatus('Enter requirements and include at least one source file.'); return; }
    return submit(event.currentTarget, async () => {
        const result = parseDrafts(await active.ask('epic',requirements,payload()));
        $('assessment').replaceChildren();
        message('assessment','Assessment',result.assessment);
        $('drafts').replaceChildren(...result.issues.map((issue,index) => draftCard(issue,index,approvedSource)));
        setStatus(result.issues.length+' draft(s) prepared. Nothing was created in GitLab.');
    });
};
try {
    resetState(active,await active.listFiles());
    await read('src/retry.js');
    context.set('src/retry.js',selectedContent);
    const test = await active.readFile('tests/retry.test.js');
    context.set('tests/retry.test.js',test.content);
    drawContext();
} catch (error) { setStatus(error.message); }

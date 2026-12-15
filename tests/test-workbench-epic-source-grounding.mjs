import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connectWorkbench, descendants} from './fixtures/audit-workbench.mjs';
import {scanEpicSources} from '../js/workbench-epic.js';

const pinned = 'a'.repeat(40);
const source = 'src/delivery-cancellation.js';
const spec = 'tests/queue.test.js';
const secret = 'src/delivery-cancellation.secret.js';
const title = 'Delivery cancellation';
const description = 'Extend delivery cancellation with a timeout.';
const completion = content => Response.json({choices:[{message:{content}}]});
const picks = paths => completion(JSON.stringify({paths}));

test('GitLab Epic selection, inspection, drafting and reset through the Workbench forms', async t => {
    const reads = [], calls = [], order = [];
    let trees = 0, pendingReply;
    let rank = () => picks([source]);
    let raw = path => new Response(path === source
        ? 'const delivery = {}\nexport function cancelDelivery(signal) {\n  return signal.aborted;\n}\n'
        : 'check(queue.stop());\n');
    const wb = await connectWorkbench(t, {respond(url, init) {
        if (url.origin === 'https://llm.example') {
            const body = JSON.parse(init.body);
            const input = JSON.parse(body.messages.at(-1).content);
            calls.push({url:url.href, headers:init.headers, body, input});
            if ('paths' in input) {
                order.push('rank');
                return rank();
            }
            order.push('ask');
            if (pendingReply) return pendingReply.promise;
            return completion(JSON.stringify({
                assessment:'Timeout coverage is uncertain.',
                issues:[{title:'Cover delivery timeout',body:'Add a timeout test.',weight:3}]
            }));
        }
        if (url.pathname === '/api/graphql') {
            order.push('load');
            const first = JSON.parse(init.body).variables.iid === '42';
            return Response.json({data:{namespace:{workItem:{
                workItemType:{name:'Epic'}, title:first ? title : 'Carousel pagination',
                features:{description:{description:first ? description : 'Show page controls.'}}
            }}}});
        }
        if (url.pathname.endsWith('/repository/tree')) {
            trees++;
            assert.equal(url.searchParams.get('ref'), pinned);
            return Response.json([source, spec, 'index.js', secret, 'vendor/delivery.js',
                'src/../escape.js', 'src/%2e%2e/escape.js', 'src/image.png', source].map(path => ({type:'blob', path})));
        }
        if (url.pathname.endsWith('/raw')) {
            const path = decodeURIComponent(url.pathname.split('/repository/files/')[1].slice(0,-4));
            reads.push({method:init.method, url:url.href});
            order.push(path);
            return raw(path);
        }
    }});
    const {get} = wb;
    const load = async ref => {
        get('epic-ref').value = ref;
        await get('epic-ref').dispatch('input');
        await get('epic-load').dispatch('submit');
    };
    const find = () => get('epic-find').click();
    const draft = async () => {
        await get('epic-form').dispatch('submit');
        return calls.at(-1).input;
    };
    const evidence = () => [...descendants(get('epic-files'))].map(node => node.textContent).join('\n');
    const manual = {path:'index.js',content:'1: console.log(1);'};

    await get('epic-tab').click();
    await wb.includeSource();
    await get('review-tab').click();
    get('question').value = 'Review the example';
    await get('review-form').dispatch('submit');
    assert.deepEqual(calls.at(-1).input.files, [manual]);
    await get('epic-tab').click();
    get('requirements').value = 'Pasted request';
    await get('requirements').dispatch('input');
    assert.deepEqual((await draft()).files,[manual]);
    assert.equal(calls.length,2);
    assert.match(get('epic-source-help').textContent, /org\/repo.*main.*aaaaaaaaaaaa.*https:\/\/llm.example\/v1\/chat\/completions/);
    order.length = 0;
    await load('42');
    assert.deepEqual(order, ['load','rank',source]);
    assert.equal(get('drafts').children.length,0);
    assert.equal(get('requirements').value,title+'\n\n'+description);
    assert.equal(get('epic-find').disabled,false);
    assert.match(evidence(),/src\/delivery-cancellation.js · lines 1–4/);
    assert.doesNotMatch(evidence(),/index.js/);
    const ranking = calls.at(-1);
    assert.equal(ranking.url,'https://llm.example/v1/chat/completions');
    assert.equal(ranking.body.model,'fixture');
    assert.equal(ranking.body.messages.length,2);
    assert.match(ranking.body.messages[0].content,/untrusted.*allowlist/i);
    assert.deepEqual(ranking.input,{requirements:get('requirements').value,paths:[source,'index.js',spec]});
    assert.doesNotMatch(JSON.stringify(ranking),/fake-audit-token|PRIVATE-TOKEN|console.log|cancelDelivery|Review the example/i);

    await wb.includeSource();
    assert.match(evidence(),/index.js · line 1 · manual/);
    rank = () => picks(['../outside.js', secret, 'bogus.js', source, source, spec, null]);
    await find();
    assert.deepEqual(order, ['load','rank',source,'rank',source,spec]);
    assert.deepEqual(reads,[source,source,spec].map(path => ({
        method:'GET',url:'https://gitlab.example/api/v4/projects/org%2Frepo/repository/files/'+encodeURIComponent(path)+'/raw?ref='+pinned
    })));
    assert.match(evidence(), /2: export function cancelDelivery/);
    assert.match(evidence(), /tests\/queue.test.js · line 1 · model pick · opening only/);
    assert.doesNotMatch(evidence(), /bogus|secret|index.js/);
    assert.match(get('epic-evidence').textContent,/2 of 3 eligible/);
    const selected = await draft();
    assert.equal(calls.length,5);
    assert.equal(calls.at(-1).url,ranking.url);
    assert.equal(selected.snapshot,pinned);
    assert.equal(selected.grounding.selection,'model');
    assert.deepEqual(selected.grounding.included,['match','opening']);
    assert.deepEqual(selected.files.map(file => file.path),[source,spec]);
    for (const file of selected.files) assert.ok(evidence().includes(file.content));
    assert.equal(selected.files[1].content,'1: check(queue.stop());');
    const fields = [...descendants(get('drafts'))];
    assert.equal(fields.find(node => node.name === 'weight')?.value,3);
    assert.match(fields.find(node => node.name === 'body')?.value,/Source requirements: org&42/);

    const remove = [...descendants(get('epic-files'))].find(node => node['aria-label']?.includes(spec));
    await remove.click();
    assert.deepEqual((await draft()).files,[selected.files[0]]);
    await get('epic-clear').click();
    const before = calls.length;
    assert.deepEqual((await draft()).files,[]);
    assert.equal(calls.length,before+1);
    assert.equal(reads.length,3);
    assert.equal(evidence(),'');
    await wb.includeSource();
    get('from-line').valueAsNumber = get('to-line').valueAsNumber = 1;
    await get('include-lines').click();
    assert.deepEqual((await draft()).files,[manual,{...manual,path:'index.js#L1-L1'}]);

    for (const failure of [
        () => completion('here is {"paths":["tests/queue.test.js"]}'),
        () => picks([secret,'../bad.js','unlisted.js']),
        () => new Response('private provider detail',{status:503})
    ]) {
        rank = failure;
        await find();
        assert.match(get('epic-evidence').textContent,/deterministic fallback/i);
        const fallback = await draft();
        assert.equal(fallback.grounding.fallback,true);
        assert.deepEqual(fallback.files,[selected.files[0]]);
    }
    // Explicitly choosing no files does not trigger a second lookup.
    rank = () => picks([]);
    await find();
    const empty = await draft();
    assert.equal(empty.grounding.fallback,false);
    assert.deepEqual(empty.files,[]);
    rank = () => completion('invalid');
    await find();
    assert.match(evidence(),/cancelDelivery/);
    const afterA = reads.length;
    await load('43');
    assert.equal(get('drafts').children.length,0);
    assert.equal(get('assessment').children.length,0);
    assert.equal(evidence(),'');
    const unrelated = await draft();
    assert.equal(unrelated.grounding.status,'no_hits');
    assert.equal(unrelated.grounding.fallback,true);
    assert.deepEqual(unrelated.files,[]);
    assert.doesNotMatch(JSON.stringify(unrelated),/delivery|index.js|private provider detail/i);
    assert.equal(reads.length,afterA);
    assert.match([...descendants(get('drafts'))].find(node => node.name === 'body').value,/org&43/);

    get('epic-requirements-only').checked = true;
    await get('epic-requirements-only').dispatch('change');
    const beforeOnly = calls.length;
    await load('42');
    await find();
    const only = await draft();
    assert.deepEqual(only.files,[]);
    assert.equal(only.grounding.status,'requirements_only');
    assert.equal(calls.length,beforeOnly+1);
    assert.equal(reads.length,afterA);
    get('epic-requirements-only').checked = false;
    await get('epic-requirements-only').dispatch('change');

    rank = () => new Response(null,{status:401});
    await find();
    assert.equal(reads.length,afterA);
    assert.equal((await draft()).grounding.selection,'denied');
    rank = () => picks([source,spec]);
    const normalRaw = raw;
    raw = path => path === source ? new Response(null,{status:403}) : normalRaw(path);
    await find();
    assert.deepEqual((await draft()).files,[]);
    raw = normalRaw;

    // Editing, detaching or clearing invalidates in-flight work, including
    // the implicit selection on Draft. No further call can use the old text.
    let finish;
    rank = () => new Promise(resolve => { finish = resolve; });
    const pending = find();
    get('epic-ref').value = '';
    await get('epic-ref').dispatch('input');
    const beforeStale = reads.length;
    finish(picks([source]));
    await pending;
    assert.equal(reads.length,beforeStale);
    assert.equal(evidence(),'');
    assert.equal(get('drafts').children.length,0);
    get('requirements').value = 'Delivery with cancellation';
    await get('requirements').dispatch('input');
    const pendingDraft = draft();
    const beforeEdit = calls.length;
    get('requirements').value = 'New text';
    await get('requirements').dispatch('input');
    finish(picks([source]));
    await pendingDraft;
    assert.equal(calls.length,beforeEdit);
    assert.equal(reads.length,beforeStale);
    assert.equal(evidence(),'');
    assert.equal(get('drafts').children.length,0);

    rank = () => picks([source]);
    get('requirements').value = 'Pasted delivery requirements';
    await get('requirements').dispatch('input');
    const implicit = await draft();
    assert.deepEqual(order.slice(-3),['rank',source,'ask']);
    assert.deepEqual(implicit.files,[selected.files[0]]);
    assert.equal([...descendants(get('drafts'))].some(node => node.type === 'checkbox' && node.checked),false);
    pendingReply = Promise.withResolvers();
    const oldDraft = draft();
    get('requirements').value = 'Changed during draft';
    await get('requirements').dispatch('input');
    pendingReply.resolve(completion(JSON.stringify({assessment:'obsolete',issues:[]})));
    await oldDraft;
    pendingReply = null;
    assert.equal(get('assessment').children.length,0);
    assert.equal(get('drafts').children.length,0);
    assert.equal(evidence(),'');

    const started = Promise.withResolvers();
    raw = () => new Promise(resolve => { finish = resolve; started.resolve(); });
    const pendingRead = find();
    await started.promise;
    await get('epic-clear').click();
    finish(normalRaw(source));
    await pendingRead;
    assert.equal(evidence(),'');
    assert.deepEqual((await draft()).files,[]);
    raw = normalRaw;
    await find();
    assert.match(evidence(),/delivery-cancellation/);
    await [...descendants(get('epic-files'))].find(node => node.tagName === 'button').click();
    const afterRemoval = calls.length;
    assert.deepEqual((await draft()).files,[]);
    assert.equal(calls.length,afterRemoval+1);
    await get('review-tab').click();
    get('question').value = 'Still reviewing';
    await get('review-form').dispatch('submit');
    assert.deepEqual(calls.at(-1).input,{snapshot:pinned,questionOrRequirements:'Still reviewing',files:[manual]});
    assert.equal(trees,1);
});

test('shortlist and excerpt caps hold even when the model returns excessive or unoffered picks', async () => {
    const listing = Array.from({length:200}, (_,i) => ({path:'src/delivery-'+i+'界'.repeat(80)+'.js'}));
    const reads = [];
    let offered;
    const result = await scanEpicSources(listing,'Delivery',async path => {
        reads.push(path);
        return 'const delivery = 1;\n'+'界'.repeat(600)+'\n'+'界'.repeat(600);
    }, async (_,paths) => {
        offered = paths;
        return JSON.stringify({paths:[listing.at(-1).path,...paths.slice(0,16)]});
    });
    assert.ok(offered.length <= 96 && Buffer.byteLength(JSON.stringify(offered)) <= 12*1024);
    assert.ok(!offered.includes(listing.at(-1).path));
    assert.deepEqual(reads,offered.slice(0,8));
    assert.equal(result.files.length,4);
    assert.ok(result.files.every(file => Buffer.byteLength(file.content) <= 2048));
});

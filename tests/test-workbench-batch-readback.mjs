import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connectWorkbench,descendants} from './fixtures/audit-workbench.mjs';

const nodes = root => [...descendants(root)];
const text = root => [root,...nodes(root)].map(node => node.textContent).join('\n');
const button = (root,label) => nodes(root).find(n => n.tagName === 'button' && n.textContent === label);
const named = (root,name) => root.querySelector('[name="'+name+'"]');
const change = async (field,value) => {
    if (field.type === 'checkbox') field.checked = value;
    else field.value = String(value);
    await field.dispatch('change');
};

test('actual Workbench reconciles lost link responses with explicit GETs and preflights known rejections',async t => {
    const writes = [], reads = [];
    let applied = false, createCount = 0, postCount = 0, mode = 'lost', readMode = 'distractors';
    const exact = {project_id:801,iid:7,link_type:'blocks'};
    const distractors = [{...exact,project_id:999},{...exact,link_type:'is_blocked_by'},
        {...exact,link_type:'relates_to'},null,{project_id:801,iid:'7',link_type:'blocks'}];
    const {get} = await connectWorkbench(t,{respond(url,init) {
        if (url.origin === 'https://llm.example') return Response.json({choices:[{message:{content:JSON.stringify({
            assessment:'Two projects',issues:[1,2].map(i => ({title:'Draft '+i,body:'Body '+i,weight:3}))
        })}}]});
        if (init.method === 'POST' && url.pathname.endsWith('/issues')) {
            writes.push(url.href);
            createCount++;
            return Response.json({project_id:createCount % 2 ? 302 : 801,iid:7,weight:3},{status:201});
        }
        if (url.pathname.endsWith('/links')) {
            assert.equal(url.pathname,'/api/v4/projects/302/issues/7/links');
            if (init.method === 'POST') {
                writes.push(url.href);
                postCount++;
                assert.equal(url.search,'?target_project_id=801&target_issue_iid=7&link_type=blocks');
                if (mode === 'lost') {
                    applied = true; // GitLab applied the relationship; the HTTP response was lost.
                    return Promise.reject(new TypeError('response lost'));
                }
                if (mode === 'gateway') {
                    applied = true;
                    return new Response(null,{status:502});
                }
                if (mode === 'rejected') return new Response(null,{status:403});
                return Response.json({source_issue:{project_id:302,iid:7},target_issue:exact,link_type:'blocks'});
            }
            reads.push({url,init});
            assert.equal(init.method,'GET');
            if (readMode === 'error') return new Response(null,{status:503});
            if (readMode === 'lost') return Promise.reject(new TypeError('read lost'));
            return Response.json(readMode === 'exact' && applied ? [...distractors,exact] : distractors,
                {headers:{'X-Next-Page':'2'}});
        }
    }});
    get('requirements').value = 'Two approved issues in distinct projects.';
    await get('requirements').dispatch('input');
    const preview = get('batch-preview'), results = get('batch-results');
    const addLink = async (from,to,type) => {
        await get('batch-add').click();
        const row = get('batch-links').children.at(-1);
        for (const [name,value] of Object.entries({from,to,type})) await change(named(row,name),value);
        return row;
    };
    const draft = async () => {
        get('epic-requirements-only').checked = true;
        await get('epic-form').dispatch('submit');
        const cards = get('drafts').children;
        for (const card of cards) await change(named(card,'batch'),true);
        await change(named(cards[1],'project'),'org/second');
        return cards;
    };
    const submit = async () => {
        await get('batch-stage').click();
        await button(preview,'Confirm batch').click();
    };
    const check = () => button(results,'Check unconfirmed links');
    const retry = () => button(results,'Review failed links');
    const cards = await draft();
    await addLink(2,1,'is_blocked_by');
    const duplicate = await addLink(1,2,'blocks');
    await get('batch-stage').click();
    assert.match(get('batch-message').textContent,/remove.*duplicate.*Issue 1.*Issue 2/i);
    assert.ok(!button(preview,'Confirm batch'));
    assert.deepEqual([createCount,postCount,reads.length],[0,0,0]);
    await button(duplicate,'Remove').click();
    await get('batch-stage').click();
    assert.equal(text(preview).match(/Issue 1 blocks Issue 2/g)?.length,1);
    await button(preview,'Confirm batch').click();
    assert.deepEqual([createCount,postCount,reads.length],[2,1,0]);
    assert.equal(applied,true);
    assert.match(text(results),/Issue 1 blocks Issue 2.*unconfirmed/);
    assert.ok(!retry(),'unknown write result never offers a POST retry');
    assert.ok(cards.every(card => named(card,'batch').disabled));
    assert.ok(check(),'visible explicit read-only recovery');
    const snapshot = [...writes];
    for (const negative of ['distractors','error','lost']) {
        readMode = negative;
        await check().click();
        assert.match(text(results),/unconfirmed.*inspect.*GitLab/i);
        assert.doesNotMatch(text(results),/confirmed by read-back/);
        assert.deepEqual(writes,snapshot);
        assert.ok(!retry());
    }
    const lastCheck = check();
    readMode = 'exact';
    await lastCheck.click();
    assert.match(text(results),/Issue 1 blocks Issue 2.*confirmed by read-back/);
    await lastCheck.click();
    assert.deepEqual(writes,snapshot);
    assert.deepEqual([createCount,postCount,reads.length],[2,1,4]);
    assert.ok(!check() || check().disabled);
    for (const {url,init} of reads) {
        assert.equal(url.href,'https://gitlab.example/api/v4/projects/302/issues/7/links?per_page=100&page=1');
        assert.equal(init.headers['PRIVATE-TOKEN'],'fake-audit-token');
        assert.equal(init.credentials,'omit');
        assert.equal(init.redirect,'error');
        assert.ok(init.signal instanceof AbortSignal);
        assert.equal(init.body,undefined);
    }

    // A gateway result is equally unconfirmed; a failed/negative read never authorizes a POST.
    mode = 'gateway';
    readMode = 'distractors';
    await draft();
    await addLink(1,2,'blocks');
    await submit();
    const gatewayWrites = [...writes];
    await check().click();
    readMode = 'error';
    await check().click();
    assert.deepEqual(writes,gatewayWrites);
    assert.ok(!retry());
    readMode = 'exact';
    await check().click();

    // Known non-write rejection still needs confirmation and a successful GET before any POST.
    mode = 'rejected';
    await draft();
    await addLink(1,2,'blocks');
    await submit();
    assert.ok(retry());
    const rejectedWrites = [...writes], beforeReads = reads.length;
    await retry().click();
    await button(preview,'Dismiss').click();
    assert.deepEqual(writes,rejectedWrites);
    assert.equal(reads.length,beforeReads);
    await retry().click();
    readMode = 'error';
    await button(preview,'Confirm links only').click();
    assert.deepEqual(writes,rejectedWrites);
    assert.match(text(results),/preflight blocked.*inspect.*GitLab/i);
    assert.ok(retry(),'a blocked GET may be explicitly checked again');
    await retry().click();
    readMode = 'exact';
    await button(preview,'Confirm links only').click();
    assert.deepEqual(writes,rejectedWrites,'preflight exact match skips duplicate POST');
    assert.match(text(results),/confirmed by read-back/);
    assert.ok(!retry());

    await draft();
    await addLink(1,2,'blocks');
    await submit();
    const beforeRetry = [createCount,postCount,reads.length];
    await retry().click();
    readMode = 'distractors';
    mode = 'success';
    await button(preview,'Confirm links only').click();
    assert.deepEqual([createCount,postCount,reads.length],[beforeRetry[0],beforeRetry[1]+1,beforeRetry[2]+1]);
    assert.match(text(results),/Issue 1 blocks Issue 2 — confirmed\./);
    assert.ok(!retry());
});

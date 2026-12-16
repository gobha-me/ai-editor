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
const created = (project_id,iid,weight = 3) => Response.json({project_id,iid,weight,epic:{id:250}},{status:201});
const linked = (a,b) => Response.json({source_issue:{project_id:a[0],iid:a[1]},target_issue:{project_id:b[0],iid:b[1]},link_type:'blocks'});

test('connected Workbench stages, guards, submits and retries only reviewed links in the current workspace',async t => {
    const requests = [], writes = [], replies = [];
    let count = 6;
    const {get} = await connectWorkbench(t,{respond(url,init) {
        requests.push(url.href);
        if (url.origin === 'https://llm.example') return Response.json({choices:[{message:{content:JSON.stringify({
            assessment:'Check these',issues:Array.from({length:count},(_,i) => ({title:'Draft '+(i+1),body:'Body '+(i+1),weight:3}))
        })}}]});
        if (url.pathname === '/api/v4/groups/org/epics/42') return Response.json({iid:42,id:250});
        if (init.method === 'GET' && url.pathname.endsWith('/links')) return Response.json([]);
        if (init.method === 'POST' && /\/(issues|links)$/.test(url.pathname)) {
            writes.push([url.href,init.body && JSON.parse(init.body)]);
            return replies.shift()?.();
        }
    }});
    const panel = get('batch-panel'), preview = get('batch-preview'), results = get('batch-results');
    const cards = () => get('drafts').children;
    const field = (id,name) => named(cards()[id-1],name);
    const select = id => change(field(id,'batch'),true);
    const stage = () => get('batch-stage').click();
    const confirm = () => button(preview,'Confirm batch');
    const retry = () => button(results,'Review failed links');
    const addLink = async (a,b,type='blocks') => {
        await get('batch-add').click();
        const row = get('batch-links').children.at(-1);
        await change(named(row,'from'),a);
        await change(named(row,'type'),type);
        await change(named(row,'to'),b);
        return row;
    };
    const draft = () => get('epic-form').dispatch('submit');
    assert.equal(panel.hidden,true);
    get('epic-requirements-only').checked = true;
    get('epic-ref').value = '42';
    await get('epic-load').dispatch('submit');
    await draft();
    assert.equal(panel.hidden,false);
    const before = requests.length;
    assert.ok(cards().every(card => !named(card,'batch').checked));
    await stage();
    assert.ok(!confirm());
    for (const id of [4,3,2,1]) await select(id);
    await change(field(2,'project'),' org/sub/other ');
    await change(field(2,'weight'),8);
    await change(field(2,'parent'),false);
    await change(field(1,'body'),'First\n   /weight 13');
    await stage();
    assert.match(get('batch-message').textContent,/slash command/);
    assert.ok(!confirm());
    await change(field(1,'body'),' First  \n\n    example\n ');
    const first = await addLink(2,1,'is_blocked_by');
    await addLink(2,3);
    await addLink(1,4);
    const invalid = await addLink(4,1);
    await stage();
    assert.match(get('batch-message').textContent,/cycle/i);
    assert.ok(!confirm());
    await change(named(invalid,'to'),5);
    await stage();
    assert.ok(!confirm());
    await button(invalid,'Remove').click();
    await stage();
    assert.match(text(preview),/https:\/\/gitlab.example/);
    assert.match(text(preview),/Issue 1 blocks Issue 2/);
    assert.match(text(preview),/org\/sub\/other.*8.*none/);
    assert.match(text(preview),/org\/repo.*3.*org&42/);
    assert.ok(nodes(preview).some(n => n.textContent === 'First  \n\n    example'));
    const dismissed = confirm();
    await button(preview,'Dismiss').click();
    await dismissed.click();
    await stage();
    const edited = confirm();
    await field(1,'body').dispatch('input');
    await edited.click();
    assert.ok(!confirm());
    await stage();
    field(2,'weight').value = '5';
    await confirm().click();
    assert.ok(!confirm());
    field(2,'weight').value = '8';
    await stage();
    const stale = confirm();
    await change(named(first,'type'),'blocks');
    await stale.click();
    await change(named(first,'type'),'is_blocked_by');
    await stage();
    const swapped = confirm();
    cards().reverse();
    await swapped.click();
    cards().reverse();
    assert.equal(requests.length,before,'no writes, reads, model calls or probes before approval');

    const pending = Promise.withResolvers();
    replies.push(() => pending.promise,() => created(801,71,8),() => new Response(null,{status:403}),
        () => created(302,33),() => new Response(null,{status:403}),() => linked([302,19],[302,33]));
    await stage();
    const submit = confirm();
    const single = button(cards()[0],'Create this issue');
    const running = submit.click();
    await submit.click();
    await stage();
    await single.click();
    await new Promise(resolve => setImmediate(resolve)); // Parent ID lookup precedes the first issue POST.
    assert.equal(writes.length,1);
    assert.ok(field(1,'batch').disabled && field(2,'project').disabled);
    field(2,'title').value = 'Late edit';
    pending.resolve(created(302,19));
    await running;
    const base = 'https://gitlab.example/api/v4/projects/';
    const link = base+'302/issues/19/links?target_project_id=801&target_issue_iid=71&link_type=blocks';
    const body = i => 'Body '+i+'\n\nSource requirements: org&42\n\nReview source: org/repo @ '+'a'.repeat(40);
    assert.deepEqual(writes,[
        [base+'org%2Frepo/issues',{title:'Draft 1',description:'First  \n\n    example',weight:3,epic_id:250}],
        [base+'org%2Fsub%2Fother/issues',{title:'Draft 2',description:body(2),weight:8}],
        [base+'org%2Frepo/issues',{title:'Draft 3',description:body(3),weight:3,epic_id:250}],
        [base+'org%2Frepo/issues',{title:'Draft 4',description:body(4),weight:3,epic_id:250}],
        [link,undefined],[base+'302/issues/19/links?target_project_id=302&target_issue_iid=33&link_type=blocks',undefined]
    ]);
    assert.match(text(results),/Issue 3.*rejected.*403/i);
    assert.match(text(results),/Issue 2 blocks Issue 3.*skipped/i);
    assert.match(text(results),/Issue 1 blocks Issue 2.*rejected.*403/i);
    assert.match(text(results),/Issue 1 blocks Issue 4 — confirmed\./);
    assert.ok(nodes(results).some(n => n.href === 'https://gitlab.example/org/sub/other/-/issues/71'));
    assert.ok(cards().slice(0,4).every(card => named(card,'batch').disabled));
    await retry().click();
    assert.match(text(preview),/org\/sub\/other#71/);
    assert.doesNotMatch(text(preview),/Issue 4|Issue 3/);
    await button(preview,'Dismiss').click();
    await retry().click();
    const staleRetry = button(preview,'Confirm links only');
    await field(5,'body').dispatch('input');
    await staleRetry.click();
    await retry().click();
    const again = button(preview,'Confirm links only');
    assert.equal(writes.length,6);
    replies.push(() => linked([302,19],[801,71]));
    await again.click();
    await again.click();
    assert.deepEqual(writes.slice(6),[[link,undefined]]);
    assert.match(text(results),/403/);
    assert.match(text(results),/Issue 1 blocks Issue 2 — confirmed\./);
    assert.ok(!retry());

    const old = window.confirm;
    t.after(() => { window.confirm = old; });
    window.confirm = () => false;
    await button(cards()[4],'Create this issue').click();
    assert.equal(writes.length,7,'declined individual confirmation submits nothing');
    assert.equal(field(5,'batch').disabled,false);
    window.confirm = () => true;
    for (const id of [5,6]) {
        replies.push(() => id === 5 ? created(302,88) : new Response(null,{status:503}));
        await button(cards()[id-1],'Create this issue').click();
        assert.equal(field(id,'batch').disabled,true);
        await select(id);
        await stage();
        assert.ok(!confirm());
    }
    assert.equal(writes.length,9);
    await get('copy-drafts').click();
    assert.match(get('draft-export-text').value,/\/weight 8/);
    assert.doesNotMatch(get('draft-export-text').value,/\/blocks|is_blocked_by/);

    // A new set of cards must not erase prior outcomes or reuse their IDs.
    await draft();
    assert.match(text(results),/403/);
    for (const id of [1,2,3,4,5,6]) await select(id);
    for (const id of [2,3,4,5,6]) await addLink(1,id);
    replies.push(() => created(302,41),() => created(undefined,42),() => created(302,43),
        () => created(302,44),() => new Response(null,{status:422}),() => created(302,46),
        () => linked([302,41],[302,999]),() => new Response(null,{status:409}),() => Promise.reject(new Error('timeout')));
    await stage();
    await confirm().click();
    assert.equal(writes.length,18);
    const second = text(results.children.at(-1));
    assert.match(second,/Issue 5.*rejected/i);
    assert.match(second,/Issue 1 blocks Issue 2.*skipped/i);
    assert.match(second,/Issue 1 blocks Issue 5.*skipped/i);
    for (const id of [3,4,6]) assert.match(second,new RegExp('Issue 1 blocks Issue '+id+'.*unconfirmed.*Check GitLab','i'));
    assert.ok(!retry());

    // Ambiguous creates (including conflicting mappings and HTTP 202) have a
    // separate stop-before-next-write regression in test-workbench-batch-ambiguity.

    count = 1;
    await draft();
    await select(1);
    await stage();
    replies.push(() => created(302,501));
    await confirm().click();
    assert.equal(writes.length,19,'zero links allowed');
    count = 0;
    await draft();
    assert.equal(panel.hidden,true);
    count = 1;
    await draft();
    await select(1);
    await stage();
    const oldWorkspace = confirm();
    await get('reset-demo').click();
    await oldWorkspace.click();
    await draft();
    assert.equal(panel.hidden,true);
    assert.ok(!field(1,'batch'));
    for (const kind of ['sample','local']) {
        get('workspace-source').value = kind;
        get('local-picker').files = [{webkitRelativePath:'folder/index.js'}];
        await get('connect-form').dispatch('submit');
        assert.equal(get('connect-error').textContent,'');
        get('requirements').value = 'Fresh requirements';
        await draft();
        assert.equal(panel.hidden,true);
        assert.ok(!field(1,'batch'));
        await stage();
        assert.ok(!confirm());
    }
    assert.equal(writes.length,19);
});

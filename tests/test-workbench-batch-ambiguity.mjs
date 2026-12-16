import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connectWorkbench,descendants} from './fixtures/audit-workbench.mjs';

const text = root => [root,...descendants(root)].map(node => node.textContent).join('\n');
const button = (root,label) => [...descendants(root)].find(n => n.tagName === 'button' && n.textContent === label);
const named = (root,name) => root.querySelector('[name="'+name+'"]');
const created = (project_id,iid) => Response.json({project_id,iid,weight:3},{status:201});

test('ambiguous issue results stop remaining creates and every link, retaining earlier outcomes',async t => {
    const writes = [], replies = [];
    const {get} = await connectWorkbench(t,{respond(url,init) {
        if (url.origin === 'https://llm.example') return Response.json({choices:[{message:{content:JSON.stringify({
            assessment:'Ordered',issues:[1,2,3,4].map(i => ({title:'Draft '+i,body:'Body '+i,weight:3}))
        })}}]});
        if (init.method === 'POST' && /\/(issues|links)$/.test(url.pathname)) {
            writes.push(url.href);
            assert.ok(replies.length,'no unplanned write');
            return replies.shift()();
        }
    }});
    get('requirements').value = 'Four ordered issues.';
    await get('requirements').dispatch('input');
    const preview = get('batch-preview'), results = get('batch-results');
    const run = async (responses,projects = []) => {
        get('epic-requirements-only').checked = true;
        await get('epic-form').dispatch('submit');
        const cards = get('drafts').children;
        for (const [i,card] of cards.entries()) {
            named(card,'batch').checked = true;
            if (projects[i]) named(card,'project').value = projects[i];
        }
        for (const to of [2,3,4]) {
            await get('batch-add').click();
            const row = get('batch-links').children.at(-1);
            named(row,'from').value = '1';
            named(row,'to').value = String(to);
        }
        const before = writes.length;
        replies.push(...responses);
        await get('batch-stage').click();
        await button(preview,'Confirm batch').click();
        assert.equal(replies.length,0);
        assert.equal(writes.length,before+responses.length);
        const log = results.children.at(-1);
        assert.equal(text(log).match(/Issue 1 blocks Issue [234].*skipped.*not attempted/g)?.length,3);
        assert.ok(!button(log,'Review failed links'));
        assert.ok(!button(log,'Check unconfirmed links'));
        assert.ok(cards.every(card => named(card,'batch').disabled));
        assert.match(text(log),/locked/i,'explain conservative locking of untouched cards');
        return text(log);
    };
    // First create 503: no second create or link, including after attempts to recover.
    let log = await run([() => new Response(null,{status:503})]);
    assert.match(log,/Issue 1.*unconfirmed.*503/);
    for (const id of [2,3,4]) assert.match(log,new RegExp('Issue '+id+'.*skipped.*not attempted'));
    const before = writes.length;
    await get('batch-stage').click();
    for (const card of get('drafts').children) {
        const locked = [...descendants(card)].find(n => n.tagName === 'button' && /^Batch .*see results/.test(n.textContent));
        assert.ok(locked?.disabled);
        await locked.click();
    }
    assert.equal(writes.length,before,'recovery cannot retry issue POSTs');

    for (const unknown of [() => Promise.reject(new TypeError('lost')),
        () => created(302,undefined),() => created(302,'7'),
        () => created(302,Number.MAX_SAFE_INTEGER+1),
        () => Response.json({project_id:302,iid:7},{status:202}),
        () => new Response('bad JSON',{status:201}),() => new Response(null,{status:409})]) {
        log = await run([() => created(302,1),unknown]);
        assert.match(log,/Issue 1.*confirmed /);
        assert.match(log,/Issue 2.*unconfirmed/);
        assert.match(log,/Issue 3.*skipped.*not attempted/);
    }
    // Stop at the first contradictory response, including identity and project mapping conflicts.
    for (const [first,second,projects] of [[created(302,61),created(302,61),[]],
        [created(801,62),created(802,63),['org/second','org/second']],
        [created(302,64),created(302,65),['org/second','org/third']]]) {
        log = await run([() => first,() => second],projects);
        assert.equal(log.match(/unconfirmed\. Conflicting/g)?.length,2);
        assert.match(log,/Issue 3.*skipped.*not attempted/);
    }
    assert.match(text(results.children[1]),/Issue 1.*confirmed /,'earlier batch outcomes remain visible');
});

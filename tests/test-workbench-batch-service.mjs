import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openLiveWorkbench} from '../js/workbench-services.js';

async function setup(t) {
    const calls = [], replies = [];
    const cfg = {git:'https://gitlab.example/site/api/v4', project:'org/repo', gitToken:'fake-token',
        llm:'https://llm.example/v1', model:'fixture'};
    t.mock.method(globalThis,'fetch',async (input,init) => {
        if (input.endsWith('/org%2Frepo')) return Response.json({default_branch:'main'});
        if (input.endsWith('/branches/main')) return Response.json({name:'main', commit:{id:'a'.repeat(40)}});
        calls.push({input,init});
        return replies.shift();
    });
    const service = await openLiveWorkbench(cfg);
    const other = await openLiveWorkbench(cfg);
    cfg.git = 'https://elsewhere.example';
    cfg.gitToken = 'edited';
    const publish = async (project_id,iid,project='org/repo') => {
        replies.push(Response.json({project_id,iid,weight:3}));
        return service.publish({project,title:'Title',body:'Body',weight:3});
    };
    return {calls,replies,service,other,publish};
}

test('only the original session can link confirmed numeric create results, including across projects',async t => {
    const {calls,replies,service,other,publish} = await setup(t);
    const a = await publish(92,31), b = await publish(71,31,'org/sub/two');
    assert.equal(a.projectId,92);
    assert.equal(b.projectId,71);
    assert.equal(b.url,'https://gitlab.example/site/org/sub/two/-/issues/31');
    assert.throws(() => a.number = 32);
    await assert.rejects(other.linkBlocks(a,b));
    await assert.rejects(service.linkBlocks({...a},b));
    await assert.rejects(service.linkBlocks(a,a));
    for (const id of [undefined,0,-1,2.1,'92',Number.MAX_SAFE_INTEGER+1]) {
        const missing = await publish(id,17);
        assert.equal(missing.number,17);
        assert.equal(missing.projectId,undefined);
        await assert.rejects(service.linkBlocks(a,missing));
    }
    for (const iid of [undefined,0,'31',Number.MAX_SAFE_INTEGER+1]) await assert.rejects(publish(92,iid));
    assert.ok(calls.every(call => call.input.endsWith('/issues')));
    replies.push(Response.json({source_issue:{project_id:92,iid:31},target_issue:{project_id:71,iid:31},link_type:'blocks'}));
    await service.linkBlocks(a,b);
    const {input,init} = calls.at(-1);
    assert.equal(input,'https://gitlab.example/site/api/v4/projects/92/issues/31/links?target_project_id=71&target_issue_iid=31&link_type=blocks');
    assert.equal(init.method,'POST');
    assert.equal(init.headers['PRIVATE-TOKEN'],'fake-token');
    assert.equal(init.credentials,'omit');
    assert.equal(init.redirect,'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.body,undefined);
});

test('link confirmation checks both endpoints and direction, only explicit rejections are retryable',async t => {
    const {replies,service,publish} = await setup(t);
    const a = await publish(92,31), b = await publish(92,57);
    const valid = {id:93,source_issue:{project_id:92,iid:31},target_issue:{project_id:92,iid:57},link_type:'blocks'};
    const link = () => service.linkBlocks(a,b);
    for (const invalid of [{source_issue:{project_id:92,iid:30}},{target_issue:{project_id:92,iid:58}},
        {source_issue:{project_id:93,iid:31}},{target_issue:{project_id:93,iid:57}},
        {link_type:'is_blocked_by'}, {target_issue:null}]) {
        replies.push(Response.json({...valid,...invalid}));
        await assert.rejects(link(),e => !e.rejected);
    }
    replies.push(Response.json(valid,{status:202}),new Response('bad json',{status:201}));
    await assert.rejects(link(),e => !e.rejected);
    await assert.rejects(link(),e => !e.rejected);
    for (const status of [400,404,408,409,500,503]) {
        replies.push(new Response(null,{status}));
        await assert.rejects(link(),e => !e.rejected);
    }
    for (const status of [401,403,405,422,429]) {
        replies.push(new Response(null,{status}));
        await assert.rejects(link(),{rejected:true});
    }
    replies.push(Response.json(valid,{status:201}));
    await link();
});

test('read-back is one pinned GET for two original handles and confirms only the exact relative blocks entry',async t => {
    const {calls,replies,service,other,publish} = await setup(t);
    const a = await publish(92,7), b = await publish(71,7,'org/sub/two');
    const missing = await publish(undefined,8);
    const before = calls.length;
    for (const [connection,source,target] of [[other,a,b],[service,{...a},b],
        [service,a,a],[service,a,missing]]) {
        await assert.rejects(connection.checkBlocks(source,target));
    }
    assert.equal(calls.length,before);
    const exact = {project_id:71,iid:7,link_type:'blocks'};
    for (const row of [{...exact,project_id:99},{...exact,iid:8},{...exact,iid:'7'},
        {...exact,project_id:'71'},{...exact,link_type:'is_blocked_by'},
        {...exact,link_type:'relates_to'},null,{},
        {source_issue:{project_id:92,iid:7},target_issue:exact,link_type:'blocks'}]) {
        replies.push(Response.json([row]));
        assert.equal(await service.checkBlocks(a,b),false);
    }
    replies.push(Response.json([exact],{headers:{'X-Next-Page':'2'}}));
    assert.equal(await service.checkBlocks(a,b),true,'a positive match suffices even on a partial page');
    replies.push(Response.json([],{headers:{'X-Next-Page':'2'}}));
    assert.equal(await service.checkBlocks(a,b),false,'false is no match on this page, never proof of absence');
    for (const response of [Response.json({}),Response.json(Array(101).fill(exact)),
        new Response('bad json'),new Response(null,{status:503})]) {
        replies.push(response);
        await assert.rejects(service.checkBlocks(a,b));
    }
    for (const {input,init} of calls.slice(before)) {
        assert.equal(input,'https://gitlab.example/site/api/v4/projects/92/issues/7/links?per_page=100&page=1');
        assert.equal(init.method,'GET');
        assert.equal(init.headers['PRIVATE-TOKEN'],'fake-token');
        assert.equal(init.credentials,'omit');
        assert.equal(init.redirect,'error');
        assert.equal(init.cache,'no-store');
        assert.ok(init.signal instanceof AbortSignal);
        assert.equal(init.body,undefined);
    }
});

import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connectWorkbench} from './fixtures/audit-workbench.mjs';
import {scanEpicSources} from '../js/workbench-epic.js';
import {openLiveWorkbench} from '../js/workbench-services.js';

const listing = paths => paths.map(path => ({type:'file', path}));

test('automatic reads exclude sensitive, hidden, generated and non-source paths', async () => {
    const paths = [
        'src/delivery-cancellation.secret.js', 'src/DeliverySecrets.ts', 'credentials/delivery.py',
        'src/deliveryApiKey.js', 'src/delivery-token.js', 'src/delivery.private_key.ts',
        '.git/delivery.js', 'src/.env/delivery.js', 'src/../delivery.js', 'src/delivery.png',
        'vendor/delivery.go', 'lib/node_modules/delivery.js', 'dist/delivery.ts', 'src/generated/delivery.kt',
        'src/delivery.min.js', 'src/delivery.bundle.js', 'src/delivery.js', 'src/delivery.js'
    ];
    const reads = [];
    const result = await scanEpicSources(listing(paths), 'Delivery cancellation', async path => {
        reads.push(path);
        return 'export const unrelated = true';
    });
    assert.deepEqual(reads, ['src/delivery.js']);
    assert.equal(result.grounding.eligible, 1);
    assert.equal(result.grounding.status, 'no_hits');
    assert.deepEqual(result.files, [], 'path alone cannot establish relevance');
});

test('bounded ranking and numbered UTF-8 excerpts are stable across tree order', async () => {
    const paths = Array.from('abcdefghijk', name => name+'/delivery.js');
    paths.push('z/deliveryTimeout.ts');
    const reads = [];
    const read = async path => {
        reads.push(path);
        return '// line\r\n'.repeat(100)+'function deliveryTimeout() {}\r\n'+'// é'.repeat(500)+'\r\n'+'界'.repeat(600);
    };
    const first = await scanEpicSources(listing(paths), 'Delivery Timeout', read);
    assert.deepEqual(reads, ['z/deliveryTimeout.ts', ...paths.slice(0,7)]);
    assert.equal(first.grounding.scanned, 8);
    assert.equal(first.grounding.eligible, 12);
    assert.deepEqual(first.files.map(file => file.path), reads.slice(0,4));
    for (const file of first.files) {
        assert.ok(Buffer.byteLength(file.content) <= 2048);
        assert.match(file.content, /^101: function deliveryTimeout/m);
    }
    assert.deepEqual(await scanEpicSources(listing(paths.reverse()), 'deliveryTimeout', read), first);
});

test('generic fallback checks a small sample and reports failures without sending errors', async () => {
    const paths = listing(['d.js','b.js','a.js','c.js']);
    const result = await scanEpicSources(paths, 'Add carousel pagination', async path => {
        if (path === 'a.js') throw new Error('sensitive provider detail');
        if (path === 'b.js') return 'function carouselPagination() {}';
        return 'export const enabled = true';
    });
    assert.deepEqual(result.grounding, {
        status:'scanned', partial:true, scanned:2, attempted:3, eligible:4, fallback:true
    });
    assert.deepEqual(result.files, [{path:'b.js', content:'1: function carouselPagination() {}'}]);
    assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test('GitLab prefix reader pins the connection, cancels at the byte cap and rejects invalid sources', async t => {
    const sha = 'b'.repeat(40);
    const cfg = {git:'https://gitlab.example/team/api/v4', project:'org/sub/repo', gitToken:'fixture-token',
        llm:'https://llm.example/v1', model:'fixture'};
    const requests = [];
    let raw;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(input);
        if (url.pathname.endsWith('/org%2Fsub%2Frepo')) return Response.json({default_branch:'main'});
        if (url.pathname.endsWith('/branches/main')) return Response.json({name:'main', commit:{id:sha}});
        requests.push({url, init});
        return raw;
    });
    const service = await openLiveWorkbench(cfg);
    cfg.gitToken = 'different';
    cfg.git = 'https://other.example';
    let cancelled = false;
    const cap = 12 * 1024;
    raw = new Response(new ReadableStream({
        start(controller) {
            controller.enqueue(new TextEncoder().encode('é'.repeat(cap/2 - 1)));
            controller.enqueue(new TextEncoder().encode('x界ignored'));
        },
        cancel() { cancelled = true; }
    }));
    const path = 'src/a #1.js';
    assert.equal(await service.readPrefix(path), 'é'.repeat(cap/2 - 1)+'x');
    assert.equal(cancelled, true);
    const [{url, init}] = requests;
    assert.equal(url.href, 'https://gitlab.example/team/api/v4/projects/org%2Fsub%2Frepo/repository/files/src%2Fa%20%231.js/raw?ref='+sha);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, {'PRIVATE-TOKEN':'fixture-token'});
    for (raw of [
        new Response('x\0y'), new Response(Uint8Array.of(255)), new Response('error details',{status:503}),
        Response.json({error:'API error'}), new Response('login',{headers:{'Content-Type':'text/html'}})
    ]) {
        await assert.rejects(service.readPrefix(path));
    }
});

test('a stale draft cannot follow an asynchronous first-time lookup; manual pasted requirements do not re-list the tree', async t => {
    let trees = 0, reads = 0;
    const requests = [];
    const wb = await connectWorkbench(t, {respond(url, init) {
        if (url.pathname.endsWith('/repository/tree')) trees++;
        if (url.pathname.endsWith('/raw')) {
            reads++;
            return new Response('function carouselPagination() {}');
        }
        if (url.origin === 'https://llm.example') {
            const input = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
            requests.push(input);
            if (input.paths) return Response.json({choices:[{message:{content:'{"paths":["index.js"]}'}}]});
        }
    }});
    const {get} = wb;
    get('requirements').value = 'Carousel pagination';
    const pending = get('epic-form').dispatch('submit');
    get('requirements').value = 'Unrelated edit';
    await pending;
    assert.deepEqual(requests, [{requirements:'Carousel pagination', paths:['index.js']}]);
    assert.equal(reads, 0, 'changing requirements during selection must prevent raw reads');
    assert.equal(get('epic-files').children.length, 0);
    assert.equal(get('drafts').children.length, 0);

    // A later explicit submit and manual inclusion are both usable.
    await get('epic-tab').click();
    await wb.draft('Carousel pagination');
    assert.equal(reads, 1);
    assert.deepEqual(requests.at(-1).files, [{path:'index.js', content:'1: function carouselPagination() {}'}]);
    await get('review-tab').click();
    await wb.includeSource();
    get('question').value = 'Review this';
    await get('review-form').dispatch('submit');
    assert.deepEqual(requests.at(-1), {
        snapshot:'a'.repeat(40), questionOrRequirements:'Review this',
        files:[{path:'index.js', content:'1: console.log(1);'}]
    });
    assert.doesNotMatch(JSON.stringify(requests), /fake-audit-token/);
    assert.equal(trees, 1);
});

import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planBatch} from '../js/workbench-batch.js';

const card = id => ({id, project:' org/sub/repo ', title:' Title '+id+' ', body:'First  \n\n    code\n/path/to/file\n', weight:'5', parentRef:'org&42'});
const edge = (from,to,type = 'blocks') => ({from,to,type});
const plan = (links, issues = [1,3,4].map(card)) => planBatch(issues,links,'org');

test('batch keeps displayed order and Markdown, freezes exact writes and normalizes direction once', () => {
    const cards = [1,3,4].map(card);
    const result = plan([edge(3,1,'is_blocked_by'),edge(4,3)],cards);
    assert.deepEqual(result.links,[{from:1,to:3},{from:4,to:3}]);
    assert.deepEqual(result.issues.map(({id}) => id),[1,3,4]);
    assert.deepEqual(result.issues[0],{id:1,project:'org/sub/repo',title:'Title 1',body:cards[0].body.trim(),weight:5,parentRef:'org&42'});
    cards[0].title = 'changed';
    assert.equal(result.issues[0].title,'Title 1');
    assert.throws(() => result.links[0].to = 4);
    assert.throws(() => result.issues.pop());
    assert.equal(plan([]).links.length,0);
});

test('reject missing endpoints, self, duplicate/inverse duplicates, reverse cycles and longer cycles', () => {
    for (const links of [
        [edge(2,3)], [edge(1,2,'is_blocked_by')], [edge(3,3)], [edge(1,3,'relates_to')],
        [edge(1,3),edge(1,3)], [edge(1,3),edge(3,1,'is_blocked_by')],
        [edge(1,3),edge(1,3,'is_blocked_by')], [edge(1,3),edge(3,4),edge(1,4,'is_blocked_by')]
    ]) assert.throws(() => plan(links));
    assert.throws(() => plan([],[]));
    assert.throws(() => plan([],[card(1),card(1)]));
    assert.throws(() => plan([],Array.from({length:13},(_,i) => card(i+1))));
    assert.throws(() => plan(Array(25).fill(edge(1,3))),/24/);
});

test('validate the whole batch before staging, including quick-action lines', () => {
    for (const invalid of [{weight:4},{weight:'1e0'},{title:' '},{body:' '},{project:'other/repo'},
        {parentRef:'org/sub&1'}, ...['/weight 2','  /parent org&42','/blocks #5','\t/blocked_by #2','/remove_weight','/link #7'].map(line => ({body:'Intro\r\n'+line+'\nNext'}))]) {
        assert.throws(() => plan([],[card(1),{...card(2),...invalid}]));
    }
});

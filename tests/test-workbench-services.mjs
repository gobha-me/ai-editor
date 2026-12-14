import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseDrafts, parseEpicRef} from '../js/workbench-services.js';

test('group-scoped epic reference accepts a subgroup and positive IID', () => {
    assert.deepEqual(parseEpicRef('  team/platform&42 '), {path:'team/platform',iid:'42'});
    for (const value of ['team&0','https://gitlab/x&2','../team&2','team&1 extra']) {
        assert.throws(() => parseEpicRef(value), /GitLab epic reference/);
    }
});
test('drafts accept fenced JSON and normalize titles', () => {
    assert.deepEqual(parseDrafts('```json\n{"assessment":"Verified","issues":[{"title":"Fix\\t  it","body":"Confirm it."}]}\n```'),
        {assessment:'Verified',issues:[{title:'Fix it',body:'Confirm it.'}]});
    assert.deepEqual(parseDrafts('{"assessment":"Need more evidence","issues":[]}').issues,[]);
});
test('model text never falls through to a published or malformed draft', () => {
    for (const value of ['prose','null','{"assessment":"x","issues":[null]}',
        '{"assessment":"x","issues":[{"title":"x","body":" "}]}',
        JSON.stringify({assessment:'x',issues:Array(7).fill({title:'x',body:'x'})})]) {
        assert.throws(() => parseDrafts(value));
    }
});

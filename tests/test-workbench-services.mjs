import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseDrafts, parseEpicRef, topLevelEpic, issueWeight, projectInGroup} from '../js/workbench-services.js';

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
        JSON.stringify({assessment:'x',issues:Array(13).fill({title:'x',body:'x'})})]) {
        assert.throws(() => parseDrafts(value));
    }
});

test('top-level epic numbers do not silently resolve in a subgroup', () => {
    assert.deepEqual(topLevelEpic('12','engineering'),{path:'engineering',iid:'12',ref:'engineering&12'});
    assert.equal(topLevelEpic('Engineering&12','engineering').ref,'engineering&12');
    assert.throws(() => topLevelEpic('engineering/platform&12','engineering'), /top-level group/);
});
test('required weight accepts zero and whole numbers, not blanks, fractions or exponent syntax', () => {
    for (const value of [null,'',' ','-1','1.5','1e3','2147483648',Infinity,NaN]) {
        assert.throws(() => issueWeight(value), /whole-number/);
    }
    assert.equal(issueWeight('0'),0);
    assert.equal(issueWeight('4'),4);
});
test('draft project routing is confined to exact organization prefix', () => {
    assert.equal(projectInGroup('engineering/platform/delivery','engineering'),'engineering/platform/delivery');
    for (const value of ['engineering-other/project','engineering','other/engineering/project','engineering/../outside']) {
        assert.throws(() => projectInGroup(value,'engineering'));
    }
});

import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {epicIssueWeight, parseEpicDrafts} from '../js/workbench-services.js';

const draft = {title:'Keep the requirement',body:'Evidence gap, acceptance criteria and dependencies.'};
const encode = weight => JSON.stringify({assessment:'Partial evidence',issues:[{...draft,weight}]});

test('Epic wrappers accept all six whole Fibonacci weights without changing them', () => {
    for (const weight of [1,2,3,5,8,13]) {
        assert.equal(epicIssueWeight(weight),weight);
        assert.equal(epicIssueWeight(String(weight)),weight);
        assert.deepEqual(parseEpicDrafts(encode(weight)).issues,[{...draft,weight}]);
    }
});

test('Epic wrappers reject outside values and preserve editable unsized drafts and original suggestions', () => {
    for (const weight of [undefined,0,4,14,21,-1,1.5,'3','heavy',true,null,{},[3]]) {
        const issue = parseEpicDrafts(encode(weight)).issues[0];
        assert.equal(issue.title,draft.title);
        assert.equal(issue.body,draft.body);
        assert.equal('weight' in issue,false,JSON.stringify(weight));
        assert.match(issue.weight_warning,/Unsized.*Review and size/);
        assert.match(issue.weight_warning,/over 13 points must be split into meaningful dependent issues/);
        if (weight !== undefined) assert.ok(issue.weight_warning.includes(JSON.stringify(weight)));
        // UI integer strings are expected; model JSON must supply an integer.
        if (weight !== '3') assert.throws(() => epicIssueWeight(weight));
    }
    for (const weight of ['', '1.5', '1e1', 'heavy']) {
        assert.throws(() => epicIssueWeight(weight),/Enter a non-negative whole-number weight/);
    }
    const fenced = 'Here are drafts.\n```json\n'+encode(21)+'\n```\n';
    assert.match(parseEpicDrafts(fenced).issues[0].weight_warning,/suggestion 21 was not accepted/);
});

import './_node-shim.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {issuesToGitLabMarkdown, parseDrafts} from '../js/workbench-services.js';

const draft = {title: 'Fix the issue', body: 'Describe the fix.'};
const encodeDrafts = issues => JSON.stringify({assessment: 'Reviewed', issues});

test('parseDrafts accepts twelve drafts', () => {
    const issues = Array(12).fill(draft);
    assert.deepEqual(parseDrafts(encodeDrafts(issues)), {assessment: 'Reviewed', issues});
});

test('parseDrafts keeps whole-number weights and converts digit strings to numbers', () => {
    const weights = [0, 5, '0', '08', Number.MAX_SAFE_INTEGER];
    const expected = [0, 5, 0, 8, Number.MAX_SAFE_INTEGER];
    assert.deepEqual(
        parseDrafts(encodeDrafts(weights.map(weight => ({...draft, weight})))).issues,
        expected.map(weight => ({...draft, weight})),
    );
});

test('parseDrafts drops invalid weights and still returns the drafts', () => {
    const weights = [-1, '-1', 1.5, '1.5', 'heavy', '1e3', Number.MAX_SAFE_INTEGER + 1, '9007199254740992'];
    for (const weight of weights) {
        assert.deepEqual(parseDrafts(encodeDrafts([{...draft, weight}])).issues, [draft], `weight ${JSON.stringify(weight)}`);
    }
});

test('parseDrafts keeps weight rationales and truncates them to 500 characters', () => {
    const short = 'One small change.';
    const limit = 'a'.repeat(500);
    const issues = [short, limit + 'discard this'].map(weight_rationale => ({...draft, weight: 3, weight_rationale}));
    assert.deepEqual(parseDrafts(encodeDrafts(issues)).issues, [
        {...draft, weight: 3, weight_rationale: short},
        {...draft, weight: 3, weight_rationale: limit},
    ]);
});

test('parseDrafts accepts prose around a single fenced JSON block', () => {
    const json = encodeDrafts([draft]);
    const input = ['Here are the drafts.', '\x60\x60\x60json', json, '\x60\x60\x60', 'That completes the review.'].join('\n');
    assert.deepEqual(parseDrafts(input), {assessment: 'Reviewed', issues: [draft]});
});

test('parseDrafts rejects two fenced JSON blocks', () => {
    const json = encodeDrafts([draft]);
    const block = ['\x60\x60\x60json', json, '\x60\x60\x60'].join('\n');
    assert.throws(() => parseDrafts(block + '\n\n' + block));
});

// Spec (Argus): a json fence plus a fence in another language is one JSON block; accepted.
test('parseDrafts rejects non-JSON text inside a fence', () => {
    assert.throws(() => parseDrafts('\x60\x60\x60json\nThis is prose.\n\x60\x60\x60'));
});

test('issuesToGitLabMarkdown renders the heading, body and weight command', () => {
    assert.equal(issuesToGitLabMarkdown([{...draft, weight: 5}]), '## Fix the issue\n\nDescribe the fix.\n\n/weight 5');
});

test('issuesToGitLabMarkdown omits the weight command for missing and invalid weights', () => {
    for (const weight of [undefined, -1, 1.5, 'heavy', '9007199254740992']) {
        assert.equal(issuesToGitLabMarkdown([{...draft, weight}]), '## Fix the issue\n\nDescribe the fix.');
    }
});

test('issuesToGitLabMarkdown separates issues with a horizontal rule and keeps zero weight', () => {
    const issues = [{...draft, weight: '0'}, {title: 'Follow up', body: 'Check the result.'}];
    assert.equal(
        issuesToGitLabMarkdown(issues),
        '## Fix the issue\n\nDescribe the fix.\n\n/weight 0\n\n---\n\n## Follow up\n\nCheck the result.',
    );
});

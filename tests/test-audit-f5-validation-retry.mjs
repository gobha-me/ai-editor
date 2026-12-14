// Accept any user-facing validation message and any retry wiring that allows
// a corrected submission from the same draft after a second confirmation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectWorkbench } from './fixtures/audit-workbench.mjs';

test('an issue validation rejection leaves the draft correctable and retryable', async (t) => {
    const submissions = [];
    let confirmations = 0;
    const previousConfirm = window.confirm;
    window.confirm = () => { confirmations++; return true; };
    t.after(() => {
        if (previousConfirm === undefined) delete window.confirm;
        else window.confirm = previousConfirm;
    });

    const workbench = await connectWorkbench(t, {
        respond(url, options) {
            if (url.pathname !== '/api/v4/projects/org%2Frepo/issues' || options.method !== 'POST') return;
            submissions.push(JSON.parse(options.body));
            if (submissions.length === 1) {
                return Response.json({ message: { title: ['is invalid'] } }, { status: 422 });
            }
            return Response.json({ iid: 9, weight: 1 });
        },
    });
    await workbench.includeSource();
    const card = await workbench.draft('Add CSV export');
    const create = card.find((node) => node.tagName === 'button' && /create this issue/i.test(node.textContent));
    const title = card.find((node) => node.tagName === 'input' && node.value === 'Add export');
    const weight = card.find((node) => node.type === 'number');
    weight.value = '1';
    await create.click();
    assert.equal(submissions.length, 1, 'The issue fixture must receive the initial submission');

    const feedback = [workbench.get('status'), ...card].map((node) => node.textContent).join(' ');
    title.value = 'Add CSV export command';
    await title.dispatch('input');
    await title.dispatch('change');
    await create.click();
    assert.deepEqual({
        validationShown: /validat|invalid|unprocessable/i.test(feedback),
        titlesSubmitted: submissions.map((submission) => submission.title),
        confirmations,
    }, {
        validationShown: true,
        titlesSubmitted: ['Add export', 'Add CSV export command'],
        confirmations: 2,
    });
});

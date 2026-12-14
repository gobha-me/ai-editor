// Accept clearing the loaded epic through an explicit clear/detach control,
// clearing the reference field, or having replacement text detach it on edit.
// The resulting draft must omit the old provenance and default parent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectWorkbench } from './fixtures/audit-workbench.mjs';

test('pasted requirements can be drafted without the previously loaded epic', async (t) => {
    const workbench = await connectWorkbench(t);
    const { get, nodes } = workbench;
    await workbench.includeSource();
    get('epic-ref').value = '42';
    await get('epic-load').dispatch('submit');
    assert.match(get('requirements').value, /Old epic/);

    const detach = [...nodes.values()].find((node) =>
        node.tagName === 'button' && /(?:clear|detach|remove|unlink).*epic|paste requirements/i.test(node.textContent)
    );
    if (detach) await detach.click();
    else {
        get('epic-ref').value = '';
        await get('epic-ref').dispatch('input');
        await get('epic-ref').dispatch('change');
    }
    const card = await workbench.draft('Add CSV export');
    const body = card.find((node) => node.tagName === 'textarea');
    assert.ok(body, 'The draft must have an editable body');
    assert.deepEqual({
        oldEpicInBody: body.value.includes('org&42'),
        parentSelected: card.some((node) => node.type === 'checkbox' && node.checked),
    }, { oldEpicInBody: false, parentSelected: false });
});

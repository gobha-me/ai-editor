// Accept the last file appearing in filtered results or a visible notice that
// GitLab returned only a partial listing, including a connection-time error.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectWorkbench, descendants } from './fixtures/audit-workbench.mjs';

test('Workbench loads file 10,001 or tells the user the GitLab listing is incomplete', async (t) => {
    const last = 'last-entry.js';
    const { get } = await connectWorkbench(t, {
        respond(url) {
            if (!url.pathname.endsWith('/repository/tree')) return;
            const page = Number(url.searchParams.get('page') || 1);
            const size = Number(url.searchParams.get('per_page') || 100);
            const offset = (page - 1) * size;
            return Response.json(Array.from({ length: Math.max(0, Math.min(size, 10001 - offset)) }, (_, i) => {
                const index = offset + i;
                const path = index === 10000 ? last : `file-${index}.js`;
                return { id: String(index), path, name: path, type: 'blob' };
            }), {
                headers: { 'X-Next-Page': offset + size < 10001 ? String(page + 1) : '' },
            });
        },
    });
    get('filter').value = last;
    await get('filter').dispatch('input');
    const listed = [...descendants(get('file-list'))].some((node) => node.textContent === last);
    const notices = ['file-summary', 'status', 'connect-error'].map((id) => get(id).textContent).join(' ');
    assert.ok(
        listed || /incomplete|truncat|partial|limit|too many files/i.test(notices),
        `The last file disappeared without an incomplete-listing notice (${notices.trim()})`,
    );
});

import {epicIssueWeight, projectInGroup, topLevelEpic} from './workbench-services.js';

export const MAX_LINKS = 24;

// Check all replies together before the first link. A project path and its
// numeric ID must agree across cards, and two drafts cannot share an issue.
export function ambiguousEndpoints(issues,results) {
    const ambiguous = new Set();
    for (const a of issues) {
        const first = results.get(a.id);
        if (!first) continue;
        for (const b of issues) {
            const second = results.get(b.id);
            if (a.id >= b.id || !second) continue;
            const samePath = a.project.toLowerCase() === b.project.toLowerCase();
            const sameProject = first.projectId === second.projectId;
            if ((samePath && first.number === second.number) ||
                (first.projectId && second.projectId && samePath !== sameProject)) {
                ambiguous.add(a.id);
                ambiguous.add(b.id);
            }
        }
    }
    return ambiguous;
}

// IDs are the displayed draft numbers, never GitLab IIDs.
export function planBatch(drafts, relations, rootGroup) {
    if (!drafts.length || drafts.length > 12) throw new Error('Select 1 to 12 available issues.');
    if (relations.length > MAX_LINKS) throw new Error('Use at most '+MAX_LINKS+' links.');
    const graph = new Map();
    const issues = drafts.map(({id,title,body,project,weight,parentRef}) => {
        if (!Number.isInteger(id) || id < 1 || id > 12 || graph.has(id)) throw new Error('Check the selected issue numbers.');
        graph.set(id,new Set());
        try {
            title = title.trim();
            body = body.trim();
            if (!title || title.length > 255 || !body) throw new Error('Enter a title (up to 255 characters) and body.');
            // GitLab can interpret command lines even though the preview is plain text.
            if (/^[^\S\r\n]*\/[a-z][\w-]*(?=\s|$)/im.test(body)) {
                throw new Error('Remove slash command lines or quote them with Markdown backticks before batching.');
            }
            return Object.freeze({id,title,body,project:projectInGroup(project,rootGroup),
                weight:epicIssueWeight(weight),parentRef:parentRef ? topLevelEpic(parentRef,rootGroup).ref : ''});
        } catch (error) {
            throw new Error('Issue '+id+': '+error.message);
        }
    });
    const links = relations.map(({from,to,type}) => {
        if (type === 'is_blocked_by') [from,to] = [to,from];
        else if (type !== 'blocks') throw new Error('Choose blocks or is blocked by.');
        if (!graph.has(from) || !graph.has(to)) throw new Error('Select both issues in each link or remove the link.');
        if (from === to) throw new Error('An issue cannot block itself.');
        if (graph.get(from).has(to)) throw new Error('Remove the duplicate link from Issue '+from+' to Issue '+to+'.');
        graph.get(from).add(to);
        return Object.freeze({from,to});
    });
    const visiting = new Set(), done = new Set();
    function visit(id) {
        if (visiting.has(id)) throw new Error('Break the blocking cycle through Issue '+id+'.');
        if (done.has(id)) return;
        visiting.add(id);
        for (const next of graph.get(id)) visit(next);
        visiting.delete(id);
        done.add(id);
    }
    for (const id of graph.keys()) visit(id);
    return Object.freeze({issues:Object.freeze(issues),links:Object.freeze(links)});
}

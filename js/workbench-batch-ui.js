import {planBatch, ambiguousEndpoints, MAX_LINKS} from './workbench-batch.js';
import {GitLabWriteError} from './workbench-services.js';

const direction = ({from,to}) => 'Issue '+from+' blocks Issue '+to;
const uncertain = error => 'unconfirmed. '+(error instanceof GitLabWriteError ? error.message+' ' : '')+
    'Check GitLab before taking any further action.';

export function createBatchPanel({$,el,isBusy,capture,run}) {
    const panel = $('batch-panel'), preview = $('batch-preview'), results = $('batch-results');
    const rows = $('batch-links'), message = $('batch-message');
    let service, cards = [], pending = null, sequence = 0;

    function action(label,click) {
        const button = el('button',label);
        button.type = 'button';
        button.addEventListener('click',click);
        return button;
    }

    function invalidate() {
        if (pending) message.textContent = 'Preview cleared. Review the changes and preview again.';
        pending = null;
        preview.replaceChildren();
    }

    function show(next,drafts) {
        invalidate();
        message.textContent = '';
        rows.replaceChildren();
        if (service !== next) {
            results.replaceChildren();
            sequence = 0;
        }
        service = next;
        cards = service.kind === 'gitlab' ? drafts : [];
        panel.hidden = !cards.length;
        cards.forEach((card,index) => {
            const include = el('input');
            card.include = include;
            include.name = 'batch';
            include.type = 'checkbox';
            include.setAttribute('aria-label','Include Issue '+(index+1)+' in batch');
            const label = el('label','Include in batch','parent-choice');
            label.prepend(include);
            card.section.append(label);
            include.addEventListener('change',() => {
                if (!card.locked) card.button.disabled = include.checked;
            });
            for (const field of [include,card.title,card.body,card.weight,card.project,card.parent]) {
                field.addEventListener('input',invalidate);
                field.addEventListener('change',invalidate);
            }
        });
    }

    function select(name,label,options) {
        const input = el('select');
        input.name = name;
        input.setAttribute('aria-label',label);
        for (const [value,text] of options) {
            const option = el('option',text);
            option.value = value;
            input.append(option);
        }
        input.value = options[0][0];
        input.addEventListener('change',invalidate);
        return input;
    }

    $('batch-add').onclick = () => {
        if (isBusy() || panel.hidden) return;
        invalidate();
        if (rows.children.length >= MAX_LINKS) {
            message.textContent = 'Use at most '+MAX_LINKS+' links. Remove one to add another.';
            return;
        }
        const options = [['','Issue…']];
        cards.forEach(({locked},i) => {
            if (!locked) options.push([String(i+1),'Issue '+(i+1)]);
        });
        const row = el('div',null,'draft-actions');
        row.append(select('from','First issue',options),
            select('type','Relationship',[['blocks','blocks'],['is_blocked_by','is blocked by']]),
            select('to','Second issue',options),
            action('Remove',() => {
                invalidate();
                rows.replaceChildren(...[...rows.children].filter(item => item !== row));
            }));
        rows.append(row);
    };

    function readPlan() {
        const drafts = [];
        cards.forEach(({section,include,locked,title,body,project,weight,parent,approvedSource},i) => {
            if ($('drafts').children[i] !== section || (include.checked && locked)) {
                throw new Error('Drafts changed. Check your selection and preview again.');
            }
            if (include.checked) drafts.push({id:i+1,title:title.value,body:body.value,project:project.value,
                weight:weight.value,parentRef:parent.checked ? approvedSource : ''});
        });
        const links = [...rows.children].map(row => ({
            from:Number(row.querySelector('[name="from"]').value),
            type:row.querySelector('[name="type"]').value,
            to:Number(row.querySelector('[name="to"]').value)
        }));
        return planBatch(drafts,links,service.rootGroup);
    }

    // Each preview owns a one-use confirmation, including link-only retries.
    function review(plan,retry) {
        invalidate();
        const current = capture();
        const connection = service;
        const approval = action(retry ? 'Confirm links only' : 'Confirm batch',async () => {
            if (isBusy() || pending !== approval || panel.hidden) return;
            invalidate();
            try {
                if (service !== connection || !current() ||
                    (!retry && JSON.stringify(readPlan()) !== JSON.stringify(plan))) {
                    throw new Error('Drafts changed. Check the workspace and preview again.');
                }
            } catch (error) {
                message.textContent = error.message;
                return;
            }
            message.textContent = 'Submitting to GitLab…';
            await run(async () => {
                const controls = [$('batch-stage'),$('batch-add'),$('requirements'),$('epic-ref')];
                for (const field of controls) field.disabled = true;
                try {
                    if (retry) {
                        retry.button.disabled = true;
                        retry.button.textContent = 'Link retry';
                        await writeLinks(connection,retry.record,plan.links,true);
                    } else {
                        await create(connection,plan);
                    }
                    message.textContent = 'Finished. Check each result below.';
                } finally {
                    for (const field of controls) field.disabled = false;
                }
            });
        });
        pending = approval;
        message.textContent = '';
        const heading = retry ? 'Batch '+retry.record.batch+' · Retry links only' : 'Review batch';
        preview.append(el('h4',heading+' · '+connection.gitBase));
        for (const issue of plan.issues) {
            const {id,title,project,weight,parentRef,body} = issue;
            const details = el('details');
            details.append(el('summary','Inspect exact body'),el('pre',body));
            preview.append(el('strong','Issue '+id+' · '+title),
                el('p',project+' · Weight '+weight+' · Parent '+(parentRef || 'none')),details);
        }
        for (const edge of plan.links) {
            const names = retry?.record.names;
            const endpoints = names ? ' · '+names.get(edge.from)+' blocks '+names.get(edge.to) : '';
            preview.append(el('p',direction(edge)+endpoints));
        }
        if (!plan.links.length) preview.append(el('p','No links.'));
        const actions = el('div',null,'draft-actions');
        actions.append(action('Dismiss',() => {
            if (pending !== approval) return;
            invalidate();
            message.textContent = 'Dismissed. Nothing submitted.';
        }),approval);
        preview.append(actions);
        preview.scrollIntoView({block:'nearest'});
    }

    $('batch-stage').onclick = () => {
        if (isBusy() || panel.hidden) return;
        invalidate();
        try { review(readPlan()); }
        catch (error) { message.textContent = error.message; }
    };

    async function create(connection,plan) {
        const log = el('section');
        const batch = ++sequence;
        const record = {batch,log,issues:new Map(),names:new Map()};
        const lines = new Map();
        let stoppedBy;
        log.append(el('h4','Batch '+batch+' · '+connection.gitBase));
        results.append(log);
        rows.replaceChildren();
        // Reserve the whole selection synchronously, before the first await.
        for (const {id} of plan.issues) {
            const card = cards[id-1];
            card.locked = true;
            card.include.checked = false;
            card.button.textContent = 'Batch '+batch+' · see results';
            for (const field of [card.button,card.include,card.title,card.body,card.project,card.weight,card.parent]) {
                field.disabled = true;
            }
        }
        for (const issue of plan.issues) {
            const {id,title,project} = issue;
            const prefix = 'Issue '+id+' · '+project+' · '+title+' — ';
            const line = el('p',prefix+(stoppedBy ? 'skipped; not attempted. Batch stopped after unconfirmed Issue '+stoppedBy+'.' : 'submitting…'));
            lines.set(id,{line,prefix});
            log.append(line);
            if (stoppedBy) continue;
            try {
                const result = await connection.publish(issue,{batch:true});
                const name = project+'#'+result.number;
                const link = el('a',name);
                link.href = result.url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                line.textContent = prefix+'confirmed ';
                line.append(link);
                if (result.warnings.length) line.append(el('span',' '+result.warnings.join(' ')));
                record.issues.set(id,result);
                record.names.set(id,name);
                if (!result.projectId) line.append(el('span',' Missing confirmed project ID. Check GitLab.'));
                const conflicts = ambiguousEndpoints(plan.issues,record.issues);
                if (conflicts.size) {
                    for (const conflict of conflicts) {
                        const previous = lines.get(conflict);
                        previous.line.replaceChildren();
                        previous.line.textContent = previous.prefix+'unconfirmed. Conflicting identifiers. Check GitLab.';
                        record.issues.delete(conflict);
                    }
                    stoppedBy = id;
                }
            } catch (error) {
                const rejected = error?.notSubmitted || (error instanceof GitLabWriteError && error.rejected);
                line.textContent = prefix+(rejected ? 'rejected. '+error.message : uncertain(error));
                if (!rejected) stoppedBy = id;
            }
        }
        if (stoppedBy) {
            log.append(el('p','Batch stopped after unconfirmed Issue '+stoppedBy+'. No remaining writes were attempted. Selected cards remain locked to prevent duplicate creation; inspect in GitLab.'));
            for (const edge of plan.links) {
                log.append(el('p',direction(edge)+' — skipped; not attempted. Batch stopped after unconfirmed Issue '+stoppedBy+'.'));
            }
            return;
        }
        await writeLinks(connection,record,plan.links);
    }

    async function writeLinks(connection,record,links,preflight = false) {
        const failed = [], unconfirmed = [];
        for (const edge of links) {
            const source = record.issues.get(edge.from), target = record.issues.get(edge.to);
            const prefix = direction(edge)+' — ';
            const line = el('p',prefix+'submitting…');
            record.log.append(line);
            if (!source?.projectId || !target?.projectId) {
                line.textContent = prefix+'skipped. Endpoint not confirmed. Check GitLab.';
                continue;
            }
            if (preflight) {
                try {
                    if (await connection.checkBlocks(source,target)) {
                        line.textContent = prefix+'confirmed by read-back. No duplicate POST sent.';
                        continue;
                    }
                } catch {
                    line.textContent = prefix+'preflight blocked. Could not read GitLab links. Inspect in GitLab and resolve access or connectivity before reviewing links again. No POST sent.';
                    failed.push(edge);
                    continue;
                }
            }
            try {
                await connection.linkBlocks(source,target);
                line.textContent = prefix+'confirmed.';
            } catch (error) {
                if (error instanceof GitLabWriteError && error.rejected) {
                    failed.push(edge);
                    line.textContent = prefix+'rejected. '+error.message+' Check GitLab version, tier, permissions and rate limits.';
                } else {
                    line.textContent = prefix+uncertain(error);
                    // Preserve the exact immutable handles, never reconstruct endpoints.
                    unconfirmed.push({source,target,line,prefix});
                }
            }
        }
        if (unconfirmed.length) {
            const button = action('Check unconfirmed links',async () => {
                if (button.disabled || isBusy() || panel.hidden || connection !== service) return;
                await run(async () => {
                    button.disabled = true;
                    for (const item of unconfirmed) {
                        if (item.confirmed) continue;
                        try {
                            item.confirmed = await connection.checkBlocks(item.source,item.target);
                            item.line.textContent = item.prefix+(item.confirmed ? 'confirmed by read-back. No duplicate POST sent.' :
                                'unconfirmed. No exact match on this page. Inspect in GitLab; a partial list cannot prove absence. No retry sent.');
                        } catch {
                            item.line.textContent = item.prefix+'unconfirmed. Read-back failed. Inspect in GitLab and check access or connectivity. No retry sent.';
                        }
                    }
                    button.disabled = unconfirmed.every(item => item.confirmed);
                });
            });
            record.log.append(button);
        }
        if (!failed.length) return;
        const button = action('Review failed links',() => {
            if (button.disabled || isBusy() || panel.hidden || connection !== service) return;
            review({issues:[],links:failed},{record,button});
        });
        record.log.append(button);
    }

    return {show,invalidate};
}

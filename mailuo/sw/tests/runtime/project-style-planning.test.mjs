import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planLiveStyle,inspectLiveStyle} from '../../dist/workspace-commands/src/live-style-intent.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/versioned-batch.js';

const fixture = JSON.parse(await readFile(new URL('../fixtures/record-fusion-independent-v3.json', import.meta.url), 'utf8'));
const node = {kind:'node',nodeDisplayId:'da'};
const display = {scope:'node-display',nodeDisplayId:'da'};
const edit = (kind, target, property, value) => ({
  viewId:'view:one', kind, target, property, ...(value === undefined ? {type:'view.style.clear'} : {type:'view.style.set',value}),
});
const inspect = (workspace, operation, anchor=node) => inspectLiveStyle(workspace, operation, anchor);
const workspaceWith = async (workspace, operations) => (await prepareVersionedWorkspaceBatch(workspace,operations)).workspace;

test('a service style plan merges inherited label fields and parent reorder without changing the original workspace', async () => {
  const labels = {fields:[{fieldId:'name'}, {fieldId:'note'}], separator:'/'};
  const setDefault = value => edit('node',{scope:'view'},'labels.overview',value);
  const initial = await workspaceWith(fixture,[setDefault(labels)]);
  const changed = await workspaceWith(initial,[setDefault({fields:[{fieldId:'note'}, {fieldId:'name'}],separator:'|'})]);
  const local = {fields:[{fieldId:'name',fallback:'无名'}, {fieldId:'note'}], separator:'/'};
  const operation = edit('node',display,'labels.overview',local);
  const intent = {operation,anchor:node,before:inspect(initial,operation),effectiveBefore:labels};
  const old = structuredClone(changed);
  const plan = planLiveStyle(changed,intent);
  assert.deepEqual(changed,old);
  assert.equal(plan.unchanged,false);
  assert.deepEqual(plan.operations[0].value,{fields:[{fieldId:'note'},{fieldId:'name',fallback:'无名'}],separator:'|'});
  const committed = await workspaceWith(changed,plan.operations);
  assert.deepEqual(inspect(committed,operation).value,plan.operations[0].value);
  assert.deepEqual(planLiveStyle(committed,intent),{operations:[],unchanged:true});
});

test('same-property edits reject an intervening change; clearing overrides preserves unrelated properties', async () => {
  const color=edit('node',display,'fill','#667788'), shape=edit('node',display,'shape','triangle');
  const intent={operation:color,anchor:node,before:inspect(fixture,color)};
  const changed=await workspaceWith(fixture,[{...color,value:'#bbaaaa'}]);
  assert.throws(()=>planLiveStyle(changed,intent),/修改|冲突/);
  const independent=await workspaceWith(fixture,[shape]);
  const accepted=await workspaceWith(independent,planLiveStyle(independent,intent).operations);
  const clear=edit('node',display,'fill'), clearIntent={operation:clear,anchor:node,before:inspect(accepted,clear)};
  const result=await workspaceWith(accepted,planLiveStyle(accepted,clearIntent).operations);
  assert.equal(inspect(result,shape).value,'triangle');
  assert.equal(inspect(result,clear).present,false);
  assert.deepEqual(planLiveStyle(result,clearIntent),{operations:[],unchanged:true});
});

test('edge and rule edits preserve target identities', async () => {
  const anchor={kind:'edge',displayId:'disp:group',branchId:'group:a'};
  const branch={scope:'branch',displayId:'disp:group',branchId:'group:a'};
  const operation=edit('edge',branch,'color','#abcdef');
  const intent={operation,anchor,before:inspect(fixture,operation,anchor)};
  const changed=await workspaceWith(fixture,planLiveStyle(fixture,intent).operations);
  const branches=changed.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='disp:group').branches;
  assert.deepEqual(branches.map(b=>b.style.color),['#abcdef','#999999']);
  assert.throws(()=>planLiveStyle(changed,{...intent,anchor:{...anchor,branchId:'group:b'}}),/冲突|修改|不符/);
  const set={type:'view.style.rule.set',kind:'node',viewId:'view:one',ruleId:'rule:accepted',priority:1,match:{typeId:'t:person'}};
  const withRule=await workspaceWith(changed,planLiveStyle(changed,{operation:set,anchor:node,before:inspect(changed,set)}).operations);
  const remove={type:'view.style.rule.remove',kind:'node',viewId:'view:one',ruleId:set.ruleId};
  const removed=await workspaceWith(withRule,planLiveStyle(withRule,{operation:remove,anchor:node,before:inspect(withRule,remove)}).operations);
  assert.equal(inspect(removed,remove).present,false);
});

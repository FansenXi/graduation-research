import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';
import {planContextIntent} from '../../dist/workspace-commands/src/context-intent-plan.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/versioned-batch.js';

const entry = fileURLToPath(new URL('../../apps/web-react/src/workspace.ts', import.meta.url));
const bundle = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false});
const projection = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const input = JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json', import.meta.url), 'utf8'));

test('changing the displayed view and reading graph data leave the complete service document intact', async () => {
  const current = await projection.parseWorkspace(JSON.stringify(input));
  const selected = projection.selectWorkspaceView(current, input.views[1].id);
  assert.equal(selected.view.id, input.views[1].id);
  assert.equal(current.view.id, input.views[0].id);
  assert.deepEqual(selected.contexts.map(item => item.context.id), input.contexts.map(item => item.context.id));

  const scene = projection.captureWorkspaceProjection(selected);
  assert.equal(scene.formatVersion, '0.5.3');
  assert.equal(scene.view.id, input.views[1].id);
  assert.deepEqual([...scene.graph.records.keys()].sort(), input.records.map(record => record.id).sort());
  scene.graph.records.clear();
  const copy = await projection.materializeWorkspace(selected);
  copy.citations.length = 0;
  assert.deepEqual(await projection.materializeWorkspace(current), input);
  assert.equal(selected.editor.snapshot.records.size, input.records.length);
  assert.equal(typeof selected.editor.transact, 'undefined');
  assert.equal(typeof selected.viewEditor.undo, 'undefined');
});

test('empty workspaces receive a display-only view, and unsupported document versions are rejected', async () => {
  const empty = {format: input.format, formatVersion: input.formatVersion, exchange: {format: 'mailuo-exchange', version: 1},
    id: 'workspace:empty', schema: {recordTypes: [], relationTypes: []}, records: [], relations: [], sources: [], views: []};
  const view = await projection.parseWorkspace(JSON.stringify(empty));
  assert.equal(view.implicitView, true);
  assert.equal(view.view.id, 'default');
  assert.deepEqual(await projection.materializeWorkspace(view), empty);
  await assert.rejects(projection.parseWorkspace(JSON.stringify({...empty, formatVersion: '0.5.2'})), /unsupported/i);
});

test('adding a topic keeps omitted defaults and unknown fields in other active and archived versions', async () => {
  const raw = structuredClone(input);
  const [existing] = raw.contexts;
  // Older projects omit the optional history. The UI supplies [] for editing.
  delete existing.context.revisionHistory;
  existing.vendor = {notes: ['原样保留', 1, null]};
  existing.memberships[0].vendor = {flag: true};
  raw.contextVersions = raw.contextVersions.map(d =>
    d.context.id === existing.context.id && d.context.version === existing.context.version ? structuredClone(existing) : d);
  const before = structuredClone(raw);
  const current = await projection.parseWorkspace(JSON.stringify(raw));
  assert.deepEqual(current.contexts[0].context.revisionHistory, []);
  const empty = {
    format: 'mailuo-research-context', formatVersion: '0.1',
    context: {id: 'topic:new', typeId: 'research.context', label: '新专题', version: 1, author: '研究者',
      status: 'draft', createdAt: '2026-01-10', updatedAt: '2026-01-10', focusRecordIds: [], macroAnchorIds: []},
    sections: [], memberships: [], claims: [], anchors: [], paths: [], views: [],
  };
  const proposed = projection.contextSaveProposal(current, empty);
  assert.deepEqual(proposed, [...before.contexts, empty]);
  const plan = await planContextIntent(raw, {kind: 'save', proposed});
  assert.deepEqual(plan.operations, [{type: 'context.upsert', expectedVersion: 0, document: empty}]);
  const {workspace} = await prepareVersionedWorkspaceBatch(raw, plan.operations);
  assert.deepEqual(workspace.contexts, proposed);
  assert.deepEqual(workspace.contextVersions, [...before.contextVersions, empty]);
  proposed[0].vendor.notes.push('changed');
  assert.deepEqual(await projection.materializeWorkspace(current), before);
  assert.deepEqual(raw, before);
  await assert.rejects(planContextIntent(raw, {kind: 'save', proposed}), /conflicting context version/);
  const invalid = structuredClone(empty);
  invalid.context.sourceIds = ['missing'];
  assert.throws(() => projection.contextSaveProposal(current, invalid), /missing source/);
});

test('editing an existing topic retains extensions on the edited document and does not normalise its neighbour', async () => {
  const raw = structuredClone(input);
  raw.contextVersions = [];
  delete raw.contexts[0].context.revisionHistory;
  const target = raw.contexts[1];
  target.vendor = {a: [1, 2]};
  target.context.vendor = '书目';
  target.memberships[0].subject.vendor = {claim: 1};
  target.paths[0].steps[0].vendor = true;
  const current = await projection.parseWorkspace(JSON.stringify(raw));
  const edited = structuredClone(current.contexts[1]);
  edited.context.label = '修订题名';
  edited.context.version++;
  const proposed = JSON.parse(JSON.stringify(projection.contextSaveProposal(current, edited)));
  const plan = await planContextIntent(raw, {kind: 'save', proposed});
  assert.equal(plan.operations.length, 1);
  assert.equal(plan.operations[0].expectedVersion, target.context.version);
  const {workspace} = await prepareVersionedWorkspaceBatch(raw, plan.operations);
  assert.deepEqual(workspace.contexts[0], raw.contexts[0]);
  const saved = workspace.contexts[1];
  assert.equal(saved.context.label, edited.context.label);
  assert.deepEqual(saved.vendor, target.vendor);
  assert.equal(saved.context.vendor, target.context.vendor);
  assert.deepEqual(saved.memberships[0].subject.vendor, target.memberships[0].subject.vendor);
  assert.equal(saved.paths[0].steps[0].vendor, true);
  assert.deepEqual(workspace.contextVersions[0], target);
});

test('the read-only display decoder preserves the complete V3 exchange document and rejects invalid input',async()=>{
  const {decodeWorkspaceProjectionV3,decodeWorkspaceV3}=await import('../../dist/package-io/src/index.js');
  const text=JSON.stringify(input);
  const decoded=await decodeWorkspaceProjectionV3(text),standard=await decodeWorkspaceV3(text);
  assert.deepEqual(decoded.snapshot,standard.editor.snapshot);
  assert.deepEqual(decoded.schema,standard.editor.schema.toJSON());
  assert.deepEqual(decoded.views,standard.views);
  assert.deepEqual(decoded.raw,input);
  decoded.snapshot.records.values().next().value.fields.name='改写显示';
  decoded.views[0].id='changed';decoded.schema.recordTypes.splice(0);
  decoded.contexts[0].context.label='另一个标题';
  assert.deepEqual(decoded.raw,input);
  const repeated={...input,records:[...input.records,input.records[0]]};
  await assert.rejects(decodeWorkspaceProjectionV3(JSON.stringify(repeated)),/duplicate/);
  await assert.rejects(decodeWorkspaceProjectionV3('{"id":"a","id":"b"}'),/duplicate/);
});

test('both display-copy paths keep graph, views and validated research data detached',async()=>{
  const {decodeWorkspaceProjectionV3}=await import('../../dist/package-io/src/index.js');
  for(const padding of ['', 'x'.repeat(1024*1024)]){
    const source=structuredClone(input);
    source.vendor={padding,extra:JSON.parse('{"__proto__":{"notes":[1,"文字"]},"pair":[0,1e-20]}')};
    source.organization={version:1,lineages:[{id:'lineage',skeletonIds:[],steps:[],vendor:{note:'original'}}]};
    const addView=doc=>{
      doc.context.viewIds=['topic-view'];
      doc.views=[{id:'topic-view',contextId:doc.context.id,label:'视图',level:'topic_overview',
        visibleSectionIds:[],layoutHints:{vendor:{notes:['原稿']}}}];
      doc.vendor={notes:['附加信息']};
    };
    addView(source.contexts[0]);addView(source.contextVersions[0]);
    const text=JSON.stringify(source),decoded=await decodeWorkspaceProjectionV3(text);
    const parsed=await projection.parseWorkspace(text);
    assert.deepEqual(decoded.raw,source);
    assert.deepEqual([...decoded.snapshot.records.values()],source.records);
    assert.deepEqual([...decoded.snapshot.relations.values()],source.relations);
    assert.deepEqual([...decoded.snapshot.sources.values()],source.sources);
    assert.deepEqual(decoded.views,source.views);
    assert.deepEqual(parsed.contexts[0].views[0].layoutHints,source.contexts[0].views[0].layoutHints);
    assert.deepEqual(parsed.contexts[0].vendor,source.contexts[0].vendor);
    decoded.snapshot.records.get('p1').fields.name='显示修改';
    decoded.snapshot.relations.get('r1').roles.writer.length=0;
    decoded.snapshot.sources.get('s1').title='显示来源';
    decoded.views[0].authoredDisplay.layers[0].name='显示图层';
    decoded.contexts[0].views[0].layoutHints.vendor.notes.push('显示修改');
    decoded.organization.lineages[0].vendor.note='显示组织';
    assert.deepEqual(decoded.raw,source);
    decoded.raw.records[0].fields.name='原文修改';
    assert.equal(decoded.snapshot.records.get('p1').fields.name,'显示修改');
    parsed.contexts[0].views[0].layoutHints.vendor.notes.push('专题修改');
    parsed.contexts[0].vendor.notes.push('专题扩展修改');
    parsed.contextVersions[0].views[0].layoutHints.vendor.notes.push('历史修改');
    assert.deepEqual(await projection.materializeWorkspace(parsed),source);
  }
});

test('both display-copy paths perform complete domain and reference validation',async()=>{
  for(const padding of ['', 'x'.repeat(1024*1024)]){
    for(const [change,pattern] of [
      [raw=>raw.relations[0].roles.writer=['missing'],/dangling ref/],
      [raw=>raw.contexts[0].context.focusRecordIds=['missing'],/missing record/],
      [raw=>raw.contextVersions.push(structuredClone(raw.contextVersions[0])),/duplicate context version/],
      [raw=>raw.views[0].authoredDisplay.nodeDisplays.push(raw.views[0].authoredDisplay.nodeDisplays[0]),/duplicate node display/],
      [raw=>raw.exchange.version=2,/unsupported workspace.exchange/],
    ]){
      const raw=structuredClone(input);raw.vendorPadding=padding;change(raw);
      await assert.rejects(projection.parseWorkspace(JSON.stringify(raw)),pattern);
    }
    const text=JSON.stringify({...input,vendorPadding:padding});
    await assert.rejects(projection.parseWorkspace(text.replace('"revision":1','"revision":-0')),/cannot be preserved/);
  }
});

test('single-row reads and canvas plans never request a public graph copy or expose the private graph',async()=>{
  const text=JSON.stringify(input),first=await projection.parseWorkspace(text);
  const selected=projection.selectWorkspaceView(first,input.views[1].id),before=first.editor.snapshot;
  const original=Object.getOwnPropertyDescriptor(first.editor,'snapshot');
  Object.defineProperty(first.editor,'snapshot',{get(){throw Error('full graph read');},configurable:true});
  for(const [key,read] of [['records',projection.workspaceRecord],['relations',projection.workspaceRelation],['sources',projection.workspaceSource]]){
    const row=input[key][0];
    assert.equal(projection.workspaceHas(selected,key,row.id),true);
    assert.equal(projection.workspaceHas(undefined,key,row.id),false);
    assert.equal(read(null,row.id),undefined);
    assert.equal(read(first,'missing'),undefined);
    const copy=read(first,row.id);
    assert.deepEqual(copy,row);
    copy.id='changed';
    if(key==='records')copy.fields.name='changed';
    if(key==='relations')copy.roles.writer.length=0;
    assert.deepEqual(read(selected,row.id),row);
  }
  const requestId=crypto.randomUUID();
  const make=()=>projection.planWorkspaceNode(first,{target:{kind:'existing',layerId:'layer1',visible:true},position:{x:0,y:5},name:'点'},requestId);
  const planned=make();planned.input.graphOperations.at(-1).value.fields.name='changed';
  assert.equal(make().input.graphOperations.at(-1).value.fields.name,'点');
  assert.deepEqual(first.exchangeState.raw,input);
  Object.defineProperty(first.editor,'snapshot',original);
  assert.deepEqual(first.editor.snapshot,before);

  const later=structuredClone(input);later.records[0].fields.name='另一次提交';
  const other=await projection.parseWorkspace(JSON.stringify(later));
  assert.equal(projection.workspaceRecord(other,later.records[0].id).fields.name,'另一次提交');
  assert.deepEqual(projection.workspaceRecord(selected,input.records[0].id),input.records[0]);
});

test('a default link uses the same isolated graph for candidate and schema checks',async()=>{
  const view=structuredClone(input.views[0]);
  view.authoredDisplay.relationDisplays=[];
  const raw={format:'mailuo-workspace',formatVersion:'0.5.3',id:'connected',exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:[{id:'item',version:1,fields:[]}],relationTypes:[]},records:input.records.map(({id})=>({id,typeId:'item',schemaVersion:1,fields:{}})),
    relations:[],sources:[],views:[view]};
  const workspace=await projection.parseWorkspace(JSON.stringify(raw));
  Object.defineProperty(workspace.editor,'snapshot',{get(){throw Error('full graph read');}});
  const requestId=crypto.randomUUID(),intent={viewId:view.id,sourceDisplayId:'display1',targetDisplayId:'display3',selection:{kind:'new'}};
  const make=()=>projection.planWorkspaceLink(workspace,intent,requestId);
  const plan=make();
  plan.graphOperations.at(-1).value.roles.source.push('changed');
  assert.deepEqual(make().graphOperations.at(-1).value.roles,{source:['p1'],target:['p3']});
  assert.deepEqual(workspace.exchangeState.raw,raw);
});

test('service revisions can keep a read-only graph for view changes, independent of exposed copies',async()=>{
  const prior=await projection.parseProjectWorkspace(JSON.stringify(input));
  const original=prior.editor.snapshot;
  prior.exchangeState.raw.records[0].id='external';
  prior.view.id='external';
  prior.editor.snapshot.records.clear();
  prior.editor.schema.toJSON().recordTypes.length=0;
  const raw=structuredClone(input);
  raw.views[0].authoredDisplay.layers[0].visible=!raw.views[0].authoredDisplay.layers[0].visible;
  const next=await projection.parseProjectWorkspace(JSON.stringify(raw),prior);
  assert.notStrictEqual(next,prior);
  assert.strictEqual(next.editor,prior.editor);
  assert.ok(Object.isFrozen(next.editor));
  assert.deepEqual(next.editor.snapshot,original);
  assert.deepEqual(next.view,raw.views[0]);
  assert.deepEqual(next.exchangeState.raw,raw);
  assert.notStrictEqual(next.view,prior.view);
  const unrelated=await projection.parseProjectWorkspace(JSON.stringify(raw));
  assert.notStrictEqual(unrelated.editor,next.editor);
  const invalid=structuredClone(raw);invalid.views[0].authoredDisplay.nodeDisplays.push(invalid.views[0].authoredDisplay.nodeDisplays[0]);
  await assert.rejects(projection.parseProjectWorkspace(JSON.stringify(invalid),prior),/duplicate node display/);
});

test('a different record, role, source, field order, schema, row order or workspace replaces the graph',async()=>{
  const prior=await projection.parseProjectWorkspace(JSON.stringify(input));
  for(const change of [
    w=>w.records[0].fields.name='另一项',
    w=>w.relations[0].roles.writer=[w.records[1].id],
    w=>w.sources[0].title='另一部引文集',
    w=>w.records[0]=Object.fromEntries(Object.entries(w.records[0]).reverse()),
    w=>w.schema.recordTypes[0].name='本次模型',
    w=>w.records.reverse(),w=>w.sources.reverse(),
    w=>w.id='other',
  ]){
    const raw=structuredClone(input);change(raw);
    const text=JSON.stringify(raw);
    assert.notEqual(text,JSON.stringify(input),String(change));
    const next=await projection.parseProjectWorkspace(text,prior);
    assert.notStrictEqual(next.editor,prior.editor,String(change));
    assert.deepEqual(next.editor.snapshot, (await projection.parseWorkspace(text)).editor.snapshot);
    assert.deepEqual(next.exchangeState.raw,raw);
  }
});

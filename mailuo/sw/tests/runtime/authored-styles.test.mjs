import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ViewEditor,diagnoseAuthoredStyleTargets,inspectAuthoredStyles,inspectAuthoredStyleTargets} from '../../dist/view-engine/src/index.js';
import {importPack,exportPackArchive,importPackArchive} from '../../dist/package-io/src/index.js';
import {executeViewBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {colorAtLightness,prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';

const base=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
base.schema.recordTypes[0].fields.push({id:'year',dataType:'number'},{id:'shelf',dataType:'string'});
base.schema.relationTypes[0].fields.push({id:'weight',dataType:'number'});
base.records[0].fields={name:'同名材料',year:0,shelf:'馆藏甲'};
base.records[1].fields={name:'同名材料',year:1664};
base.relations[0].fields.weight=0;
const styles={format:'mailuo-authored-styles',version:1,
  edge:{
    defaults:{line:'solid',widthPx:1,color:'#0000ff',lightness:.5,opacity:.8,name:'通信',
      direction:{fromRole:'sender',toRole:'recipient'},roleLabels:true,future:{keep:null}},
    layers:[{layerId:'layer:letters',style:{widthPx:2,color:'#ff0000'}},{layerId:'layer:people',style:{opacity:.4}}],
    rules:[
      {id:'type-width',priority:10,match:{typeId:'fixture.correspondence'},
        style:{widthPx:{fieldId:'weight',domain:[0,10],rangePx:[2,6],fallback:3}}},
      {id:'field-line',priority:20,match:{field:{fieldId:'alias',equals:'通信别名'}},style:{line:'dotted'}},
      {id:'tie-first',priority:25,match:{layerId:'layer:letters'},style:{opacity:.6}},
      {id:'tie-last',priority:25,match:{layerId:'layer:letters'},style:{opacity:.7}},
      {id:'not-matched',priority:100,match:{typeId:'other'},style:{widthPx:99}}
    ],
    displays:[{displayId:'display:letter:letters',style:{widthPx:8},branches:[
      {branchId:'sender',style:{color:'#00ff00',lightness:.25,opacity:0}},
      {branchId:'author',style:{name:''}}
    ]}]
  },
  node:{
    defaults:{shape:'circle',fill:'#111111',stroke:'#333333',labels:{
      overview:{fields:[{fieldId:'name'}],fallback:'未命名'},
      detail:{fields:[{fieldId:'name'},{fieldId:'year',fallback:'无年份'}],separator:' · ',fallback:'未命名'},
      selected:{fields:[{fieldId:'name'},{fieldId:'shelf',fallback:'无馆藏号'}],separator:' / '}
    }},
    layers:[{layerId:'layer:letters',style:{shape:'square',fill:'#222222'}}],
    rules:[{id:'zero-year',priority:1,match:{field:{fieldId:'year',equals:0}},style:{stroke:'#ff00ff'}}],
    displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#00ff00'}}]
  },
  extension:{empty:[],value:null}
};
const clone=structuredClone;
base.views[0].authoredStyles=clone(styles);
const other=clone(base.views[0]);other.id='view:other';other.authoredStyles.edge.displays[0].style.widthPx=13;
base.views.splice(1,0,other);
const view=base.views[0],graph=importPack(base).editor.snapshot;
const setting=value=>[{type:'view.setting',key:'authoredStyles',value}];
const ready=(input=view,snapshot=graph,options)=>{
  const result=prepareAuthoredStyles(input,snapshot,options);assert.equal(result.status,'ready');return result;
};
const edge=(resolver,displayId='display:letter:letters',branchId='sender')=>resolver.resolveEdge({displayId,branchId});

test('a prepared style retains only stable display references while inspectors keep the complete detached extension',()=>{
  const input=clone(view),display=input.authoredDisplay.relationDisplays[0],branch=display.branches[0];
  const originalId=display.id,branchId=branch.id;
  branch.extra={items:new Set(['author'])};
  const inspection=inspectAuthoredStyleTargets(input,input.authoredStyles,graph);
  const inspected=inspection.displays.get(originalId);
  let copied=0,prepared;
  globalThis.structuredClone=(value,options)=>{
    if(value===input.authoredDisplay)copied++;
    return clone(value,options);
  };
  try{
    prepared=ready(input);
    assert.deepEqual(diagnoseAuthoredStyleTargets(input,input.authoredStyles,graph),inspection.issues);
  }finally{globalThis.structuredClone=clone;}
  branch.extra.items.clear();
  display.layerId='changed';display.relationId='removed';branch.role='retired';branch.id='other';
  input.authoredDisplay.nodeDisplays[0].entityId='replaced';
  assert.deepEqual(inspected.branches[0].extra.items,new Set(['author']));
  assert.deepEqual(edge(prepared,originalId,branchId),edge(ready(),originalId,branchId));
  assert.equal(prepared.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).entityId,'person:a');
  assert.equal(copied,0);
});

test('style preparation isolates live fields and direction roles without copying the two complete entity maps',()=>{
  const input=clone(view),snapshot=clone(graph);
  const record=snapshot.records.get('person:a'),relation=snapshot.relations.get('relation:letter');
  record.fields.measure={unit:'kg',value:14};
  Object.defineProperty(record.fields,'__proto__',{value:false,enumerable:true,writable:true});
  input.authoredStyles.node.rules.push({id:'mark',priority:2,match:{field:{fieldId:'__proto__',equals:false}},
    style:{fill:'#117766',labels:{selected:{fields:[{fieldId:'measure'}]}}}});
  input.authoredStyles.edge.displays[0].branches[0].style.widthPx={
    fieldId:'weight',domain:[0,5],rangePx:[1,6],fallback:2};
  relation.fields.weight=3;
  const schema={recordTypes:[{id:record.typeId,fields:[{id:'measure',dataType:'quantity'}]}]};
  let full=0,prepared;
  globalThis.structuredClone=(value,options)=>{
    if(value===snapshot.records||value===snapshot.relations)full++;
    return clone(value,options);
  };
  try{prepared=ready(input,snapshot,{schema});}finally{globalThis.structuredClone=clone;}
  record.fields.measure.value=100;
  record.fields.__proto__=true;
  relation.fields.weight=0;
  relation.roles.sender.length=0;
  snapshot.records.delete('person:b');
  snapshot.relations.clear();
  const node=prepared.resolveNode({nodeDisplayId:'node:b:letters',stage:'selected'});
  assert.equal(node.status,'resolved');
  const selected=prepared.resolveNode({nodeDisplayId:'node:a:people',stage:'selected'});
  assert.equal(selected.label.text,'14 kg');
  assert.equal(selected.style.fill,'#117766');
  const sender=edge(prepared);
  assert.equal(sender.style.widthPx,4);
  assert.deepEqual(sender.direction.from,['person:a']);
  assert.deepEqual(sender.direction.to,['person:b']);
  assert.equal(full,0);
});

test('standalone style example applies to the two-layer fixture',async()=>{
  const example=JSON.parse(await readFile(new URL('../fixtures/authored-styles-example.json',import.meta.url),'utf8'));
  const editor=new ViewEditor(view);executeViewBatch(editor,setting(example),graph);
  const resolver=ready(editor.view),sender=edge(resolver);
  assert.equal(sender.style.line,'dashed');assert.equal(sender.style.widthPx,3);assert.equal(sender.style.color,'#ee8844');
  assert.equal(sender.direction.status,'resolved');
  assert.equal(edge(resolver,'display:letter:people','sender').style.widthPx,1);
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).style.shape,'diamond');
});

test('each edge property follows view, layer, rule, display and branch precedence independently',()=>{
  const before=clone(base),resolver=ready(),sender=edge(resolver);
  assert.deepEqual(resolver.issues,[]);assert.equal(sender.status,'resolved');
  assert.equal(sender.style.line,'dotted');assert.equal(sender.sources.line.level,'rule');assert.equal(sender.sources.line.id,'field-line');
  assert.equal(sender.style.widthPx,8);assert.equal(sender.sources.widthPx.level,'display');
  assert.equal(sender.style.color,'#00ff00');assert.equal(sender.sources.color.level,'branch');
  assert.equal(sender.style.lightness,.25);assert.equal(sender.effectiveColor,'#008000');
  assert.equal(sender.style.opacity,0);assert.equal(sender.sources.opacity.level,'branch');
  assert.equal(sender.style.roleLabels,true);assert.equal(sender.sources.roleLabels.level,'view');
  assert.equal(sender.role,'sender');assert.equal(sender.participantId,'person:a');
  assert.deepEqual(sender.direction,{status:'resolved',fromRole:'sender',toRole:'recipient',from:['person:a'],to:['person:b'],branchRole:'from'});
  const recipient=edge(resolver,'display:letter:letters','recipient');
  assert.equal(recipient.style.color,'#ff0000');assert.equal(recipient.sources.color.level,'layer');
  assert.equal(recipient.style.opacity,.7);assert.equal(recipient.sources.opacity.id,'tie-last');
  assert.equal(recipient.direction.branchRole,'to');
  const author=edge(resolver,'display:letter:letters','author');
  assert.equal(author.style.name,'');assert.equal(author.direction.branchRole,'other');
  const people=edge(resolver,'display:letter:people','sender');
  assert.equal(people.style.widthPx,2);assert.deepEqual(people.sources.widthPx,{level:'rule',id:'type-width',fieldId:'weight',fallbackUsed:false});
  assert.equal(people.style.color,'#0000ff');assert.equal(people.style.opacity,.4);
  const hiddenLabels=clone(view);hiddenLabels.authoredStyles.edge.displays[0].branches[0].style.roleLabels=false;
  assert.equal(edge(ready(hiddenLabels)).style.roleLabels,false);
  assert.deepEqual(base,before);assert.equal(graph.relations.get('relation:letter').fields.source_id,'source:letter');
});

test('numeric width mapping uses zero, clamps outliers and falls back only for missing or invalid numbers',()=>{
  for(const [value,expected,fallbackUsed] of [[0,2,false],[5,4,false],[20,6,false],[-10,2,false],
    [Number.MAX_VALUE,6,false],[-Number.MAX_VALUE,2,false],[NaN,3,true],['bad',3,true],[null,3,true]]){
    const copy=clone(graph);copy.relations.get('relation:letter').fields.weight=value;
    const result=edge(ready(view,copy),'display:letter:people','sender');
    assert.equal(result.style.widthPx,expected);assert.equal(result.sources.widthPx.fallbackUsed,fallbackUsed);
  }
  const absent=clone(graph);delete absent.relations.get('relation:letter').fields.weight;
  assert.equal(edge(ready(view,absent),'display:letter:people','sender').style.widthPx,3);
});

test('clearing a single override restores inheritance and leaves other displays and evidence unchanged',()=>{
  const editor=new ViewEditor(view),before=clone(base),updated=clone(styles);
  delete updated.edge.displays[0].style.widthPx;
  delete updated.edge.displays[0].branches[0].style.opacity;
  executeViewBatch(editor,setting(updated),graph);
  const resolver=ready(editor.view),sender=edge(resolver);
  assert.equal(sender.style.widthPx,2);assert.equal(sender.sources.widthPx.id,'type-width');
  assert.equal(sender.style.opacity,.7);assert.equal(sender.sources.opacity.id,'tie-last');
  assert.equal(sender.style.color,'#00ff00');assert.equal(sender.sources.color.level,'branch');
  assert.equal(edge(resolver,'display:letter:people','sender').style.widthPx,2);
  assert.equal(edge(ready(base.views[1])).style.widthPx,13);
  assert.deepEqual(base,before);assert.deepEqual(graph.relations.get('relation:letter'),before.relations[0]);
  assert.equal(editor.undo(),true);assert.equal(edge(ready(editor.view)).style.widthPx,8);
  assert.equal(editor.redo(),true);assert.equal(edge(ready(editor.view)).style.widthPx,2);
});

test('same-name node labels use stage-specific fields, preserve zero and apply missing-field fallbacks',()=>{
  const before=JSON.stringify(view),resolver=ready(),a=stage=>resolver.resolveNode({nodeDisplayId:'node:a:letters',stage});
  const b=stage=>resolver.resolveNode({nodeDisplayId:'node:b:letters',stage});
  assert.equal(a('overview').label.text,'同名材料');assert.equal(b('overview').label.text,'同名材料');
  assert.equal(a('detail').label.text,'同名材料 · 0');assert.equal(b('detail').label.text,'同名材料 · 1664');
  assert.equal(a('selected').label.text,'同名材料 / 馆藏甲');assert.equal(b('selected').label.text,'同名材料 / 无馆藏号');
  assert.equal(b('selected').label.fields[1].fallbackUsed,true);
  assert.equal(a('overview').style.shape,'square');assert.equal(a('overview').style.fill,'#00ff00');
  assert.equal(a('overview').style.stroke,'#ff00ff');assert.equal(a('overview').sources.stroke.id,'zero-year');
  const other=resolver.resolveNode({nodeDisplayId:'node:a:people',stage:'overview'});
  assert.equal(other.style.shape,'circle');assert.equal(other.style.fill,'#111111');
  const withoutSelected=clone(view);delete withoutSelected.authoredStyles.node.defaults.labels.selected;
  const fallback=ready(withoutSelected).resolveNode({nodeDisplayId:'node:b:letters',stage:'selected'});
  assert.equal(fallback.label.sourceStage,'detail');assert.equal(fallback.label.text,'同名材料 · 1664');
  assert.equal(Object.hasOwn(view,'selected'),false);assert.equal(Object.hasOwn(view.authoredStyles,'selected'),false);
  assert.equal(JSON.stringify(view),before);
});

test('node label stages inherit independently across layer, rule and display',()=>{
  const updated=clone(styles);
  updated.node.layers[0].style.labels={detail:{fields:[{fieldId:'name'},{fieldId:'year',fallback:'年份缺失'}],separator:' / '}};
  updated.node.rules[0].style.labels={selected:{fields:[{fieldId:'shelf',fallback:'无编号'}]}};
  updated.node.displays[0].style.labels={overview:{fields:[{fieldId:'shelf',fallback:'无编号'}]}};
  const editor=new ViewEditor(view);executeViewBatch(editor,setting(updated),graph);
  let resolver=ready(editor.view),node=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
  assert.equal(node.label.text,'馆藏甲');assert.equal(node.sources['labels.overview'].level,'display');
  assert.equal(node.sources['labels.detail'].level,'layer');assert.equal(node.sources['labels.selected'].level,'rule');
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'detail'}).label.text,'同名材料 / 0');
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'}).label.text,'馆藏甲');
  delete updated.node.displays[0].style.labels.overview;
  executeViewBatch(editor,setting(updated),graph);resolver=ready(editor.view);
  node=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
  assert.equal(node.label.text,'同名材料');assert.equal(node.sources['labels.overview'].level,'view');
  assert.equal(node.sources['labels.detail'].level,'layer');assert.equal(node.sources['labels.selected'].level,'rule');
});

test('explicit null matches only present null and rule ties use author order',()=>{
  const testView=clone(view);testView.authoredStyles.edge.rules.push({id:'null-alias',priority:100,
    match:{field:{fieldId:'alias',equals:null}},style:{line:'dashed'}});
  const nullGraph=clone(graph);nullGraph.relations.get('relation:letter').fields.alias=null;
  assert.equal(edge(ready(testView,nullGraph)).style.line,'dashed');
  const missing=clone(graph);delete missing.relations.get('relation:letter').fields.alias;
  assert.equal(edge(ready(testView,missing)).style.line,'solid');
  assert.equal(edge(ready()).sources.opacity.id,'sender');
  assert.equal(edge(ready(),'display:letter:letters','recipient').sources.opacity.id,'tie-last');
});

test('direction requires real role bindings and remains separate from historical relations',()=>{
  const original=clone(graph),empty=clone(graph);empty.relations.get('relation:letter').roles.recipient=[];
  const noRecipient=edge(ready(view,empty));
  assert.equal(noRecipient.status,'resolved');assert.deepEqual(noRecipient.direction,
    {status:'unresolved',fromRole:'sender',toRole:'recipient',reason:'unbound-role'});
  const missingRecord=clone(graph);missingRecord.records.delete('person:b');
  assert.equal(edge(ready(view,missingRecord)).direction.reason,'missing-participant');
  const duplicate=clone(graph);duplicate.relations.get('relation:letter').roles.recipient=['person:b','person:b'];
  assert.equal(edge(ready(view,duplicate)).direction.reason,'ambiguous-binding');
  assert.deepEqual(graph,original);
  assert.equal(colorAtLightness('#ff0000',.75),'#ff8080');assert.equal(colorAtLightness('#336699',0),'#000000');
  assert.equal(colorAtLightness('#336699',1),'#ffffff');
});

test('malformed styles, duplicate scopes and new dangling targets leave the view transaction unchanged',()=>{
  const mutations=[
    value=>{value.edge.defaults.line=['solid'];},
    value=>{value.edge.defaults.widthPx=0;},
    value=>{value.edge.defaults.color='red';},
    value=>{value.edge.defaults.opacity=1.1;},
    value=>{value.edge.defaults.lightness=-.1;},
    value=>{value.edge.defaults.direction={fromRole:'sender',toRole:'sender'};},
    value=>{value.edge.rules[0].style.widthPx.domain=[10,0];},
    value=>{value.edge.rules[0].style.widthPx.domain=[-1e308,1e308];},
    value=>{value.edge.rules.push(clone(value.edge.rules[0]));},
    value=>{value.edge.displays[0].branches.push(clone(value.edge.displays[0].branches[0]));},
    value=>{value.edge.layers[0].layerId='missing-layer';},
    value=>{value.node.defaults.labels.overview.fields[0].fieldId='';},
    value=>{value.edge.displays[0].branches.push({branchId:'missing',style:{line:'solid'}});},
    value=>{value.node.displays.push({nodeDisplayId:'missing',style:{shape:'diamond'}});},
  ];
  for(const mutate of mutations){
    const editor=new ViewEditor(view),before=editor.exportSession(),invalid=clone(styles);mutate(invalid);
    assert.throws(()=>executeViewBatch(editor,setting(invalid),graph));assert.deepEqual(editor.exportSession(),before);
  }
  const editor=new ViewEditor(view),before=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,setting(styles)),/require the current graph snapshot/);
  assert.deepEqual(editor.exportSession(),before);
});

test('unknown same-name style data stays opaque in JSON and ZIP and blocks authoring',()=>{
  assert.deepEqual(inspectAuthoredStyles({id:'empty',positions:{}}),{status:'absent'});
  assert.deepEqual(prepareAuthoredStyles({id:'empty',positions:{}},graph),{status:'absent'});
  for(const value of [null,[],{custom:{empty:[],value:null}},{format:'mailuo-authored-styles',version:2}] ){
    const legacy={...clone(view),authoredStyles:clone(value)};
    assert.deepEqual(inspectAuthoredStyles(legacy),{status:'occupied',value});
    assert.deepEqual(prepareAuthoredStyles(legacy,graph),{status:'occupied',value});
    const pack={...clone(base),views:[legacy]};
    assert.deepEqual(importPack(JSON.parse(JSON.stringify(pack))).views,[legacy]);
    assert.deepEqual(importPackArchive(exportPackArchive(pack)).views,[legacy]);
    const editor=new ViewEditor(legacy),before=editor.exportSession();
    assert.throws(()=>executeViewBatch(editor,setting(styles),graph),/occupied by an unrecognized value/);
    assert.deepEqual(editor.exportSession(),before);
    executeViewBatch(editor,[{type:'view.setting',key:'label',value:'仍可编辑'}]);
    assert.deepEqual(editor.view.authoredStyles,value);
  }
  const roundTrip=importPackArchive(exportPackArchive(base));assert.deepEqual(roundTrip.views,base.views);
  assert.deepEqual(roundTrip.views[0].authoredStyles.edge.defaults.future,{keep:null});
});

test('missing branch overrides remain diagnosable and require explicit reattachment when invalidations are carried',()=>{
  const editor=new ViewEditor(view),changed=clone(view.authoredDisplay);
  changed.relationDisplays[0].branches=changed.relationDisplays[0].branches.filter(branch=>branch.id!=='sender');
  executeViewBatch(editor,[{type:'view.setting',key:'authoredDisplay',value:changed}],graph);
  const stale=ready(editor.view);
  assert.ok(stale.issues.some(issue=>issue.scope==='edge-branch'&&issue.branchId==='sender'&&issue.reason==='branch-missing'));
  assert.ok(stale.invalidatedTargets.some(target=>target.scope==='edge-branch'&&target.branchId==='sender'));
  const still=clone(styles);still.edge.defaults.name='保留失效项';
  executeViewBatch(editor,setting(still),graph);
  const extra=clone(still);extra.edge.displays[0].branches.push({branchId:'another-missing',style:{line:'solid'}});
  const checkpoint=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,setting(extra),graph),/branch-missing/);assert.deepEqual(editor.exportSession(),checkpoint);
  const restored=ready(view,graph,{invalidatedTargets:stale.invalidatedTargets});
  assert.ok(restored.issues.some(issue=>issue.scope==='edge-branch'&&issue.branchId==='sender'&&issue.reason==='requires-reattachment'));
  assert.equal(edge(restored).style.color,'#ff0000');assert.equal(edge(ready()).style.color,'#00ff00');
  assert.equal(edge(restored).style.widthPx,8);
});

test('graph participant deletion retains style data and reports branch-specific invalidation',()=>{
  const changed=clone(graph);changed.relations.get('relation:letter').roles.sender=[];
  const before=clone(view),resolver=ready(view,changed);
  assert.ok(resolver.issues.some(issue=>issue.scope==='edge-branch'&&issue.branchId==='sender'&&issue.cause==='participant-removed'));
  assert.equal(resolver.resolveEdge({displayId:'display:letter:letters',branchId:'sender'}).status,'invalid-target');
  const still=clone(styles);still.edge.defaults.opacity=.9;
  const editor=new ViewEditor(view);executeViewBatch(editor,setting(still),changed);
  assert.deepEqual(view,before);assert.equal(editor.view.authoredStyles.edge.displays[0].branches[0].style.opacity,0);
});

test('removed layer and node-display overrides stay detached until explicitly restored',()=>{
  const staleView=clone(view);
  staleView.authoredDisplay.layers=staleView.authoredDisplay.layers.filter(layer=>layer.id!=='layer:people');
  staleView.authoredDisplay.nodeDisplays=staleView.authoredDisplay.nodeDisplays.filter(node=>node.id!=='node:a:letters');
  const stale=ready(staleView);
  assert.ok(stale.issues.some(issue=>issue.scope==='edge-layer'&&issue.layerId==='layer:people'));
  assert.ok(stale.issues.some(issue=>issue.scope==='node-display'&&issue.nodeDisplayId==='node:a:letters'));
  const restored=ready(view,graph,{invalidatedTargets:stale.invalidatedTargets});
  assert.equal(edge(restored,'display:letter:people','sender').style.opacity,.8);
  assert.equal(restored.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).style.fill,'#222222');
  assert.equal(edge(ready(),'display:letter:people','sender').style.opacity,.4);
  assert.equal(ready().resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).style.fill,'#00ff00');
});

test('prepared resolvers use one immutable snapshot and do not persist temporary selection',()=>{
  const input=clone(view),snapshot=clone(graph),resolver=ready(input,snapshot),before=clone(input);
  input.authoredStyles.edge.defaults.color='#ffffff';snapshot.records.get('person:a').fields.name='更改后';
  assert.equal(edge(resolver,'display:letter:people','sender').style.color,'#0000ff');
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'}).label.text,'同名材料 / 馆藏甲');
  const first=edge(resolver);first.style.widthPx=999;
  assert.equal(edge(resolver).style.widthPx,8);
  const firstNode=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'});firstNode.label.text='篡改';
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'}).label.text,'同名材料 / 馆藏甲');
  assert.equal(before.authoredStyles.node.defaults.labels.selected.fields[0].fieldId,'name');
  assert.equal(Object.hasOwn(before,'selected'),false);
  assert.equal(resolver.resolveEdge({displayId:'missing'}).status,'missing-display');
  assert.equal(resolver.resolveEdge({displayId:'display:letter:letters',branchId:'missing'}).status,'missing-branch');
});

test('CLI style edit previews and writes only the selected view; invalid mixed batches roll back',async()=>{
  const workdir=fileURLToPath(new URL('../..',import.meta.url)),command=join(workdir,'tools','workspace-edit.mjs');
  const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-authored-styles-')),safe=await realpath(temp);
  assert.equal(dirname(safe),tempBase);assert.ok(basename(safe).startsWith('mailuo-authored-styles-'));
  const workspace=join(temp,'base.json'),operations=join(temp,'ops.json'),badFile=join(temp,'bad.json');
  const output=join(temp,'out.json'),failed=join(temp,'failed.json');
  const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
  try{
    const updated=clone(styles);delete updated.edge.displays[0].style.widthPx;
    const ops=[{type:'view.edit',viewId:view.id,operations:setting(updated)}],expected=prepareWorkspaceBatch(base,ops);
    const bad=clone(updated);bad.edge.defaults.opacity=2;
    const badOps=[{type:'record.upsert',value:{...clone(base.records[0]),fields:{...base.records[0].fields,name:'不写入'}}},
      {type:'view.edit',viewId:view.id,operations:setting(bad)}];
    await writeFile(workspace,JSON.stringify(base,null,2));await writeFile(operations,JSON.stringify(ops));await writeFile(badFile,JSON.stringify(badOps));
    const original=await readFile(workspace,'utf8'),names=await readdir(temp);
    const preview=cli('preview','--workspace',workspace,'--operations',operations);
    assert.equal(preview.status,0,preview.stderr);assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:expected.changes});
    assert.deepEqual(await readdir(temp),names);
    const apply=cli('apply','--workspace',workspace,'--operations',operations,'--output',output);
    assert.equal(apply.status,0,apply.stderr);assert.deepEqual(JSON.parse(apply.stdout).changes,expected.changes);
    const written=JSON.parse(await readFile(output,'utf8'));assert.deepEqual(written,expected.workspace);
    assert.deepEqual(written.views[1],base.views[1]);assert.deepEqual(written.relations,base.relations);
    assert.deepEqual(written.records,base.records);assert.deepEqual(written.sources,base.sources);
    const outputBytes=await readFile(output,'utf8');
    assert.notEqual(cli('apply','--workspace',workspace,'--operations',operations,'--output',output).status,0);
    assert.equal(await readFile(output,'utf8'),outputBytes);
    const badApply=cli('apply','--workspace',workspace,'--operations',badFile,'--output',failed);
    assert.notEqual(badApply.status,0);assert.match(badApply.stderr,/opacity must be between 0 and 1/);
    assert.equal((await readdir(temp)).includes('failed.json'),false);
    assert.equal(await readFile(workspace,'utf8'),original);
  }finally{
    for(const entry of await readdir(safe)){const file=resolve(safe,entry);assert.ok(file.startsWith(safe+sep));await unlink(file);}
    await rmdir(safe);
  }
});

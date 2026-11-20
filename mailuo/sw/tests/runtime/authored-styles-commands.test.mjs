import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareWorkspaceBatch,workspaceCommandRegistry} from '../../dist/workspace-commands/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';

const base=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
base.schema.recordTypes[0].fields.push({id:'year',dataType:'number'},{id:'shelf',dataType:'string'});
base.schema.relationTypes[0].fields.push({id:'weight',dataType:'number'});
base.records[0].fields={name:'同名材料',year:0,shelf:'馆藏甲'};
base.records[1].fields={name:'同名材料',year:1664};
base.relations[0].fields.weight=0;
const viewId=base.views[0].id,otherView=structuredClone(base.views[0]);
otherView.id='view:other';
const withTwoViews={...structuredClone(base),views:[...base.views,otherView]};
const workdir=fileURLToPath(new URL('../..',import.meta.url));
const cli=(...args)=>spawnSync(process.execPath,[join(workdir,'tools','workspace-edit.mjs'),...args],{cwd:workdir,encoding:'utf8'});
const operation=(type,target,property,extra={})=>({type,viewId,kind:'edge',target,property,...extra});
const prepare=(input,operations)=>prepareWorkspaceBatch(input,operations);
const editorFor=workspace=>importPack(JSON.parse(JSON.stringify(workspace))).editor;
const resolveEdge=(workspace,viewId,displayId,branchId)=>{
  const views=workspace.views,view=views.find(item=>item.id===viewId);
  const prepared=prepareAuthoredStyles(view,editorFor(workspace).snapshot);
  assert.equal(prepared.status,'ready');
  return prepared.resolveEdge({displayId,...(branchId?{branchId}:{})});
};
const viewStyles=workspace=>workspace.views.find(item=>item.id===viewId).authoredStyles;

test('style commands are discoverable through the shared workspace registry',()=>{
  const set=workspaceCommandRegistry['view.style.set'],clear=workspaceCommandRegistry['view.style.clear'];
  assert.ok(set&&clear);
  assert.deepEqual(set.input.required,['type','viewId','target','property','value']);
  assert.deepEqual(clear.input.required,['type','viewId','target','property']);
  assert.deepEqual(set.input.properties.target.properties.scope.enum,['view','layer','rule','display','branch','node-display']);
  assert.deepEqual(set.input.properties.kind.enum,['edge','node']);
  const listed=JSON.parse(cli('operations','list','--json').stdout);
  assert.ok(listed.operations.some(item=>item.type==='view.style.set'));
  const described=JSON.parse(cli('operations','describe','view.style.clear','--json').stdout);
  assert.equal(described.operation.type,'view.style.clear');
});

test('one property set only touches the selected scope and reports the same resolution as the GUI resolver',()=>{
  const before=structuredClone(withTwoViews);
  const viewDefault=prepare(withTwoViews,[operation('view.style.set',{scope:'view'},'color',{value:'#112233'})]);
  assert.equal(viewStyles(viewDefault.workspace).edge.defaults.color,'#112233');
  assert.deepEqual(resolveEdge(viewDefault.workspace,viewId,'display:letter:letters','sender').style.color,'#112233');
  // The other views and the shared relation data are untouched.
  const otherViewAfter=viewDefault.workspace.views.find(item=>item.id==='view:other');
  assert.deepEqual(otherViewAfter,otherView);
  assert.deepEqual(viewDefault.workspace.relations,before.relations);
  assert.deepEqual(viewDefault.workspace.records,before.records);
  const layer=prepare(withTwoViews,[operation('view.style.set',{scope:'layer',layerId:'layer:letters'},'widthPx',{value:2})]);
  assert.equal(resolveEdge(layer.workspace,viewId,'display:letter:letters','recipient').style.widthPx,2);
  assert.equal(resolveEdge(layer.workspace,viewId,'display:letter:people','sender').style.widthPx,undefined);
  const branch=prepare(withTwoViews,[operation('view.style.set',{scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'line',{value:'dotted'})]);
  assert.equal(resolveEdge(branch.workspace,viewId,'display:letter:letters','sender').style.line,'dotted');
  assert.equal(resolveEdge(branch.workspace,viewId,'display:letter:letters','recipient').style.line,undefined);
  assert.equal(resolveEdge(branch.workspace,viewId,'display:letter:people','sender').style.line,undefined);
});

test('clearing one override restores the next inheritance value and leaves other properties and views intact',()=>{
  const layered=prepare(withTwoViews,[
    operation('view.style.set',{scope:'view'},'color',{value:'#0000ff'}),
    operation('view.style.set',{scope:'layer',layerId:'layer:letters'},'color',{value:'#ff0000'}),
    operation('view.style.set',{scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'color',{value:'#00ff00'}),
  ]).workspace;
  assert.equal(resolveEdge(layered,viewId,'display:letter:letters','sender').style.color,'#00ff00');
  const cleared=prepare(layered,[operation('view.style.clear',{scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'color')]).workspace;
  const sender=resolveEdge(cleared,viewId,'display:letter:letters','sender');
  assert.equal(sender.style.color,'#ff0000');
  assert.equal(sender.sources.color.level,'layer');
  const displays=viewStyles(cleared).edge?.displays??[];
  assert.equal(displays.find(entry=>entry.displayId==='display:letter:letters')?.branches?.find(entry=>entry.branchId==='sender'),undefined);
  // Clearing an absent override is a no-op that produces no workspace change.
  const noOp=prepare(cleared,[operation('view.style.clear',{scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'color')]);
  assert.deepEqual(noOp.changes,[]);
  assert.deepEqual(noOp.workspace,cleared);
});

test('rule scope edits an existing rule style and rejects missing targets or unsupported properties',()=>{
  const seed=prepare(withTwoViews,[{type:'view.edit',viewId,operations:[{type:'view.setting',key:'authoredStyles',
    value:{format:'mailuo-authored-styles',version:1,edge:{rules:[{id:'rule:type',priority:10,
      match:{typeId:base.schema.relationTypes[0].id},style:{color:'#111111'}}]}}}]}]).workspace;
  const ruled=prepare(seed,[operation('view.style.set',{scope:'rule',ruleId:'rule:type'},'line',{value:'dashed'})]).workspace;
  const resolved=resolveEdge(ruled,viewId,'display:letter:letters','sender');
  assert.equal(resolved.style.line,'dashed');assert.equal(resolved.sources.line.level,'rule');
  assert.equal(resolved.style.color,'#111111');
  assert.throws(()=>prepare(seed,[operation('view.style.set',{scope:'rule',ruleId:'missing-rule'},'color',{value:'#fff'})]),/rule missing-rule is missing/);
  for(const target of [{scope:'layer',layerId:'missing'},
    {scope:'display',displayId:'missing'},{scope:'branch',displayId:'display:letter:letters',branchId:'missing'}]){
    assert.throws(()=>prepare(withTwoViews,[operation('view.style.set',target,'color',{value:'#fff'})]),/missing/);
  }
  assert.throws(()=>prepare(withTwoViews,[operation('view.style.set',{scope:'view'},'unknown',{value:1})]),/unsupported edge style property/);
  assert.throws(()=>prepare(withTwoViews,[operation('view.style.set',{scope:'view'},'color',{value:'red'})]),/#RRGGBB/);
  assert.throws(()=>prepare(withTwoViews,[operation('view.style.set',{scope:'view'},'opacity',{value:2})]),/between 0 and 1/);
});

test('CLI preview and apply write one style override and style explain reports effective value and source',async()=>{
  const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-style-commands-')),safe=await realpath(temp);
  assert.equal(dirname(safe),tempBase);assert.ok(basename(safe).startsWith('mailuo-style-commands-'));
  const workspace=join(temp,'base.json'),operations=join(temp,'ops.json'),output=join(temp,'out.json'),bad=join(temp,'bad.json');
  const ops=[
    operation('view.style.set',{scope:'layer',layerId:'layer:letters'},'color',{value:'#ff0000'}),
    operation('view.style.set',{scope:'display',displayId:'display:letter:letters'},'widthPx',{value:3}),
    operation('view.style.set',{scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'name',{value:'甲致乙'}),
  ];
  const expected=prepare(withTwoViews,ops);
  const badOps=[operation('view.style.set',{scope:'view'},'opacity',{value:9})];
  try{
    await writeFile(workspace,JSON.stringify(withTwoViews,null,2));await writeFile(operations,JSON.stringify(ops));
    await writeFile(bad,JSON.stringify(badOps));
    const preview=cli('preview','--workspace',workspace,'--operations',operations);
    assert.equal(preview.status,0,preview.stderr);assert.deepEqual(JSON.parse(preview.stdout).changes,expected.changes);
    const apply=cli('apply','--workspace',workspace,'--operations',operations,'--output',output);
    assert.equal(apply.status,0,apply.stderr);
    const written=JSON.parse(await readFile(output,'utf8'));
    assert.deepEqual(written,expected.workspace);
    assert.deepEqual(written.relations,withTwoViews.relations);assert.deepEqual(written.records,withTwoViews.records);
    const explain=cli('style','explain','--workspace',output,'--view',viewId,'--display','display:letter:letters','--branch','sender','--json');
    assert.equal(explain.status,0,explain.stderr);
    const explained=JSON.parse(explain.stdout),resolution=explained.resolution;
    assert.equal(resolution.status,'resolved');
    assert.equal(resolution.style.color,'#ff0000');assert.equal(resolution.sources.color.level,'layer');
    assert.equal(resolution.style.widthPx,3);assert.equal(resolution.sources.widthPx.level,'display');
    assert.equal(resolution.style.name,'甲致乙');assert.equal(resolution.sources.name.level,'branch');
    const badApply=cli('apply','--workspace',workspace,'--operations',bad,'--output',join(temp,'failed.json'));
    assert.notEqual(badApply.status,0);assert.match(badApply.stderr,/between 0 and 1/);
    assert.equal((await readdir(temp)).includes('failed.json'),false);
  }finally{
    for(const entry of await readdir(safe)){const file=resolve(safe,entry);assert.ok(file.startsWith(safe+sep));await unlink(file);}
    await rmdir(safe);
  }
});

test('node style commands share the same set/clear path and stay per display',()=>{
  const set=prepare(withTwoViews,[
    {type:'view.style.set',viewId,target:{scope:'view'},property:'shape',value:'diamond',kind:'node'},
    {type:'view.style.set',viewId,target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'fill',value:'#00ff00'},
  ]).workspace;
  const view=set.views.find(item=>item.id===viewId),prepared=prepareAuthoredStyles(view,editorFor(set).snapshot);
  assert.equal(prepared.status,'ready');
  const first=prepared.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
  assert.equal(first.style.shape,'diamond');assert.equal(first.style.fill,'#00ff00');
  const second=prepared.resolveNode({nodeDisplayId:'node:b:letters',stage:'overview'});
  assert.equal(second.style.shape,'diamond');assert.equal(second.style.fill,undefined);
  const cleared=prepare(set,[{type:'view.style.clear',viewId,target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'fill'}]).workspace;
  const after=prepareAuthoredStyles(cleared.views.find(item=>item.id===viewId),editorFor(cleared).snapshot);
  assert.equal(after.status,'ready');
  assert.equal(after.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).style.fill,undefined);
  assert.equal(after.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).style.shape,'diamond');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {migrateWorkspaceV2ToV3,decodeWorkspaceV3,encodePackArchiveV3,decodePackArchiveV3} from '../../dist/package-io/src/index.js';
import {createAuthoredLayerWithDepth} from '../../dist/view-engine/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const selected=['node:a:letters','node:c:letters'];
const labels={'person:a':'甲','person:c':'丙','person:d':'丁','person:e':'戊'};
const existing={sourceLayerId:'layer:letters',existingLayerId:'layer:target'};
const fresh={sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'复制层',visible:true}};
const request=target=>({viewId:'view:layers',selectedNodeDisplayIds:selected,targets:[target],recordLabels:labels});
const locator=(versionId,pageId)=>({sourceId:'source:letter',versionId,pageId,range:{start:0,end:2},excerpt:'甲乙'});
function ids(){const counts=new Map();return kind=>{const n=(counts.get(kind)??0)+1;counts.set(kind,n);return `copy:${kind}:${n}`;};}
function branches(prefix,recipient){return [
  {id:`${prefix}:sender`,role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'},
  {id:`${prefix}:recipient`,role:'recipient',participantId:recipient,nodeDisplayId:`node:${recipient.slice(-1)}:letters`},
  {id:`${prefix}:author`,role:'author',participantId:'person:a',nodeDisplayId:'node:a:letters'},
  {id:`${prefix}:carrier`,role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'}];}
async function pendingSample(){
  const w=structuredClone(fixture),original=Buffer.from([0,1,127,254,255]);w.formatVersion='0.5.2';
  w.exchange={format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'source.zip',size:original.length,
    sha256:createHash('sha256').update(original).digest('hex'),base64:original.toString('base64')}};
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
    {id:'person:d',typeId:'fixture.person',schemaVersion:1,fields:{name:'丁'}},
    {id:'person:e',typeId:'fixture.person',schemaVersion:1,fields:{name:'戊'}});
  w.relations[0].roles.carrier=['person:c'];w.relations[0].opaqueRelation={source:'保留'};
  w.relations.push({id:'relation:complete',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:a'],recipient:['person:c'],author:['person:a'],carrier:['person:c']},
    fields:{alias:'完整关系',source_id:'source:letter'}},
    {id:'relation:outside',typeId:'fixture.correspondence',schemaVersion:1,
      roles:{sender:['person:a'],recipient:['person:d'],author:['person:a'],carrier:['person:c']},
      fields:{alias:'外部关系',source_id:'source:letter'}});
  const config=w.views[0].authoredDisplay;
  config.layers.push({id:'layer:target',name:'已有目标',visible:true});
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}},
    {id:'node:d:letters',entityId:'person:d',layerId:'layer:letters',position:{x:320,y:20}},
    {id:'node:e:target',entityId:'person:e',layerId:'layer:target',position:{x:100,y:120}});
  config.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  config.relationDisplays.push({id:'display:complete',relationId:'relation:complete',layerId:'layer:letters',branches:branches('complete','person:c')},
    {id:'display:outside',relationId:'relation:outside',layerId:'layer:letters',branches:branches('outside','person:d')});
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{layers:[{layerId:'layer:target',style:{fill:'#00aa00'}}],displays:[
      {nodeDisplayId:'node:a:letters',style:{shape:'square'}},{nodeDisplayId:'node:e:target',style:{shape:'diamond'}}]},
    edge:{displays:[{displayId:'display:letter:letters',style:{color:'#123456'},
      branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信'}]},
    {sourceId:'source:letter',versionId:'v2',pages:[{pageId:'p2',text:'甲乙通信'}]}];
  w.citations=[{id:'citation:pending',target:{kind:'relation',id:'relation:letter'},locator:locator('v2','p2'),
    originalLocator:locator('v1','p1'),history:[locator('v1','p1')],status:'verified',evidence:{note:'保留证据'}},
    {id:'citation:complete',target:{kind:'relation',id:'relation:complete'},locator:locator('v1','p1'),
      originalLocator:locator('v1','p1'),status:'unverified'},
    {id:'citation:outside',target:{kind:'relation',id:'relation:outside'},locator:locator('v1','p1'),
      originalLocator:locator('v1','p1'),status:'unverified'},
    {id:'citation:record',target:{kind:'record',id:'person:a'},locator:locator('v1','p1'),
      originalLocator:locator('v1','p1'),status:'unverified'}];
  const v3=await migrateWorkspaceV2ToV3(w),deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const preview=await commands.previewNodeDeletionV3(v3,deletion);
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));
  return (await commands.stageNodeDeletionV3(v3,preview)).workspace;
}
async function makePlan(workspace,target=existing){
  assert.equal(typeof commands.planWorkspaceSelectionCopy,'function','versioned copy planner must be exported');
  if(workspace.formatVersion==='0.5.3'&&target.newLayer&&!Object.hasOwn(target.newLayer,'mailuoLayerDepth'))
    target={...target,newLayer:createAuthoredLayerWithDepth(workspace.views[0].authoredDisplay,target.newLayer).layers.at(-1)};
  return commands.planWorkspaceSelectionCopy(workspace,request(target),ids());
}

test('V3 copy preview refuses unplanned or invalid new-layer depths without changing source data',async()=>{
  const before=await pendingSample(),saved=structuredClone(before);
  before.views[0].authoredDisplay.layers.find(layer=>layer.id==='layer:people').mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
  const baseline=structuredClone(before);
  for(const newLayer of [fresh.newLayer,{...fresh.newLayer,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:'bad'}}]){
    const plan=await commands.planWorkspaceSelectionCopy(before,request({...fresh,newLayer}),ids());
    assert.equal(plan.canCommit,false);
    assert.ok(plan.conflicts.some(item=>item.kind==='new-layer-depth-required'||item.kind==='new-layer-depth-invalid'));
    await assert.rejects(commands.commitWorkspaceSelectionCopy(before,plan),/conflict|unresolved/i);
    assert.deepEqual(before,baseline);
  }
  assert.equal(Object.hasOwn(saved.views[0].authoredDisplay.layers[1],'mailuoLayerDepth'),false);
});

test('unified V3 copy retains layer depth, incomplete relation, citations and undo across an archive',async()=>{
  const before=await pendingSample();
  before.views[0].authoredDisplay.layers.find(layer=>layer.id==='layer:people').mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
  const original=structuredClone(before);
  const newLayer=createAuthoredLayerWithDepth(before.views[0].authoredDisplay,fresh.newLayer).layers.at(-1);
  const plan=await makePlan(before,{...fresh,newLayer});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const result=await commands.commitWorkspaceSelectionCopy(before,plan),after=result.workspace;
  assert.equal(after.views[0].authoredDisplay.layers.at(-1).mailuoLayerDepth.depth,-13.5);
  assert.deepEqual(after.relations.find(item=>item.id==='copy:relation:1').mailuoRelationCompletion,
    before.relations.find(item=>item.id==='relation:letter').mailuoRelationCompletion);
  assert.deepEqual(after.relations.find(item=>item.id==='relation:letter'),before.relations.find(item=>item.id==='relation:letter'));
  assert.deepEqual(after.citations.find(item=>item.id==='copy:citation:1'),{...before.citations[0],id:'copy:citation:1',
    target:{...before.citations[0].target,id:'copy:relation:1'}});
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  assert.deepEqual((await decodePackArchiveV3(await encodePackArchiveV3(after))).raw,after);
  const undone=await commands.restoreWorkspaceSelectionCopy(after,result.history,'undo');assert.deepEqual(undone,before);
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(undone,result.history,'redo'),after);
  const changed=structuredClone(before);changed.views[0].authoredDisplay.layers[0].name='changed layer';
  await assert.rejects(commands.commitWorkspaceSelectionCopy(changed,plan),/stale|changed/i);
  assert.deepEqual(before,original);
});

test('V3 copies selected incomplete and complete relations with citations into new and existing layers',async()=>{
  for(const [target,layerId] of [[existing,'layer:target'],[fresh,'layer:copy']]){
    const before=await pendingSample(),snapshot=structuredClone(before),plan=await makePlan(before,target);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
    assert.deepEqual(plan.excludedRelationDisplayIds,['display:outside']);
    assert.deepEqual(plan.relations.map(item=>[item.sourceRelationId,item.newRelationId]),[
      ['relation:letter','copy:relation:1'],['relation:complete','copy:relation:2']]);
    assert.deepEqual(plan.citations.map(item=>[item.sourceCitationId,item.newCitationId,item.newRelationId]),[
      ['citation:pending','copy:citation:1','copy:relation:1'],['citation:complete','copy:citation:2','copy:relation:2']]);
    const result=await commands.commitWorkspaceSelectionCopy(before,plan),after=result.workspace;
    assert.equal(after.formatVersion,'0.5.3');assert.deepEqual(after.records,before.records);
    assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
    assert.deepEqual(after.exchange,before.exchange);
    for(const relation of before.relations)assert.deepEqual(after.relations.find(item=>item.id===relation.id),relation);
    const pending=after.relations.find(item=>item.id==='copy:relation:1');
    assert.deepEqual(pending.roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
    assert.deepEqual(pending.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',
      missing:[{role:'recipient',minimum:1,actual:0}]});
    assert.deepEqual(pending.fields,before.relations.find(item=>item.id==='relation:letter').fields);
    assert.deepEqual(pending.opaqueRelation,{source:'保留'});
    const complete=after.relations.find(item=>item.id==='copy:relation:2');
    assert.equal(Object.hasOwn(complete,'mailuoRelationCompletion'),false);
    assert.deepEqual(complete.roles,before.relations.find(item=>item.id==='relation:complete').roles);
    assert.deepEqual(after.citations.slice(0,before.citations.length),before.citations);
    assert.deepEqual(after.citations.slice(-2),[0,1].map((index)=>({...before.citations[index],id:`copy:citation:${index+1}`,
      target:{...before.citations[index].target,id:`copy:relation:${index+1}`}})));
    const oldView=before.views[0].authoredDisplay,nextView=after.views[0].authoredDisplay;
    assert.deepEqual(nextView.nodeDisplays.slice(0,oldView.nodeDisplays.length),oldView.nodeDisplays);
    assert.deepEqual(nextView.relationDisplays.slice(0,oldView.relationDisplays.length),oldView.relationDisplays);
    assert.deepEqual(nextView.nodeDisplays.slice(-2).map(item=>[item.entityId,item.layerId]),[['person:a',layerId],['person:c',layerId]]);
    const display=nextView.relationDisplays.find(item=>item.relationId==='copy:relation:1');
    assert.deepEqual(display.branches.map(item=>[item.role,item.participantId,item.nodeDisplayId]),[
      ['sender','person:a','copy:node-display:1'],['author','person:a','copy:node-display:1'],
      ['carrier','person:c','copy:node-display:2']]);
    assert.deepEqual(after.views[1],before.views[1]);
    const decoded=await decodeWorkspaceV3(JSON.stringify(after));
    const styles=prepareAuthoredStyles(decoded.views[0],decoded.editor.snapshot);
    assert.equal(styles.status,'ready');
    assert.equal(styles.resolveNode({nodeDisplayId:'copy:node-display:1',stage:'overview'}).style.shape,'square');
    if(layerId==='layer:target'){
      assert.equal(styles.resolveNode({nodeDisplayId:'copy:node-display:1',stage:'overview'}).style.fill,'#00aa00');
      assert.equal(styles.resolveNode({nodeDisplayId:'node:e:target',stage:'overview'}).style.shape,'diamond');
      assert.deepEqual(after.views[0].authoredStyles.node.layers,before.views[0].authoredStyles.node.layers);
    }
    assert.equal(styles.resolveEdge({displayId:display.id,branchId:display.branches[0].id}).style.line,'dashed');
    assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(after,result.history,'undo'),before);
    assert.deepEqual(before,snapshot);
  }
});

test('V3 copy saves and reopens in a new process with undo and original project bytes',async()=>{
  const before=await pendingSample(),plan=await makePlan(before),committed=await commands.commitWorkspaceSelectionCopy(before,plan);
  const source=Buffer.from(JSON.stringify(before)),original=await convertWorkspaceToProject(source,{name:'待补全复制',sourceName:'input.json'});
  const container=await decodeProject(original),attachment=Uint8Array.of(3,0,255,126);
  container.manifest.resources.push({kind:'attachment',path:'attachments/evidence.bin',size:attachment.length,
    sha256:createHash('sha256').update(attachment).digest('hex'),required:false});
  container.resources.set('attachments/evidence.bin',attachment);
  const updated=await replaceProjectWorkspace(container,Buffer.from(JSON.stringify(committed.workspace)));
  const bytes=await encodeProject(updated),temp=await mkdtemp(join(tmpdir(),'mailuo-copy-v3-'));
  const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-copy-v3-'));
  try{
    const file=join(actual,'copied.mlproj'),historyFile=join(actual,'history.json');
    await writeFile(file,bytes,{flag:'wx'});await writeFile(historyFile,JSON.stringify(committed.history),{flag:'wx'});
    const reopened=await decodeProject(await readFile(file));
    assert.deepEqual(reopened.workspace,committed.workspace);assert.deepEqual(Buffer.from(reopened.resources.get('original/input')),source);
    assert.deepEqual(reopened.resources.get('attachments/evidence.bin'),attachment);
    const script="import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';import {restoreWorkspaceSelectionCopy} from './dist/workspace-commands/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));const h=JSON.parse(await readFile(process.argv[2],'utf8'));const undone=await restoreWorkspaceSelectionCopy(p.workspace,h,'undo');const redone=await restoreWorkspaceSelectionCopy(undone,h,'redo');process.stdout.write(JSON.stringify({undone,redone}));";
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file,historyFile],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    const replay=JSON.parse(child.stdout);assert.deepEqual(replay.undone,before);assert.deepEqual(replay.redone,committed.workspace);
  }finally{await rm(actual,{recursive:true,force:true});}
});

test('an unselected existing participant excludes both complete and incomplete relations',async()=>{
  const before=await pendingSample(),snapshot=structuredClone(before);
  const plannedLayer=createAuthoredLayerWithDepth(before.views[0].authoredDisplay,fresh.newLayer).layers.at(-1);
  const plan=await commands.planWorkspaceSelectionCopy(before,{...request({...fresh,newLayer:plannedLayer}),selectedNodeDisplayIds:['node:a:letters']},ids());
  assert.equal(plan.canCommit,true);assert.deepEqual(plan.relations,[]);assert.deepEqual(plan.citations,[]);
  assert.deepEqual(plan.excludedRelationDisplayIds,['display:letter:letters','display:complete','display:outside']);
  const after=(await commands.commitWorkspaceSelectionCopy(before,plan)).workspace;
  assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.citations,before.citations);assert.deepEqual(before,snapshot);
});

test('invalid completion markers, changed inputs and unknown versions fail atomically',async()=>{
  const before=await pendingSample(),malformed=structuredClone(before);
  malformed.relations.find(item=>item.id==='relation:letter').mailuoRelationCompletion.missing[0].actual=1;
  const badSnapshot=structuredClone(malformed);
  await assert.rejects(commands.planWorkspaceSelectionCopy(malformed,request(fresh),ids()),/completion|marker/i);
  assert.deepEqual(malformed,badSnapshot);
  const plan=await makePlan(before),changed=structuredClone(before);changed.citations[0].evidence.note='并发修改';
  const changedSnapshot=structuredClone(changed);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(changed,plan),/stale|changed/i);assert.deepEqual(changed,changedSnapshot);
  const future=structuredClone(before);future.formatVersion='0.5.4';const futureSnapshot=structuredClone(future);
  await assert.rejects(commands.planWorkspaceSelectionCopy(future,request(fresh),ids()),/unsupported/i);assert.deepEqual(future,futureSnapshot);
  const corrupt=structuredClone(before);corrupt.exchange.origin.sha256='0'.repeat(64);const corruptSnapshot=structuredClone(corrupt);
  await assert.rejects(commands.planWorkspaceSelectionCopy(corrupt,request(fresh),ids()),/checksum/i);
  assert.deepEqual(corrupt,corruptSnapshot);
});

test('an opaque citation with no defined version locator blocks the preview without changing evidence',async()=>{
  const before=await pendingSample();before.citations.push({id:'citation:opaque',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',page:'12'},unrecognized:{note:'保留原文'}});
  const snapshot=structuredClone(before),plan=await makePlan(before);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.conflicts.some(item=>item.kind==='citation-resource-not-supported'));
  await assert.rejects(commands.commitWorkspaceSelectionCopy(before,plan),/conflict|blocked/i);
  assert.deepEqual(before,snapshot);
});

test('new identities cannot attach to an orphan reference in another view or opaque evidence',async()=>{
  const otherView=await pendingSample();
  otherView.views.push({id:'view:orphan',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:'layer:old',name:'旧层',visible:true}],nodeDisplays:[],relationDisplays:[
      {id:'display:orphan',relationId:'copy:relation:1',layerId:'layer:old',branches:[]}]}});
  const originalView=structuredClone(otherView);
  await assert.rejects(makePlan(otherView),/duplicate|reserved/i);assert.deepEqual(otherView,originalView);
  const opaque=await pendingSample();opaque.citations[0].evidence={note:'copy:citation:1'};
  const originalOpaque=structuredClone(opaque);
  await assert.rejects(makePlan(opaque),/duplicate|reserved/i);assert.deepEqual(opaque,originalOpaque);
});

test('an injected graph operation cannot be smuggled into a versioned preview',async()=>{
  const before=await pendingSample(),plan=await makePlan(before),snapshot=structuredClone(before);
  const altered={...structuredClone(plan),operations:[{type:'record.delete',id:'person:a'}]};
  await assert.rejects(commands.commitWorkspaceSelectionCopy(before,altered),/preview|plan|changed/i);
  assert.deepEqual(before,snapshot);
});

test('the graph engine can only copy an existing incomplete relation without changing its content',async()=>{
  const before=await pendingSample(),decoded=await decodeWorkspaceV3(JSON.stringify(before));
  const editor=decoded.editor,initial=editor.exportSession(),source=editor.snapshot.relations.get('relation:letter');
  for(const op of [
    {type:'relation.copy-incomplete',sourceId:'relation:missing',id:'relation:new'},
    {type:'relation.copy-incomplete',sourceId:'relation:letter',id:'relation:letter'},
    {type:'relation.copy-incomplete',sourceId:'relation:complete',id:'relation:new'},
    {type:'relation.copy-incomplete',sourceId:'relation:letter',id:'relation:new',expectedRevision:999},
    {type:'relation.copy-incomplete',sourceId:'relation:letter',id:'relation:new',fields:{forged:true}},
  ]){
    assert.throws(()=>editor.transact([op]),/missing|duplicate|incomplete|stale|invalid|unsupported/i);
    assert.deepEqual(editor.exportSession(),initial);
  }
  editor.transact([{type:'relation.copy-incomplete',sourceId:'relation:letter',id:'relation:new',expectedRevision:source.revision??0}]);
  const copied=editor.snapshot.relations.get('relation:new');
  assert.deepEqual(copied,{...source,id:'relation:new',revision:1});
  assert.deepEqual(editor.snapshot.relations.get('relation:letter'),source);
  assert.equal(editor.undo(),true);assert.deepEqual(editor.snapshot.relations.get('relation:letter'),source);
  assert.equal(editor.snapshot.relations.has('relation:new'),false);
});

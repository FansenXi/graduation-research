import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject} from '../../dist/project-files/src/index.js';
import {decodeZipBytes,encodeZipBytes} from '../../dist/archive-engine/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const enc=new TextEncoder(),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const attachment=Uint8Array.of(0,255,3,128,42,13,10),unrelated=Uint8Array.of(9,8,7);
const locator={sourceId:'source:letter',versionId:'v1',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'};
const request={sourceViewId:'view:layers',targetViewId:'view:target',
  selectedNodeDisplayIds:['node:a:letters','node:b:people'],
  targets:[{sourceLayerId:'layer:letters',existingLayerId:'target:layer'},
    {sourceLayerId:'layer:people',newLayer:{id:'target:new-layer',name:'新层',visible:true,
      mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-5.5}}}]};
const idFactory=()=>{const n=new Map();return kind=>{n.set(kind,(n.get(kind)??0)+1);return `copy:${kind}:${n.get(kind)}`;};};

async function projectBytes(workspace,withAttachment=false){
  const bytes=await convertWorkspaceToProject(enc.encode(JSON.stringify(workspace)),{name:workspace.id,sourceName:'input.json'});
  if(!withAttachment)return bytes;
  const p=await decodeProject(bytes);
  p.manifest.resources.push({kind:'attachment',path:'attachments/evidence.bin',size:attachment.length,sha256:sha(attachment),required:false});
  p.manifest.resources.push({kind:'attachment',path:'attachments/unrelated.bin',size:unrelated.length,sha256:sha(unrelated),required:false});
  p.resources.set('attachments/evidence.bin',attachment);p.resources.set('attachments/unrelated.bin',unrelated);return encodeProject(p);
}
async function sample(){
  const source=structuredClone(fixture);source.formatVersion='0.5.2';source.id='project:source';
  source.exchange={format:'mailuo-exchange',version:1};source.views=source.views.slice(0,1);
  const cfg=source.views[0].authoredDisplay;
  cfg.relationDisplays.push({id:'display:cross',relationId:'relation:letter',layerId:'layer:letters',branches:[
    {id:'cross:sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'},
    {id:'cross:recipient',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:people'},
    {id:'cross:author',role:'author',participantId:'person:a',nodeDisplayId:'node:a:letters'}]});
  cfg.transitions=[{id:'transition:ab',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];
  source.sources[0].attachmentPath='attachments/evidence.bin';
  source.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'page:1',text:'甲乙通信'}],vendor:{note:'保留'}}];
  source.citations=[{id:'citation:relation',target:{kind:'relation',id:'relation:letter'},locator,
    originalLocator:locator,history:[locator],status:'verified',evidence:{note:'原始依据'}},
    {id:'citation:record',target:{kind:'record',id:'person:a'},locator,originalLocator:locator,status:'unverified'}];
  const target={format:'mailuo-workspace',formatVersion:'0.5.2',id:'project:target',schema:structuredClone(source.schema),
    records:[{id:'target:existing',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲'},note:'目标原记录'}],
    relations:[],sources:[],sourceVersions:[],citations:[],exchange:{format:'mailuo-exchange',version:1},
    views:[{id:'view:target',label:'目标视图',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:[{id:'target:layer',name:'已有层',visible:true}],nodeDisplays:[{id:'target:existing-display',entityId:'target:existing',layerId:'target:layer'}],
      relationDisplays:[]}}]};
  return {source:await migrateWorkspaceV2ToV3(source),target:await migrateWorkspaceV2ToV3(target)};
}
function resolved(kind='copy'){return {...structuredClone(request),attachments:[{sourcePath:'attachments/evidence.bin',kind:'copy'}],otherResources:'exclude',
  recordResolutions:{'person:a':kind==='copy'?{kind:'copy'}:{kind:'reuse',targetRecordId:'target:existing'}}};}
function api(){
  for(const name of ['planCrossProjectSelectionCopy','commitCrossProjectSelectionCopy','restoreCrossProjectSelectionCopy'])
    assert.equal(typeof commands[name],'function',`${name} must be available to project and GUI callers`);
  return commands;
}

test('selection, distinct identities, relation evidence, cross-layer mapping, attachments and one undo',async()=>{
  const c=api(),s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target),sourceCopy=source.slice(),targetCopy=target.slice();
  const unresolved=await c.planCrossProjectSelectionCopy(source,target,request,idFactory());
  assert.equal(unresolved.canCommit,false);assert.ok(unresolved.conflicts.some(x=>x.kind==='record-name-conflict'&&x.sourceRecordId==='person:a'));
  assert.ok(unresolved.conflicts.some(x=>x.kind==='attachment-selection-required'));
  const plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.deepEqual(plan.records.map(x=>x.sourceRecordId).sort(),['person:a','person:b']);
  assert.deepEqual(plan.relations.map(x=>x.sourceDisplayId),['display:cross']);
  assert.equal(plan.relations[0].label,'通信别名');assert.deepEqual(plan.sources[0].versionIds,['v1']);
  assert.deepEqual(plan.citations.find(x=>x.sourceCitationId==='citation:relation').locator,locator);
  assert.equal(plan.citations.find(x=>x.sourceCitationId==='citation:relation').status,'verified');
  assert.deepEqual(plan.citations.find(x=>x.sourceCitationId==='citation:relation').evidence,{note:'原始依据'});
  assert.ok(plan.excludedRelationDisplayIds.includes('display:letter:letters'));
  assert.equal(plan.transitions.length,1);assert.equal(plan.attachments.length,1);
  const result=await c.commitCrossProjectSelectionCopy(source,target,plan),opened=await decodeProject(result.projectBytes),w=opened.workspace;
  assert.equal(typeof result.history.source,'string');assert.equal(typeof result.history.before,'string');
  const a=plan.records.find(x=>x.sourceRecordId==='person:a').targetRecordId;
  const b=plan.records.find(x=>x.sourceRecordId==='person:b').targetRecordId;
  const rel=plan.relations[0],src=plan.sources[0].targetSourceId;
  assert.notEqual(a,'person:a');assert.notEqual(a,'target:existing');assert.notEqual(b,'person:b');
  assert.deepEqual(w.records.find(x=>x.id==='target:existing'),s.target.records[0]);
  assert.deepEqual(w.relations.find(x=>x.id===rel.targetRelationId).roles,{sender:[a],recipient:[b],author:[a]});
  assert.equal(w.relations.find(x=>x.id===rel.targetRelationId).fields.source_id,src);
  assert.deepEqual(w.sources.find(x=>x.id===src),{...s.source.sources[0],id:src});
  assert.deepEqual(w.sourceVersions.find(x=>x.sourceId===src),{...s.source.sourceVersions[0],sourceId:src});
  assert.equal(w.citations.length,2);
  for(const citation of w.citations){assert.equal(citation.locator.sourceId,src);assert.equal(citation.originalLocator.sourceId,src);}
  const copiedCitation=w.citations.find(x=>x.target.kind==='relation');
  assert.equal(copiedCitation.target.id,rel.targetRelationId);assert.deepEqual(copiedCitation.locator,{...locator,sourceId:src});
  assert.deepEqual(copiedCitation.history,[{...locator,sourceId:src}]);assert.equal(copiedCitation.status,'verified');
  assert.deepEqual(copiedCitation.evidence,{note:'原始依据'});
  const display=w.views[0].authoredDisplay,transition=display.transitions.at(-1);
  assert.deepEqual([transition.upperNodeDisplayId,transition.lowerNodeDisplayId],plan.nodes.map(x=>x.targetDisplayId));
  assert.equal(display.layers.find(x=>x.id==='target:new-layer').mailuoLayerDepth.depth,-5.5);
  assert.deepEqual(opened.resources.get('attachments/evidence.bin'),attachment);
  assert.equal(opened.resources.has('attachments/unrelated.bin'),false);
  assert.deepEqual(await c.restoreCrossProjectSelectionCopy(result.projectBytes,result.history,'undo'),target);
  assert.deepEqual(await c.restoreCrossProjectSelectionCopy(target,result.history,'redo'),result.projectBytes);
  assert.deepEqual(source,sourceCopy);assert.deepEqual(target,targetCopy);
});

test('explicit reuse preserves the existing target record and binds copied displays to it',async()=>{
  const c=api(),s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target);
  const plan=await c.planCrossProjectSelectionCopy(source,target,resolved('reuse'),idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.equal(plan.records.find(x=>x.sourceRecordId==='person:a').targetRecordId,'target:existing');
  const opened=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,plan)).projectBytes);
  assert.deepEqual(opened.workspace.records.find(x=>x.id==='target:existing'),s.target.records[0]);
  assert.equal(opened.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===plan.nodes[0].targetDisplayId).entityId,'target:existing');
});

test('two selected displays of one source object keep one target identity',async()=>{
  const c=api(),s=await sample();s.source.views[0].authoredDisplay.transitions=[{id:'transition:aa',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  const operation=resolved();operation.selectedNodeDisplayIds=['node:a:letters','node:a:people'];
  const source=await projectBytes(s.source,true),target=await projectBytes(s.target);
  const plan=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));assert.equal(plan.records.length,1);assert.equal(plan.nodes.length,2);
  assert.equal(plan.nodes[0].targetRecordId,plan.nodes[1].targetRecordId);assert.notEqual(plan.nodes[0].targetDisplayId,plan.nodes[1].targetDisplayId);
  assert.equal(plan.relations.length,0);assert.equal(plan.transitions.length,1);
  const after=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,plan)).projectBytes);
  assert.equal(after.workspace.records.length,2);assert.equal(after.workspace.views[0].authoredDisplay.transitions.length,1);
});

test('unrelated attachments require an explicit choice and are not automatically imported',async()=>{
  const c=api(),s=await sample();delete s.source.sources[0].attachmentPath;
  const source=await projectBytes(s.source,true),target=await projectBytes(s.target),operation=resolved();delete operation.attachments;
  const undecided=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(undecided.availableAttachments.length,2);assert.ok(undecided.conflicts.some(x=>x.kind==='attachment-selection-required'));
  operation.attachments=[];const empty=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(empty.canCommit,true,JSON.stringify(empty.conflicts));
  const output=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,empty)).projectBytes);
  assert.equal(output.resources.has('attachments/evidence.bin'),false);assert.equal(output.resources.has('attachments/unrelated.bin'),false);
});

test('originals and opaque project resources require an explicit omission choice and referenced ones block',async()=>{
  const c=api(),s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target),operation=resolved();
  delete operation.otherResources;const undecided=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.ok(undecided.availableOtherResources.some(x=>x.kind==='original'&&x.path==='original/input'));
  assert.ok(undecided.conflicts.some(x=>x.kind==='other-resource-selection-required'));
  operation.otherResources='exclude';const excluded=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(excluded.canCommit,true,JSON.stringify(excluded.conflicts));
  s.source.sources[0].resourcePath='original/input';const referenced=await c.planCrossProjectSelectionCopy(await projectBytes(s.source,true),target,operation,idFactory());
  assert.equal(referenced.canCommit,false);assert.ok(referenced.conflicts.some(x=>x.kind==='unsupported-resource-reference'));
});

test('embedded exchange files require review and a referenced embedded file cannot be ignored',async()=>{
  const c=api(),s=await sample(),entry=(path,bytes)=>({path,size:bytes.length,sha256:sha(bytes),base64:Buffer.from(bytes).toString('base64')});
  const manifest=entry('manifest.json',Buffer.from('{}')),original=entry('evidence/original.bin',Buffer.from([0,255,7]));
  s.source.exchange.directory={kind:'directory',directories:['evidence'],files:[manifest,original],manifestSha256:manifest.sha256};
  const source=await projectBytes(s.source,true),target=await projectBytes(s.target),operation=resolved();
  const undecided=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.ok(undecided.availableExchangeResources.some(x=>x.path==='evidence/original.bin'));
  assert.ok(undecided.conflicts.some(x=>x.kind==='exchange-resource-selection-required'));
  operation.exchangeResources='exclude';const excluded=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(excluded.canCommit,true,JSON.stringify(excluded.conflicts));
  const output=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,excluded)).projectBytes);
  assert.equal(output.resources.has('evidence/original.bin'),false);
  s.source.sources[0].attachmentPath='evidence/original.bin';
  const referenced=await c.planCrossProjectSelectionCopy(await projectBytes(s.source,true),target,operation,idFactory());
  assert.equal(referenced.canCommit,false);assert.ok(referenced.conflicts.some(x=>x.kind==='exchange-resource-copy-not-supported'));
});

test('a source and target identity collision requires an explicit copy or reuse decision',async()=>{
  const c=api(),s=await sample();s.target.records[0].id='person:a';s.target.records[0].fields.name='不同对象';
  s.target.views[0].authoredDisplay.nodeDisplays[0].entityId='person:a';
  const source=await projectBytes(s.source,true),target=await projectBytes(s.target),operation=resolved();delete operation.recordResolutions;
  const undecided=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());
  assert.equal(undecided.canCommit,false);assert.ok(undecided.conflicts.some(x=>x.kind==='record-name-conflict'&&x.sourceRecordId==='person:a'));
  operation.recordResolutions={'person:a':{kind:'copy'}};
  const plan=await c.planCrossProjectSelectionCopy(source,target,operation,idFactory());assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const opened=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,plan)).projectBytes);
  assert.equal(opened.workspace.records.find(x=>x.id==='person:a').fields.name,'不同对象');
  assert.notEqual(plan.records.find(x=>x.sourceRecordId==='person:a').targetRecordId,'person:a');
});

test('unknown references, missing or colliding attachments and changed snapshots block without mutation',async()=>{
  const c=api(),s=await sample();s.source.records[0].vendor={reference:'person:b'};
  let source=await projectBytes(s.source,true),target=await projectBytes(s.target),copy=target.slice();
  const opaque=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(opaque.canCommit,false);assert.ok(opaque.conflicts.some(x=>x.kind==='opaque-reference'));
  await assert.rejects(c.commitCrossProjectSelectionCopy(source,target,opaque),/conflict|unresolved/i);assert.deepEqual(target,copy);
  s.source.records[0].vendor={reference:'foreign:missing'};
  const dangling=await c.planCrossProjectSelectionCopy(await projectBytes(s.source,true),target,resolved(),idFactory());
  assert.equal(dangling.canCommit,false);assert.ok(dangling.conflicts.some(x=>x.kind==='opaque-reference'));
  delete s.source.records[0].vendor;source=await projectBytes(s.source,true);
  const zip=decodeZipBytes(source);zip.delete('attachments/evidence.bin');const missing=encodeZipBytes(zip);
  await assert.rejects(c.planCrossProjectSelectionCopy(missing,target,resolved(),idFactory()),/missing.*resource|resource.*missing/i);
  const targetProject=await decodeProject(target),different=Uint8Array.of(1,2,3);
  targetProject.manifest.resources.push({kind:'attachment',path:'attachments/evidence.bin',size:different.length,sha256:sha(different)});
  targetProject.resources.set('attachments/evidence.bin',different);const conflicting=await encodeProject(targetProject);
  const collision=await c.planCrossProjectSelectionCopy(source,conflicting,resolved(),idFactory());
  assert.equal(collision.canCommit,false);assert.ok(collision.conflicts.some(x=>x.kind==='attachment-path-conflict'));
  const unselected=resolved();unselected.attachments=[];
  const noEvidence=await c.planCrossProjectSelectionCopy(source,target,unselected,idFactory());
  assert.equal(noEvidence.canCommit,false);assert.ok(noEvidence.conflicts.some(x=>x.kind==='attachment-selection-required'));
  const plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  const changedSource=source.slice();changedSource[changedSource.length-1]^=1;
  const changedTarget=target.slice();changedTarget[changedTarget.length-1]^=1;
  await assert.rejects(c.commitCrossProjectSelectionCopy(changedSource,target,plan),/stale|changed/i);
  await assert.rejects(c.commitCrossProjectSelectionCopy(source,changedTarget,plan),/stale|changed/i);
  assert.deepEqual(target,copy);
});

test('explicitly reused attachment must match the target bytes and resource description',async()=>{
  const c=api(),s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target);
  const original=await decodeProject(source),dest=await decodeProject(target),descriptor=original.manifest.resources.find(x=>x.path==='attachments/evidence.bin');
  dest.manifest.resources.push(structuredClone(descriptor));dest.resources.set(descriptor.path,attachment);
  const existing=await encodeProject(dest),copy=await c.planCrossProjectSelectionCopy(source,existing,resolved(),idFactory());
  assert.equal(copy.canCommit,false);assert.ok(copy.conflicts.some(x=>x.kind==='attachment-path-conflict'));
  const choice=resolved();choice.attachments[0].kind='reuse';
  const plan=await c.planCrossProjectSelectionCopy(source,existing,choice,idFactory());assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const after=await decodeProject((await c.commitCrossProjectSelectionCopy(source,existing,plan)).projectBytes);
  assert.deepEqual(after.resources.get(descriptor.path),attachment);
  assert.deepEqual(after.manifest.resources.filter(x=>x.path===descriptor.path),[descriptor]);
  const changed=await decodeProject(existing),different=Uint8Array.of(1,2,3);
  changed.manifest.resources.find(x=>x.path===descriptor.path).size=different.length;
  changed.manifest.resources.find(x=>x.path===descriptor.path).sha256=sha(different);changed.resources.set(descriptor.path,different);
  const bad=await c.planCrossProjectSelectionCopy(source,await encodeProject(changed),choice,idFactory());
  assert.equal(bad.canCommit,false);assert.ok(bad.conflicts.some(x=>x.kind==='attachment-reuse-conflict'));
});

test('a valid V3 pending relation keeps its missing role and citations across projects',async()=>{
  const c=api(),s=await sample();
  for(const w of [s.source,s.target])w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  s.source.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  s.source.relations[0].roles.carrier=['person:c'];
  const deletion={type:'record.delete-linked',id:'person:c',expectedRevision:0};
  const remove=await c.previewNodeDeletionV3(s.source,deletion);assert.equal(remove.canCommit,true,JSON.stringify(remove.blockers));
  const pending=(await c.stageNodeDeletionV3(s.source,remove)).workspace;
  assert.deepEqual(pending.relations[0].mailuoRelationCompletion.missing,[{role:'carrier',minimum:1,actual:0}]);
  const source=await projectBytes(pending,true),target=await projectBytes(s.target),plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const result=await c.commitCrossProjectSelectionCopy(source,target,plan),opened=await decodeProject(result.projectBytes);
  assert.deepEqual(opened.workspace.relations[0].mailuoRelationCompletion,pending.relations[0].mailuoRelationCompletion);
  assert.equal(opened.workspace.citations.find(x=>x.target.kind==='relation').target.id,plan.relations[0].targetRelationId);
  assert.deepEqual(await c.restoreCrossProjectSelectionCopy(result.projectBytes,result.history,'undo'),target);
});

test('typed record references are remapped within the selection and block when the referenced record is outside',async()=>{
  const c=api(),s=await sample();
  for(const w of [s.source,s.target])w.schema.recordTypes[0].fields.push({id:'link',dataType:'record-reference'});
  s.source.records[0].fields.link='person:b';
  let source=await projectBytes(s.source,true),target=await projectBytes(s.target),plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const opened=await decodeProject((await c.commitCrossProjectSelectionCopy(source,target,plan)).projectBytes);
  const a=plan.records.find(x=>x.sourceRecordId==='person:a').targetRecordId,b=plan.records.find(x=>x.sourceRecordId==='person:b').targetRecordId;
  assert.equal(opened.workspace.records.find(x=>x.id===a).fields.link,b);
  s.source.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});s.source.records[0].fields.link='person:c';
  source=await projectBytes(s.source,true);plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='reference-outside-selection'));
});

test('identity, opaque position, schema and unmapped relation layer conflicts are explicit',async()=>{
  const c=api(),s=await sample(),target=await projectBytes(s.target);
  let source=await projectBytes(s.source,true),plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),()=> 'target:existing');
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='identity-conflict'));
  s.source.views[0].authoredDisplay.nodeDisplays[0].position.precision='manual';
  source=await projectBytes(s.source,true);plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='position-metadata-not-supported'));
  delete s.source.views[0].authoredDisplay.nodeDisplays[0].position.precision;
  s.source.views[0].authoredDisplay.layers.push({id:'layer:third',name:'第三层',visible:true});
  s.source.views[0].authoredDisplay.relationDisplays.find(x=>x.id==='display:cross').layerId='layer:third';
  source=await projectBytes(s.source,true);plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='relation-layer-unmapped'));
  s.source.views[0].authoredDisplay.relationDisplays.find(x=>x.id==='display:cross').layerId='layer:letters';
  s.target.schema.relationTypes[0].label='不同定义';
  plan=await c.planCrossProjectSelectionCopy(await projectBytes(s.source,true),await projectBytes(s.target),resolved(),idFactory());
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='schema-conflict'));
});

test('unlisted resources, changed previews and concurrent snapshot mutations do not commit',async()=>{
  const c=api(),s=await sample();s.source.sources[0].attachmentPath='evidence/missing.bin';
  let source=await projectBytes(s.source,true),target=await projectBytes(s.target);
  let plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(x=>x.kind==='attachment-reference-missing'));
  s.source.sources[0].attachmentPath='attachments/evidence.bin';source=await projectBytes(s.source,true);
  plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  const tampered=structuredClone(plan);tampered.records[0].targetRecordId='target:existing';
  await assert.rejects(c.commitCrossProjectSelectionCopy(source,target,tampered),/preview changed/i);
  const sourceCopy=source.slice(),targetCopy=target.slice(),counter=idFactory();let changed=false;
  await assert.rejects(c.planCrossProjectSelectionCopy(source,target,resolved(),kind=>{
    if(!changed){changed=true;source[source.length-1]^=1;}return counter(kind);
  }),/stale|changed/i);
  source.set(sourceCopy);assert.deepEqual(target,targetCopy);
  const valid=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  const pending=c.commitCrossProjectSelectionCopy(source,target,valid);target[target.length-1]^=1;
  await assert.rejects(pending,/stale|changed/i);target.set(targetCopy);
  assert.deepEqual(source,sourceCopy);assert.deepEqual(target,targetCopy);
});

test('recognized instance and branch styles migrate without changing existing target styles',async()=>{
  const c=api(),s=await sample();
  s.source.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{defaults:{stroke:'#aaaaaa'},layers:[{layerId:'layer:people',style:{fill:'#ff0000'}}],
      rules:[{id:'source:rule',priority:1,match:{layerId:'layer:people'},style:{shape:'triangle'}}],
      displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square'}},{nodeDisplayId:'node:b:people',style:{stroke:'#123456'}}]},
    edge:{displays:[{displayId:'display:cross',style:{color:'#123456'},branches:[{branchId:'cross:sender',style:{line:'dashed'}}]}]}};
  s.target.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{defaults:{fill:'#0000ff'},layers:[{layerId:'target:layer',style:{fill:'#00aa00'}}],
      rules:[{id:'target:rule',priority:1,match:{layerId:'target:layer'},style:{stroke:'#eeeeee'}}],
      displays:[{nodeDisplayId:'target:existing-display',style:{shape:'diamond'}}]},
    edge:{layers:[{layerId:'target:layer',style:{widthPx:8}}]}};
  const source=await projectBytes(s.source,true),target=await projectBytes(s.target),plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const result=await c.commitCrossProjectSelectionCopy(source,target,plan),opened=await decodeProject(result.projectBytes),view=opened.workspace.views[0];
  const graph={records:new Map(opened.workspace.records.map(x=>[x.id,x])),relations:new Map(opened.workspace.relations.map(x=>[x.id,x]))};
  const styles=prepareAuthoredStyles(view,graph);assert.equal(styles.status,'ready');
  const a=plan.nodes.find(x=>x.sourceDisplayId==='node:a:letters').targetDisplayId;
  const b=plan.nodes.find(x=>x.sourceDisplayId==='node:b:people').targetDisplayId;
  assert.deepEqual(styles.resolveNode({nodeDisplayId:'target:existing-display',stage:'overview'}).style,{fill:'#00aa00',stroke:'#eeeeee',shape:'diamond'});
  assert.deepEqual(styles.resolveNode({nodeDisplayId:a,stage:'overview'}).style,{fill:'#00aa00',stroke:'#eeeeee',shape:'square'});
  assert.deepEqual(styles.resolveNode({nodeDisplayId:b,stage:'overview'}).style,{fill:'#ff0000',stroke:'#123456',shape:'triangle'});
  const copiedDisplay=view.authoredDisplay.relationDisplays.find(x=>x.id===plan.relations[0].targetDisplayId);
  const sender=copiedDisplay.branches.find(x=>x.role==='sender').id;
  assert.deepEqual(styles.resolveEdge({displayId:copiedDisplay.id,branchId:sender}).style,{widthPx:8,color:'#123456',line:'dashed'});
  assert.deepEqual(view.authoredStyles.node.rules.find(x=>x.id==='target:rule'),s.target.views[0].authoredStyles.node.rules[0]);
  assert.deepEqual(await c.restoreCrossProjectSelectionCopy(result.projectBytes,result.history,'undo'),target);
  s.source.views[0].authoredStyles.node.displays[0].style.vendor={reference:'person:a'};
  const blocked=await c.planCrossProjectSelectionCopy(await projectBytes(s.source,true),target,resolved(),idFactory());
  assert.equal(blocked.canCommit,false);assert.ok(blocked.conflicts.some(x=>x.kind==='style-copy-not-supported'));
});

test('project copy can be reopened in a new process and its externally held history restores the target',async()=>{
  const c=api(),s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target);
  const plan=await c.planCrossProjectSelectionCopy(source,target,resolved(),idFactory()),result=await c.commitCrossProjectSelectionCopy(source,target,plan);
  const dir=await mkdtemp(join(tmpdir(),'mailuo-cross-copy-'));
  try{
    const out=join(dir,'target.mlproj'),history=join(dir,'history.json');
    await writeFile(out,result.projectBytes);await writeFile(history,JSON.stringify(result.history));
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';import {restoreCrossProjectSelectionCopy} from './dist/workspace-commands/src/index.js';const p=await readFile(process.argv[1]),h=JSON.parse(await readFile(process.argv[2]));const d=await decodeProject(p);const u=await restoreCrossProjectSelectionCopy(p,h,'undo');process.stdout.write(JSON.stringify({records:d.workspace.records.length,attachment:[...d.resources.get('attachments/evidence.bin')],undo:[...u]}));",out,history],
      {cwd:process.cwd(),encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.equal(reopened.records,3);assert.deepEqual(reopened.attachment,[...attachment]);assert.deepEqual(reopened.undo,[...target]);
  }finally{const actual=await realpath(dir),root=await realpath(tmpdir());assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());
    assert.ok(basename(actual).startsWith('mailuo-cross-copy-'));await rm(actual,{recursive:true,force:true});}
});

test('CLI uses the same preview and transaction with exclusive output and externally held undo history',async()=>{
  const s=await sample(),source=await projectBytes(s.source,true),target=await projectBytes(s.target),dir=await mkdtemp(join(tmpdir(),'mailuo-cross-copy-'));
  try{
    const sourceFile=join(dir,'source.mlproj'),targetFile=join(dir,'target.mlproj'),requestFile=join(dir,'request.json'),
      planFile=join(dir,'plan.json'),output=join(dir,'output.mlproj'),historyFile=join(dir,'history.json'),undo=join(dir,'undo.mlproj');
    await writeFile(sourceFile,source);await writeFile(targetFile,target);await writeFile(requestFile,JSON.stringify(resolved()));
    const run=(...args)=>spawnSync(process.execPath,['tools/cross-project-copy.mjs',...args],{cwd:process.cwd(),encoding:'utf8'});
    const preview=run('preview','--source',sourceFile,'--target',targetFile,'--request',requestFile);
    assert.equal(preview.status,0,preview.stderr);const plan=JSON.parse(preview.stdout);assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
    await writeFile(planFile,JSON.stringify(plan));
    const changed=Uint8Array.from(target);changed[changed.length-1]^=1;const changedFile=join(dir,'changed.mlproj'),forbidden=join(dir,'forbidden.mlproj');
    await writeFile(changedFile,changed);
    const stale=run('apply','--source',sourceFile,'--target',changedFile,'--plan',planFile,'--output',forbidden);
    assert.notEqual(stale.status,0);assert.match(stale.stderr,/stale|changed/i);await assert.rejects(access(forbidden));
    const applied=run('apply','--source',sourceFile,'--target',targetFile,'--plan',planFile,'--output',output);
    assert.equal(applied.status,0,applied.stderr);const history=JSON.parse(applied.stdout);await writeFile(historyFile,JSON.stringify(history));
    const overwrite=run('apply','--source',sourceFile,'--target',targetFile,'--plan',planFile,'--output',output);
    assert.notEqual(overwrite.status,0);assert.deepEqual((await decodeProject(await readFile(output))).resources.get('attachments/evidence.bin'),attachment);
    const restored=run('restore','--input',output,'--history',historyFile,'--direction','undo','--output',undo);
    assert.equal(restored.status,0,restored.stderr);assert.deepEqual(await readFile(undo),Buffer.from(target));
    assert.deepEqual(await readFile(sourceFile),Buffer.from(source));assert.deepEqual(await readFile(targetFile),Buffer.from(target));
  }finally{const actual=await realpath(dir),root=await realpath(tmpdir());assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());
    assert.ok(basename(actual).startsWith('mailuo-cross-copy-'));await rm(actual,{recursive:true,force:true});}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,access,realpath,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject} from '../../dist/project-files/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const operation={type:'relation.layer.delete',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0};
function workspace({shared=false}={}){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.schema.relationTypes[0].id='history.rel.correspondence';w.relations[0].typeId='history.rel.correspondence';
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  if(!shared)w.views[0].authoredDisplay.relationDisplays.pop();
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'recipient',style:{name:'收信'}}]},
    ...(shared?[{displayId:'display:letter:people',style:{color:'#654321'}}]:[])]}};
  w.sources.push({id:'source:extra',title:'补充来源'});
  w.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'});
  w.relations[0].fields.source_ids=['source:letter','source:extra'];
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}];
  return w;
}
async function cleanup(temp){const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-relation-delete-'));
  await rm(actual,{recursive:true,force:true});}
const relationContext=()=>({format:'mailuo-research-context',formatVersion:'0.1',context:{id:'ctx',typeId:'test',label:'研究',
  focusRecordIds:['person:a'],macroAnchorIds:['person:a','person:b'],anchorIds:['anchor'],status:'draft',author:'test',version:1,
  createdAt:'2026-01-01',updatedAt:'2026-01-01'},sections:[],memberships:[],claims:[],paths:[],views:[],anchors:[
  {id:'anchor',contextId:'ctx',subject:{kind:'record',id:'person:a'},macroRecordId:'person:b',basis:'historical_relation',
    relationIds:['relation:letter'],status:'in_review',provenance:[{kind:'relation',id:'relation:letter'}]}]});

test('deleting an unshared relation removes its current-layer displays and direct citation in one undo',async()=>{
  const before=workspace(),snapshot=structuredClone(before);
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation');
  assert.equal(plan.relationId,'relation:letter');assert.equal(plan.layerId,'layer:letters');
  assert.deepEqual(plan.displayIds,['display:letter:letters']);
  assert.deepEqual(plan.citations.map(c=>[c.citationId,c.action]),[['citation:r','remove']]);
  assert.deepEqual(plan.preservedSources.map(s=>s.id),['source:letter','source:extra']);
  const result=await commands.stageRelationLayerDeletion(before,plan),after=result.workspace;
  assert.deepEqual(after.relations,[]);assert.deepEqual(after.citations,[]);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays,[]);
  assert.deepEqual(after.views[0].authoredStyles.edge.displays,[]);
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.views[1],before.views[1]);
  assert.deepEqual(before,snapshot);
  assert.deepEqual(await commands.undoRelationLayerDeletion(after,result.history),before);
  assert.deepEqual(await commands.redoRelationLayerDeletion(before,result.history),after);
  const tampered=structuredClone(result.history);tampered.before.records[0].fields.name='篡改';
  await assert.rejects(commands.undoRelationLayerDeletion(after,tampered),/altered|changed|stale/i);
  const changedPlan=structuredClone(plan);changedPlan.candidate.records=[];
  await assert.rejects(commands.stageRelationLayerDeletion(before,changedPlan),/preview changed/i);
  const stale=structuredClone(before);stale.views[0].label='其他修改';
  await assert.rejects(commands.stageRelationLayerDeletion(stale,plan),/stale|changed/i);
});

test('a custom same-name array is not reported as a source in deletion preview',async()=>{
  const before=workspace();before.schema.relationTypes[0].id='custom.link';before.relations[0].typeId='custom.link';
  before.schema.relationTypes[0].fields.find(field=>field.id==='source_ids').dataType='array';
  const original=structuredClone(before),plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.preservedSources.map(item=>item.id),['source:letter']);
  assert.deepEqual(before,original);
});

test('all same-relation displays in this layer are removed while other layers and evidence remain',async()=>{
  const before=workspace({shared:true}),config=before.views[0].authoredDisplay;
  config.relationDisplays.push({...structuredClone(config.relationDisplays[0]),id:'display:letter:also-letters'});
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
  assert.deepEqual(plan.displayIds,['display:letter:letters','display:letter:also-letters']);
  assert.ok(plan.retainedBy.some(item=>item.kind==='display'&&item.displayId==='display:letter:people'));
  assert.deepEqual(plan.citations.map(c=>[c.citationId,c.action]),[['citation:r','retain']]);
  const result=await commands.stageRelationLayerDeletion(before,plan),after=result.workspace;
  assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.citations,before.citations);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays,[before.views[0].authoredDisplay.relationDisplays[1]]);
  assert.deepEqual(after.views[0].authoredStyles.edge.displays,[before.views[0].authoredStyles.edge.displays[1]]);
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(await commands.undoRelationLayerDeletion(after,result.history),before);
  assert.deepEqual(await commands.redoRelationLayerDeletion(before,result.history),after);
  const edit=structuredClone(after.relations[0]);edit.fields.alias='另一层继续修改';
  const edited=await prepareAnyWorkspaceBatch(after,[{type:'relation.upsert',value:edit,expectedRevision:0}]);
  assert.equal(edited.workspace.relations[0].fields.alias,'另一层继续修改');
  assert.deepEqual(edited.workspace.views[0].authoredDisplay.relationDisplays,after.views[0].authoredDisplay.relationDisplays);
  assert.deepEqual(edited.workspace.citations,before.citations);
});

test('other live resources and unscoped views explicitly retain the relation and its citation',async()=>{
  const variants=[
    w=>{w.organization={version:1,lineages:[{id:'lineage',skeletonIds:['person:a'],baseRelationIds:['relation:letter'],steps:[]}]};},
    w=>{w.contexts=[relationContext()];},
    w=>{w.extension={reference:'relation:letter'};},
    w=>{w.extension={reference:'citation:r'};},
    w=>{w.views[1].authoredDisplay={format:'future-unknown',version:4};},
  ];
  for(const mutate of variants){
    const before=workspace();mutate(before);const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
    assert.ok(plan.retainedBy.length>0,JSON.stringify(plan));
    const result=await commands.stageRelationLayerDeletion(before,plan);
    assert.deepEqual(result.workspace.relations,before.relations);assert.deepEqual(result.workspace.citations,before.citations);
    assert.deepEqual(await commands.undoRelationLayerDeletion(result.workspace,result.history),before);
  }
});

test('an archived context is retained unchanged when its former relation is deleted',async()=>{
  const before=workspace();before.formatVersion='0.5.3';before.contextVersions=[relationContext()];
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation');
  const result=await commands.stageRelationLayerDeletion(before,plan);
  assert.deepEqual(result.workspace.contextVersions,before.contextVersions);assert.deepEqual(result.workspace.relations,[]);
  assert.deepEqual(await commands.undoRelationLayerDeletion(result.workspace,result.history),before);
});

test('opaque references to a removed display or branch block with no partial changes',async()=>{
  for(const mutate of [
    w=>{w.extension={target:'display:letter:letters'};},
    w=>{w.views[0].custom={'display:letter:letters':true};},
    w=>{w.views[0].authoredStyles.vendor={branch:'recipient'};},
    w=>{w.views[0].authoredDisplay.relationDisplays[0].vendor={note:'data that would be removed'};},
    w=>{w.views[0].authoredDisplay.relationDisplays[0].branches[0].vendor={note:'branch data that would be removed'};},
    w=>{w.views[0].authoredStyles.edge.displays[0].style.vendor={note:'data that would be removed'};},
    w=>{w.views[0].authoredStyles.edge.displays[0].branches[0].style.vendor={note:'branch style data that would be removed'};},
  ]){
    const before=workspace();mutate(before);const snapshot=structuredClone(before);
    const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'));
    await assert.rejects(commands.stageRelationLayerDeletion(before,plan),/unresolved/);assert.deepEqual(before,snapshot);
  }
});

test('an opaque cross-view link blocks deletion but local names in another view remain independent',async()=>{
  const before=workspace({shared:true}),other=before.views[1];
  other.authoredDisplay={format:'mailuo-authored-display',version:1,layers:[{id:'layer:other',name:'其他',visible:true}],
    nodeDisplays:[{id:'node:a:other',entityId:'person:a',layerId:'layer:other'},
      {id:'node:b:other',entityId:'person:b',layerId:'layer:other'}],
    relationDisplays:[{id:'display:letter:letters',relationId:'relation:letter',layerId:'layer:other',branches:[
      {id:'sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:other'},
      {id:'recipient',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:other'},
      {id:'author',role:'author',participantId:'person:a',nodeDisplayId:'node:a:other'}]}]};
  // The display and branch IDs are legal in another view; a local link stays local.
  other.localLink={targetViewId:'view:legacy',targetDisplayId:'display:letter:letters',targetBranchId:'recipient'};
  other.authoredDisplay.extension={scope:{viewId:'view:layers'},target:{displayId:'unrelated:display'}};
  const safe=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(safe.canCommit,true,JSON.stringify(safe.blockers));
  const after=(await commands.stageRelationLayerDeletion(before,safe)).workspace;
  assert.deepEqual(after.views[1],before.views[1]);
  for(const link of [
    {targetViewId:'view:layers',targetDisplayId:'display:letter:letters',targetBranchId:'recipient'},
    {targetViewId:'view:layers',targetBranchId:'recipient'},
    {nested:[{targetViewId:'view:layers',targetDisplayId:'display:letter:letters'}]},
    {scope:{viewId:'view:layers'},target:{displayId:'display:letter:letters',branchId:'recipient'}},
    {scope:{views:['view:layers']},targets:[{'display:letter:letters':{branch:'recipient'}}]},
    {'view:layers':{'display:letter:letters':{custom:true}}},
  ]){
    const input=structuredClone(before);input.views[1].externalLink=link;const snapshot=structuredClone(input);
    const plan=await commands.previewRelationLayerDeletion(input,operation);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));
    assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'&&item.resource.includes('externalLink')));
    await assert.rejects(commands.stageRelationLayerDeletion(input,plan),/unresolved/);assert.deepEqual(input,snapshot);
  }
  for(const location of ['display','style','direct-display']){
    const input=structuredClone(before),link={scope:{viewId:'view:layers'},target:{displayId:'display:letter:letters'}};
    if(location==='display')input.views[1].authoredDisplay.nodeDisplays[0].vendor=link;
    else if(location==='direct-display')Object.assign(input.views[1].authoredDisplay.nodeDisplays[0],
      {targetViewId:'view:layers',targetDisplayId:'display:letter:letters'});
    else input.views[1].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[{
      displayId:'display:letter:letters',style:{color:'#123456',vendor:link}}]}};
    const plan=await commands.previewRelationLayerDeletion(input,operation);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'));
  }
});

test('node deletion also blocks an explicit cross-view link while allowing the same local display ID',async()=>{
  const before=workspace(),other=before.views[1];
  other.authoredDisplay={format:'mailuo-authored-display',version:1,layers:[{id:'layer:other',name:'其他',visible:true}],
    nodeDisplays:[{id:'node:b:letters',entityId:'person:a',layerId:'layer:other'}],relationDisplays:[]};
  const op={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const safe=await commands.previewNodeDeletionV2(before,op);assert.equal(safe.canCommit,true,JSON.stringify(safe.blockers));
  const linked=structuredClone(before);linked.views[1].externalLink={scope:{viewId:'view:layers'},target:{nodeDisplayId:'node:b:letters'}};
  const snapshot=structuredClone(linked),plan=await commands.previewNodeDeletionV2(linked,op);
  assert.equal(plan.canCommit,false);assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'&&item.resource.includes('externalLink')));
  await assert.rejects(commands.stageNodeDeletionV2(linked,plan),/unresolved/);assert.deepEqual(linked,snapshot);
});

test('cross-view reference blockers prevent CLI and store publication',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-relation-delete-'));
  try{
    const before=workspace({shared:true});before.views[1].externalLink={scope:{viewId:'view:layers'},
      target:{displayId:'display:letter:letters',branchId:'recipient'}};
    const source=join(temp,'source.json'),ops=join(temp,'ops.json'),out=join(temp,'out.json');
    const original=Buffer.from(JSON.stringify(before));await writeFile(source,original);await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const preview=run('preview','--workspace',source,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    const summary=JSON.parse(preview.stdout);assert.equal(summary.blocked,true);
    const proof=summary.relationDeletionPreviews[0].previewSha256;
    const committed={...operation,expectedPreviewSha256:proof};await writeFile(ops,JSON.stringify([committed]));
    const failed=run('apply','--workspace',source,'--operations',ops,'--output',out);
    assert.notEqual(failed.status,0);assert.match(failed.stderr,/opaque-resource/);await assert.rejects(access(out));
    assert.deepEqual(await readFile(source),original);
    const store=join(temp,'store');await createWorkspaceStore(store,before);
    const p=await previewWorkspaceStore(store,{expectedRevision:0,operations:[operation]});assert.equal(p.blocked,true);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'blocked',operations:[committed]}),/opaque-resource/);
    const current=await readWorkspaceStore(store);assert.equal(current.revision,0);assert.deepEqual(current.workspace,before);
  }finally{await cleanup(temp);}
});

test('ordinary text matching a relation identity does not retain or block its deletion',async()=>{
  const before=workspace();before.records[0].fields.name='relation:letter';before.sources[0].title='relation:letter';
  before.views[0].authoredStyles.edge.defaults={name:'relation:letter'};
  before.contextVersions=[{format:'mailuo-research-context',formatVersion:'0.1',context:{id:'history',typeId:'test',label:'relation:letter',
    focusRecordIds:['person:a'],macroAnchorIds:['person:a','person:b'],status:'draft',author:'test',version:1,
    createdAt:'2026-01-01',updatedAt:'2026-01-01'},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]}];
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation',JSON.stringify(plan.retainedBy));
  const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.equal(after.views[0].authoredStyles.edge.defaults.name,'relation:letter');
});

test('a source and relation may share an ID without binding source references to the relation',async()=>{
  const before=workspace();before.sources[0].id='relation:letter';before.relations[0].fields.source_id='relation:letter';
  before.relations[0].fields.source_ids[0]='relation:letter';before.sourceVersions[0].sourceId='relation:letter';
  before.citations[0].locator.sourceId='relation:letter';
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation',JSON.stringify(plan.retainedBy));
  const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
});

test('research context and organization keep their typed source and record identities',async()=>{
  for(const kind of ['source','record']){
    const before=workspace(),id='relation:letter';
    const context=relationContext();context.anchors=[];context.context.anchorIds=[];
    if(kind==='source'){
      before.sources[0].id=id;before.sourceVersions[0].sourceId=id;before.citations[0].locator.sourceId=id;
      before.relations[0].fields.source_id=id;before.relations[0].fields.source_ids[0]=id;context.context.sourceIds=[id];
    }else{
      before.records.push({id,typeId:'fixture.person',schemaVersion:1,fields:{name:'同名记录'}});
      context.context.focusRecordIds=[id];before.organization={version:1,lineages:[{id:'lineage',skeletonIds:[id],steps:[]}]};
    }
    before.contexts=[context];const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation',JSON.stringify(plan.retainedBy));
    const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
    assert.deepEqual(after.contexts,before.contexts);assert.deepEqual(after.organization,before.organization);
  }
});

test('record identities stay distinct from equal relation and display identities',async()=>{
  for(const id of ['relation:letter','display:letter:letters']){
    const before=workspace();before.records.push({id,typeId:'fixture.person',schemaVersion:1,fields:{name:'同名记录'}});
    before.views[0].positions[id]={x:12,y:23};
    before.views[0].authoredDisplay.nodeDisplays.push({id:'node:collision',entityId:id,layerId:'layer:letters'});
    before.citations.push({id:'citation:record',target:{kind:'record',id},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',
      range:{start:0,end:2},excerpt:'证据'},status:'unverified'});
    const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation',JSON.stringify(plan.retainedBy));
    const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
    assert.deepEqual(after.records,before.records);assert.deepEqual(after.citations,[before.citations[1]]);
    assert.deepEqual(after.views[0].positions,before.views[0].positions);
  }
});

test('independent source-version, citation and node-display identities may match the removed relation display',async()=>{
  const before=workspace(),id='display:letter:letters';
  before.sourceVersions[0].versionId=id;before.sourceVersions[0].pages[0].pageId=id;
  before.citations[0].locator.versionId=id;before.citations[0].locator.pageId=id;
  before.citations.push({id:'relation:letter',target:{kind:'record',id:'person:a'},locator:{sourceId:'source:letter',
    versionId:id,pageId:id,range:{start:0,end:2},excerpt:'证据'},status:'unverified'});
  before.views[0].authoredDisplay.nodeDisplays.push({id,entityId:'person:a',layerId:'layer:letters'});
  before.views[0].authoredDisplay.transitions=[{id:'transition:one',upperNodeDisplayId:id,lowerNodeDisplayId:'node:a:people'}];
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation',JSON.stringify(plan.retainedBy));
  const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
  assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.citations,[before.citations[1]]);
  assert.deepEqual(after.views[0].authoredDisplay.transitions,before.views[0].authoredDisplay.transitions);
});

test('a relation and its selected display can have the same identity in their separate scopes',async()=>{
  for(const situation of ['isolated','other-layer','context']){
    const shared=situation==='other-layer';
    const before=workspace({shared}),id='relation:letter';
    if(situation==='context')before.contexts=[relationContext()];
    before.views[0].authoredDisplay.relationDisplays[0].id=id;
    before.views[0].authoredStyles.edge.displays[0].displayId=id;
    const plan=await commands.previewRelationLayerDeletion(before,{...operation,displayId:id});
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
    const retained=situation!=='isolated';
    assert.equal(plan.mode,retained?'remove-layer-displays':'delete-relation',JSON.stringify(plan.retainedBy));
    const after=(await commands.stageRelationLayerDeletion(before,plan)).workspace;
    assert.deepEqual(after.relations,retained?before.relations:[]);assert.deepEqual(after.citations,retained?before.citations:[]);
  }
});

test('invalid requests, opaque identities and stale operation proofs are rejected',async()=>{
  const before=workspace(),snapshot=structuredClone(before),plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.match(plan.previewSha256,/^[0-9a-f]{64}$/);
  for(const bad of [{...operation,displayId:'missing'},{...operation,expectedRelationRevision:1},
    {...operation,viewId:'view:legacy',expectedPreviewSha256:plan.previewSha256}]){
    const rejected=await commands.previewRelationLayerDeletion(before,bad);assert.equal(rejected.canCommit,false);
  }
  const named=workspace();named.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session',version:2};
  const blocked=await commands.previewRelationLayerDeletion(named,operation);assert.equal(blocked.canCommit,false);
  const duplicate=workspace();duplicate.citations.push({...duplicate.citations[0],target:{kind:'record',id:'person:a'}});
  const ambiguous=await commands.previewRelationLayerDeletion(duplicate,operation);
  assert.equal(ambiguous.canCommit,false);assert.ok(ambiguous.blockers.some(item=>item.kind==='citation-identity'));
  assert.deepEqual(before,snapshot);
  const changing=workspace(),pending=commands.previewRelationLayerDeletion(changing,operation);
  changing.views[0].label='预览期间修改';await assert.rejects(pending,/stale|changed/i);
});

test('a pending V3 relation and evidence survive a layer-only deletion and project reopen',async()=>{
  const input=workspace({shared:true});input.schema.relationTypes[0].roles.recipient.min=1;
  const migrated=await migrateWorkspaceV2ToV3(input),del={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const before=(await commands.stageNodeDeletionV3(migrated,await commands.previewNodeDeletionV3(migrated,del))).workspace;
  assert.equal(before.relations[0].mailuoRelationCompletion.status,'incomplete');
  const plan=await commands.previewRelationLayerDeletion(before,{...operation,expectedRelationRevision:1});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
  const result=await commands.stageRelationLayerDeletion(before,plan);
  const bytes=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(result.workspace)),{name:'关系删除',sourceName:'pending.json'});
  const reopened=(await decodeProject(bytes)).workspace;
  assert.deepEqual(reopened.relations,before.relations);assert.deepEqual(reopened.citations,before.citations);
  assert.deepEqual(await commands.undoRelationLayerDeletion(reopened,result.history),before);
});

test('deleting a V3 relation display preserves explicit depth and cross-layer navigation',async()=>{
  const before=await migrateWorkspaceV2ToV3(workspace({shared:true}));
  before.views[0].authoredDisplay.layers.forEach((layer,index)=>{
    layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:index===0?0:-index*5.5};
  });
  before.views[0].authoredDisplay.transitions=[{id:'route:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
  const result=await commands.stageRelationLayerDeletion(before,plan);
  assert.deepEqual(result.workspace.views[0].authoredDisplay.layers,before.views[0].authoredDisplay.layers);
  assert.deepEqual(result.workspace.views[0].authoredDisplay.transitions,before.views[0].authoredDisplay.transitions);
  const bytes=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(result.workspace)),{name:'层深',sourceName:'depth.json'});
  const reopened=(await decodeProject(bytes)).workspace;
  assert.deepEqual(await commands.undoRelationLayerDeletion(reopened,result.history),before);
});

test('reconnect, delete the split relation and undo both transactions in order',async()=>{
  for(const version of [2,3]){
    let before=workspace({shared:true});before.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
    before.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters'});
    if(version===3){before=await migrateWorkspaceV2ToV3(before);before.views[0].authoredDisplay.layers.forEach((layer,index)=>{
      layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:index===0?0:-index*5.5};});}
    const reconnect={type:'relation.branch.reconnect',viewId:'view:layers',displayId:'display:letter:letters',branchId:'recipient',
      targetNodeDisplayId:'node:c:letters',expectedRelationRevision:0,split:{relationId:'relation:new',citationIds:[{oldId:'citation:r',newId:'citation:new'}]}};
    const reconnectPlan=await commands.previewRelationReconnect(before,reconnect);
    assert.equal(reconnectPlan.canCommit,true,JSON.stringify(reconnectPlan.blockers));
    const changed=await commands.stageRelationReconnect(before,reconnectPlan);
    const deletePlan=await commands.previewRelationLayerDeletion(changed.workspace,{...operation,expectedRelationRevision:1});
    assert.equal(deletePlan.canCommit,true,JSON.stringify(deletePlan.blockers));assert.equal(deletePlan.mode,'delete-relation');
    const deleted=await commands.stageRelationLayerDeletion(changed.workspace,deletePlan);
    assert.deepEqual(deleted.workspace.relations,before.relations);assert.deepEqual(deleted.workspace.citations,before.citations);
    assert.deepEqual(deleted.workspace.views[0].authoredDisplay.relationDisplays,[before.views[0].authoredDisplay.relationDisplays[1]]);
    const undoDelete=await commands.undoRelationLayerDeletion(deleted.workspace,deleted.history);
    assert.deepEqual(undoDelete,changed.workspace);assert.deepEqual(await commands.undoRelationReconnect(undoDelete,changed.history),before);
  }
});

test('CLI and store use the same bound preview, atomic commit, undo and idempotent replay',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-relation-delete-'));
  try{
    const before=workspace(),source=join(temp,'source.json'),out=join(temp,'result.json'),ops=join(temp,'ops.json');
    const bytes=Buffer.from(JSON.stringify(before));await writeFile(source,bytes);await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    for(const version of ['2','3']){
      const described=run('operations','describe','relation.layer.delete','--json','--version',version);
      assert.equal(described.status,0,described.stderr);
    }
    const p=run('preview','--workspace',source,'--operations',ops);assert.equal(p.status,0,p.stderr);
    const preview=JSON.parse(p.stdout).relationDeletionPreviews[0];assert.equal(preview.mode,'delete-relation');
    const missing=run('apply','--workspace',source,'--operations',ops,'--output',out);
    assert.notEqual(missing.status,0);assert.match(missing.stderr,/digest/i);await assert.rejects(access(out));
    const altered={...operation,displayId:'other',expectedPreviewSha256:preview.previewSha256};
    await writeFile(ops,JSON.stringify([altered]));const wrong=run('apply','--workspace',source,'--operations',ops,'--output',out);
    assert.notEqual(wrong.status,0);assert.match(wrong.stderr,/stale-preview/);await assert.rejects(access(out));
    const committed={...operation,expectedPreviewSha256:preview.previewSha256};await writeFile(ops,JSON.stringify([committed]));
    const applied=run('apply','--workspace',source,'--operations',ops,'--output',out);assert.equal(applied.status,0,applied.stderr);
    const history=JSON.parse(applied.stdout).history,after=JSON.parse(await readFile(out,'utf8'));
    assert.equal(history.format,'mailuo-relation-layer-deletion-history');assert.deepEqual(await readFile(source),bytes);
    const undo=join(temp,'undo.json'),undone=join(temp,'undone.json');
    await writeFile(undo,JSON.stringify([{type:'relation.layer.restore',direction:'undo',history}]));
    const restored=run('apply','--workspace',out,'--operations',undo,'--output',undone);assert.equal(restored.status,0,restored.stderr);
    assert.deepEqual(JSON.parse(await readFile(undone,'utf8')),before);
    const store=join(temp,'store');await createWorkspaceStore(store,before);
    const storePreview=await previewWorkspaceStore(store,{expectedRevision:0,operations:[operation]});
    assert.equal(storePreview.relationDeletionPreviews[0].previewSha256,preview.previewSha256);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'wrong',operations:[altered]}),/stale-preview/);
    assert.deepEqual((await readWorkspaceStore(store)).workspace,before);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete',operations:[committed]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete',operations:[committed]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);assert.deepEqual(first.history,retry.history);
    assert.deepEqual((await readWorkspaceStore(store)).workspace,after);
    await commitWorkspaceStore(store,{expectedRevision:1,requestId:'undo',operations:[{type:'relation.layer.restore',direction:'undo',history:first.history}]});
    assert.deepEqual((await readWorkspaceStore(store)).workspace,before);
  }finally{await cleanup(temp);}
});

test('the project CLI preserves the original and reopens the layer-scoped result in a new process',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-relation-delete-'));
  try{
    const before=await migrateWorkspaceV2ToV3(workspace({shared:true}));
    const project=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(before)),{name:'关系删除',sourceName:'input.json'});
    const source=join(temp,'source.mlproj'),target=join(temp,'target.mlproj'),ops=join(temp,'ops.json');
    await writeFile(source,project,{flag:'wx'});await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/project-file.mjs',...args],{encoding:'utf8'});
    const p=run('preview','--input',source,'--operations',ops);assert.equal(p.status,0,p.stderr);
    const preview=JSON.parse(p.stdout).relationDeletionPreviews[0];assert.equal(preview.mode,'remove-layer-displays');
    await writeFile(ops,JSON.stringify([{...operation,expectedPreviewSha256:preview.previewSha256}]));
    const applied=run('apply','--input',source,'--operations',ops,'--output',target);assert.equal(applied.status,0,applied.stderr);
    const history=JSON.parse(applied.stdout).history;assert.equal(history.format,'mailuo-relation-layer-deletion-history');
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify(p.workspace));",target],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.deepEqual(reopened.relations,before.relations);assert.deepEqual(reopened.citations,before.citations);
    assert.deepEqual(reopened.views[0].authoredDisplay.relationDisplays,[before.views[0].authoredDisplay.relationDisplays[1]]);
    assert.deepEqual(await readFile(source),Buffer.from(project));
    const undo=join(temp,'undo.json'),restored=join(temp,'restored.mlproj');
    await writeFile(undo,JSON.stringify([{type:'relation.layer.restore',direction:'undo',history}]));
    const undone=run('apply','--input',target,'--operations',undo,'--output',restored);assert.equal(undone.status,0,undone.stderr);
    assert.deepEqual((await decodeProject(await readFile(restored))).workspace,before);
  }finally{await cleanup(temp);}
});

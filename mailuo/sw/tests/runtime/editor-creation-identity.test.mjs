import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareWorkspaceLayerAuthoringV3,previewRelationLayerDeletion,stageRelationLayerDeletion} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function workspace(){
  const value=structuredClone(fixture);value.formatVersion='0.5.2';value.exchange={format:'mailuo-exchange',version:1};
  return migrateWorkspaceV2ToV3(value);
}
const nodeCreation=()=>({graphOperations:[{type:'record.upsert',value:{id:'person:new',typeId:'fixture.person',schemaVersion:1,fields:{name:'New'}}}],
  display:{kind:'node',id:'node:new',recordId:'person:new',layerId:'layer:letters'}});
function relationCreation(base){
  const source=base.views[0].authoredDisplay.relationDisplays[0];
  return {graphOperations:[{type:'relation.upsert',value:{...structuredClone(base.relations[0]),id:'relation:new'}}],
    display:{kind:'relation',id:'display:new',relationId:'relation:new',layerId:source.layerId,branches:structuredClone(source.branches)}};
}
function otherView(node){return {id:'view:other',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
  layers:[{id:'layer:other',name:'Other',visible:true}],nodeDisplays:[node],relationDisplays:[]}};}

test('a new graph identity cannot bind a dangling reference in another view',async()=>{
  const base=await workspace();base.views[1]=otherView({id:'node:orphan',entityId:'person:new',layerId:'layer:other'});
  const saved=structuredClone(base);
  await assert.rejects(prepareWorkspaceLayerAuthoringV3(base,'view:layers',nodeCreation()),/reserv|identity|referenc/i);
  assert.deepEqual(base,saved);
});

test('unknown extensions and orphan instance styles reserve a proposed display identity',async()=>{
  for(const kind of ['extension','style']){
    const base=await workspace();
    if(kind==='extension')base.extension={futureReference:'node:new'};
    else base.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:new',style:{fill:'#123456'}}]}};
    const saved=structuredClone(base);
    await assert.rejects(prepareWorkspaceLayerAuthoringV3(base,'view:layers',nodeCreation()),/reserv|identity|referenc/i);
    assert.deepEqual(base,saved);
  }
});

test('an explicit cross-view extension reserves its target display identity',async()=>{
  const base=await workspace();base.views[1]=otherView({id:'node:other',entityId:'person:a',layerId:'layer:other'});
  base.views[1].externalLink={targetViewId:'view:layers',targetDisplayId:'node:new'};
  const saved=structuredClone(base);
  await assert.rejects(prepareWorkspaceLayerAuthoringV3(base,'view:layers',nodeCreation()),/reserv|identity|referenc/i);
  assert.deepEqual(base,saved);
});

test('relation and branch identities cannot bind pre-existing unrecognized references',async()=>{
  for(const kind of ['relation','branch']){
    const base=await workspace(),input=relationCreation(base);
    if(kind==='relation'){
      const config=structuredClone(base.views[0].authoredDisplay);
      config.relationDisplays=[{...config.relationDisplays[0],relationId:'relation:new'}];
      base.views[1]={id:'view:other',positions:{},authoredDisplay:config};
    }else{
      input.display.branches[0].id='branch:new';base.extension={futureBranch:'branch:new'};
    }
    const saved=structuredClone(base);
    await assert.rejects(prepareWorkspaceLayerAuthoringV3(base,'view:layers',input),/reserv|identity|referenc/i);
    assert.deepEqual(base,saved);
  }
});

test('different typed identities and other-view display IDs do not conflict',async()=>{
  const base=await workspace();base.views[1]=otherView({id:'node:new',entityId:'person:a',layerId:'layer:other'});
  base.sources.push({id:'person:new',title:'Independent source'});base.records[0].fields.name='node:new';
  const result=await prepareWorkspaceLayerAuthoringV3(base,'view:layers',nodeCreation());
  assert.ok(result.workspace.records.some(record=>record.id==='person:new'));
  assert.ok(result.workspace.views[0].authoredDisplay.nodeDisplays.some(node=>node.id==='node:new'));
  assert.deepEqual(result.workspace.views[1],base.views[1]);assert.deepEqual(result.workspace.sources,base.sources);
});

test('node order metadata does not reserve the same spelling in the relation-display scope',async()=>{
  const base=await workspace(),cfg=base.views[0].authoredDisplay;
  cfg.nodeDisplays.push({id:'display:new',entityId:'person:a',layerId:'layer:letters'});
  cfg.mailuoNodeCreationOrder={format:'mailuo-node-display-creation-order',version:1,entries:[{nodeDisplayId:'display:new',order:0}]};
  const result=await prepareWorkspaceLayerAuthoringV3(base,'view:layers',relationCreation(base));
  assert.ok(result.workspace.views[0].authoredDisplay.nodeDisplays.some(node=>node.id==='display:new'));
  assert.ok(result.workspace.views[0].authoredDisplay.relationDisplays.some(display=>display.id==='display:new'));
  assert.deepEqual(result.workspace.views[0].authoredDisplay.mailuoNodeCreationOrder,cfg.mailuoNodeCreationOrder);
});

test('relation deletion retains independent same-name node order metadata',async()=>{
  const base=await workspace(),cfg=base.views[0].authoredDisplay;
  base.views[1]=otherView({id:'node:other',entityId:'person:a',layerId:'layer:other'});
  cfg.nodeDisplays.push({id:'display:letter:letters',entityId:'person:a',layerId:'layer:letters'});
  cfg.mailuoNodeCreationOrder={format:'mailuo-node-display-creation-order',version:1,
    entries:[{nodeDisplayId:'display:letter:letters',order:0}]};
  const plan=await previewRelationLayerDeletion(base,{type:'relation.layer.delete',viewId:'view:layers',
    displayId:'display:letter:letters',expectedRelationRevision:0});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await stageRelationLayerDeletion(base,plan)).workspace;
  assert.ok(after.views[0].authoredDisplay.nodeDisplays.some(node=>node.id==='display:letter:letters'));
  assert.deepEqual(after.views[0].authoredDisplay.mailuoNodeCreationOrder,cfg.mailuoNodeCreationOrder);
  const opaque=structuredClone(base);opaque.views[0].authoredDisplay.mailuoNodeCreationOrder.format='future-order';
  const blocked=await previewRelationLayerDeletion(opaque,{type:'relation.layer.delete',viewId:'view:layers',
    displayId:'display:letter:letters',expectedRelationRevision:0});
  assert.equal(blocked.canCommit,false);assert.ok(blocked.blockers.some(item=>item.kind==='opaque-resource'));
});

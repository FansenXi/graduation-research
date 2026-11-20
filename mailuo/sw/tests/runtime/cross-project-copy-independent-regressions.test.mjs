import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Run from the candidate's mailuo/sw directory, after building its core packages.
const moduleAt=path=>pathToFileURL(join(process.cwd(),path)).href;
const {migrateWorkspaceV2ToV3,decodeWorkspaceV3}=await import(moduleAt('dist/package-io/src/index.js'));
const {convertWorkspaceToProject,decodeProject}=await import(moduleAt('dist/project-files/src/index.js'));
const {planCrossProjectSelectionCopy,commitCrossProjectSelectionCopy,restoreCrossProjectSelectionCopy}=await import(moduleAt('dist/workspace-commands/src/index.js'));
const fixture=JSON.parse(await readFile(join(process.cwd(),'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const originalType={id:'fixture.institution',version:1,label:'Source institution',fields:[{id:'name',dataType:'string',required:true}]};

function legacy(){
  const value=structuredClone(fixture);value.formatVersion='0.5.2';value.id='qa:source';
  value.exchange={format:'mailuo-exchange',version:1};value.views=value.views.slice(0,1);return value;
}
function targetFor(source,recordTypes=[]){
  return {...structuredClone(source),id:'qa:target',schema:{recordTypes:structuredClone(recordTypes),relationTypes:[]},
    records:[],relations:[],sources:[],sourceVersions:[],citations:[],
    views:[{id:'view:target',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:[{id:'target:layer',name:'Target',visible:true}],nodeDisplays:[],relationDisplays:[]}}]};
}
const project=workspace=>convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(workspace)),{name:workspace.id,sourceName:'input.json'});
const request=ids=>({sourceViewId:'view:layers',targetViewId:'view:target',selectedNodeDisplayIds:ids,
  targets:[{sourceLayerId:'layer:letters',existingLayerId:'target:layer'}],otherResources:'exclude'});
async function propose(source,target,ids){
  const sourceBytes=await project(source),targetBytes=await project(target);let next=0;
  const plan=await planCrossProjectSelectionCopy(sourceBytes,targetBytes,request(ids),kind=>`qa:copy:${kind}:${++next}`);
  return {sourceBytes,targetBytes,plan};
}
async function output(proposal){
  return (await decodeProject((await commitCrossProjectSelectionCopy(proposal.sourceBytes,proposal.targetBytes,proposal.plan)).projectBytes)).workspace;
}
async function blocked(proposal,kind){
  const source=proposal.sourceBytes.slice(),target=proposal.targetBytes.slice();
  assert.equal(proposal.plan.canCommit,false,JSON.stringify(proposal.plan));
  assert.ok(proposal.plan.conflicts.some(item=>item.kind===kind),JSON.stringify(proposal.plan.conflicts));
  await assert.rejects(commitCrossProjectSelectionCopy(proposal.sourceBytes,proposal.targetBytes,proposal.plan),/conflict|unresolved/i);
  assert.deepEqual(proposal.sourceBytes,source);assert.deepEqual(proposal.targetBytes,target);
}
async function pending(){
  const raw=legacy();raw.schema.recordTypes.push(structuredClone(originalType));
  const source=await migrateWorkspaceV2ToV3(raw);
  source.schema.relationTypes[0].roles.carrier={min:1,max:1,allowedTypes:[originalType.id]};
  source.relations[0].roles.carrier=[];
  source.relations[0].mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',
    missing:[{role:'carrier',minimum:1,actual:0}]};
  await decodeWorkspaceV3(JSON.stringify(source));return source;
}
const one=['node:a:letters'],both=['node:a:letters','node:b:letters'];

test('ordinary selected records remain copyable when no unknown references exist',async()=>{
  const source=await migrateWorkspaceV2ToV3(legacy()),target=targetFor(source),p=await propose(source,target,one);
  assert.equal(p.plan.canCommit,true,JSON.stringify(p.plan.conflicts));
  const result=await output(p);assert.equal(result.records.length,1);assert.notEqual(result.records[0].id,'person:a');
});

test('unrecognized source_ids members cannot pass as a safely mapped source list',async()=>{
  const raw=legacy();raw.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
  raw.relations[0].fields.source_ids=[{sourceId:'source:letter'}];
  const source=await migrateWorkspaceV2ToV3(raw),p=await propose(source,targetFor(source),both);
  assert.equal(p.plan.canCommit,false,'an opaque source_ids item must be blocked rather than retaining the source-project ID');
});

test('a pending role must retain the definition of its allowed record type',async()=>{
  const source=await pending(),p=await propose(source,targetFor(source),both);
  if(!p.plan.canCommit)return;
  const result=await output(p),role=result.schema.relationTypes.find(item=>item.id==='fixture.correspondence').roles.carrier;
  assert.equal(role.allowedTypes.length,1);
  const definition=result.schema.recordTypes.find(item=>item.id===role.allowedTypes[0]);
  assert.ok(definition,'the missing participant type must be present, or the operation must be blocked');
  assert.deepEqual({...definition,id:originalType.id},originalType);
});

test('a conflicting target definition cannot silently replace the missing role type',async()=>{
  const source=await pending(),wrong={id:originalType.id,version:1,label:'Different target definition',fields:[{id:'name',dataType:'string'}]};
  const p=await propose(source,targetFor(source,[wrong]),both);
  if(!p.plan.canCommit)return;
  const result=await output(p),role=result.schema.relationTypes.find(item=>item.id==='fixture.correspondence').roles.carrier;
  const definition=result.schema.recordTypes.find(item=>item.id===role.allowedTypes[0]);
  assert.ok(definition);assert.deepEqual({...definition,id:originalType.id},originalType);
});

test('unknown identity inside a valid quantity is not left pointing at the source project',async()=>{
  const raw=legacy();raw.schema.recordTypes[0].fields.push({id:'weight',dataType:'quantity'});
  raw.records[0].fields.weight={value:2,unit:'kg',sourceId:'source:letter'};
  const source=await migrateWorkspaceV2ToV3(raw),p=await propose(source,targetFor(source),one);
  if(!p.plan.canCommit)return;
  const result=await output(p),copied=result.records[0].fields.weight.sourceId;
  assert.notEqual(copied,'source:letter');
  assert.ok(result.sources.some(item=>item.id===copied),'a remapped source must exist in the target');
});

test('an unknown schema presentation reference to an unselected record is blocked',async()=>{
  const raw=legacy();raw.schema.recordTypes[0].fields[0].presentation={editorId:'plain',filterRecordId:'person:b'};
  const source=await migrateWorkspaceV2ToV3(raw),p=await propose(source,targetFor(source),one);
  assert.equal(p.plan.canCommit,false,'unknown schema extensions may not keep an unselected source-project identity');
});

test('recognized source_ids strings are remapped, while any non-string or missing source is blocked',async()=>{
  const raw=legacy();raw.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
  raw.relations[0].fields.source_ids=['source:letter'];
  const source=await migrateWorkspaceV2ToV3(raw),valid=await propose(source,targetFor(source),both);
  assert.equal(valid.plan.canCommit,true,JSON.stringify(valid.plan.conflicts));
  const copied=await output(valid),mapped=valid.plan.sources.find(item=>item.sourceSourceId==='source:letter').targetSourceId;
  assert.deepEqual(copied.relations[0].fields.source_ids,[mapped]);assert.ok(copied.sources.some(item=>item.id===mapped));
  for(const value of [[{note:'uninterpreted'}],['source:letter',42],['']]){
    const changed=structuredClone(source);changed.relations[0].fields.source_ids=value;
    await blocked(await propose(changed,targetFor(changed),both),'opaque-reference');
  }
  const missing=structuredClone(source);missing.relations[0].fields.source_ids=['source:absent'];
  await blocked(await propose(missing,targetFor(missing),both),'source-missing');
});

test('allowed role types are copied when absent and conflicting or missing definitions block',async()=>{
  const source=await pending(),p=await propose(source,targetFor(source),both);
  assert.equal(p.plan.canCommit,true,JSON.stringify(p.plan.conflicts));
  const sourceSnapshot=p.sourceBytes.slice(),targetSnapshot=p.targetBytes.slice(),staged=await commitCrossProjectSelectionCopy(p.sourceBytes,p.targetBytes,p.plan);
  const result=(await decodeProject(staged.projectBytes)).workspace;
  assert.deepEqual(result.schema.recordTypes.find(item=>item.id===originalType.id),originalType);
  assert.deepEqual(result.relations[0].mailuoRelationCompletion,source.relations[0].mailuoRelationCompletion);
  assert.deepEqual(await restoreCrossProjectSelectionCopy(staged.projectBytes,staged.history,'undo'),targetSnapshot);
  assert.deepEqual(await restoreCrossProjectSelectionCopy(targetSnapshot,staged.history,'redo'),staged.projectBytes);
  assert.deepEqual(p.sourceBytes,sourceSnapshot);assert.deepEqual(p.targetBytes,targetSnapshot);
  const wrong={...structuredClone(originalType),label:'Different target definition'};
  await blocked(await propose(source,targetFor(source,[wrong]),both),'schema-conflict');
  const absent=structuredClone(source);absent.schema.relationTypes[0].roles.carrier.allowedTypes=['fixture.absent'];
  await blocked(await propose(absent,targetFor(absent),both),'allowed-type-missing');
});

test('quantity and date ranges preserve known values and reject unknown reference-shaped subfields',async()=>{
  const raw=legacy();raw.schema.recordTypes[0].fields.push({id:'weight',dataType:'quantity'},{id:'period',dataType:'date-range'});
  raw.records[0].fields.weight={value:2,unit:'kg',vendor:{note:'保留'}};raw.records[0].fields.period={start:1,end:2};
  let source=await migrateWorkspaceV2ToV3(raw),p=await propose(source,targetFor(source),one);
  assert.equal(p.plan.canCommit,true,JSON.stringify(p.plan.conflicts));
  assert.deepEqual((await output(p)).records[0].fields.weight,raw.records[0].fields.weight);
  for(const [field,extra] of [['weight',{sourceId:'source:letter'}],['period',{vendor:{recordId:'person:b'}}]]){
    const altered=structuredClone(source);Object.assign(altered.records[0].fields[field],extra);
    await blocked(await propose(altered,targetFor(altered),one),'opaque-reference');
  }
});

test('known schema validation/presentation values remain usable while unknown references block',async()=>{
  const raw=legacy(),field=raw.schema.recordTypes[0].fields[0];
  field.validation={minLength:1};field.presentation={editorId:'plain',rendererId:'text',group:'identity',order:1};
  const source=await migrateWorkspaceV2ToV3(raw),p=await propose(source,targetFor(source),one);
  assert.equal(p.plan.canCommit,true,JSON.stringify(p.plan.conflicts));await output(p);
  for(const mutate of [
    f=>{f.validation.vendor={sourceId:'source:letter'};},
    f=>{f.presentation.vendor={recordId:'person:b'};},
    f=>{f.validation.choices=['甲','乙',{sourceId:'source:letter'}];},
  ]){
    const changed=structuredClone(source);mutate(changed.schema.recordTypes[0].fields[0]);
    await blocked(await propose(changed,targetFor(changed),one),'opaque-reference');
    const existing=targetFor(changed,[structuredClone(changed.schema.recordTypes[0])]);
    await blocked(await propose(changed,existing,one),'opaque-reference');
  }
});

test('typed reference choices and defaults require explicit schema mapping',async()=>{
  for(const kind of ['choices','default']){
    const raw=legacy(),field={id:'link',dataType:'record-reference'};
    if(kind==='choices'){field.validation={choices:['person:b']};raw.records[0].fields.link='person:b';}
    else field.defaultValue='foreign:missing';
    raw.schema.recordTypes[0].fields.push(field);
    const source=await migrateWorkspaceV2ToV3(raw);
    await blocked(await propose(source,targetFor(source),both),'opaque-reference');
  }
});

test('relation schema field and role extensions receive the same reference checks',async()=>{
  for(const mutate of [
    w=>{w.schema.relationTypes[0].fields[0].presentation={editorId:'plain',filterRecordId:'person:b'};},
    w=>{w.schema.relationTypes[0].fields[0].validation={vendor:{sourceId:'source:letter'}};},
    w=>{w.schema.relationTypes[0].roles.sender.vendor={recordId:'person:b'};},
  ]){
    const raw=legacy();mutate(raw);const source=await migrateWorkspaceV2ToV3(raw);
    await blocked(await propose(source,targetFor(source),both),'opaque-reference');
  }
});

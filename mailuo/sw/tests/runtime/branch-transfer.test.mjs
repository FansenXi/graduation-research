import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareBranchTransfer,prepareVersionedWorkspaceBatch,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {copiedDisplayId,copyIdentity} from '../../dist/workspace-commands/src/branch-copy.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=x=>structuredClone(x),viewId='view:layers',ids=['node:a:letters','node:b:letters'];
function source(){
  const w=clone(fixture);w.formatVersion='0.5.3';w.exchange={format:'mailuo-exchange',version:1};
  w.records.push({id:'private:third',typeId:'fixture.person',schemaVersion:1,fields:{name:'PRIVATE OTHER CONTENT'}});
  w.views[0].authoredDisplay.nodeDisplays.push({id:'node:private',entityId:'private:third',layerId:'layer:letters'});
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p',text:'甲乙'}]}];
  w.citations=[{id:'cite:one',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p',excerpt:'甲',range:{start:0,end:1}},status:'verified'}];
  w.views[0].authoredDisplay.nodeDisplays[1].mailuoParentDisplayId=ids[0];
  return w;
}
function empty(){return {format:'mailuo-workspace',formatVersion:'0.5.3',id:'target',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[]};}
const command=(data,extra={})=>({type:'branch.transfer',data,seed:'sample',viewId:'default',...extra});
async function act(api,session,requestId,action){
  const request={workspaceId:'target',expectedRevision:session.revision,requestId,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
}

test('detached transfer preserves selected tree, internal relations, source and citation and undo/redo',async()=>{
  const original=source(),before=clone(original),data=prepareBranchTransfer(original,viewId,ids,{});
  assert.deepEqual(original,before);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE OTHER CONTENT|private:third|node:private|view:legacy/);
  const api=createWorkspaceHistoryApi(),target=empty();let session=await api.startWorkspaceSession('target',target);
  session=await act(api,session,'paste',{kind:'edit',operations:[command(data)]});
  const result=clone(session.workspace),config=result.views[0].authoredDisplay;
  assert.equal(result.records.length,2);assert.equal(result.relations.length,1);assert.equal(result.sources.length,1);
  assert.equal(config.layers.length,1);assert.equal(config.nodeDisplays.length,2);assert.equal(config.relationDisplays.length,1);
  const a=config.nodeDisplays.find(n=>n.id===copiedDisplayId('sample',ids[0])),b=config.nodeDisplays.find(n=>n.id===copiedDisplayId('sample',ids[1]));
  assert.equal(b.mailuoParentDisplayId,a.id);assert.equal(config.relationDisplays[0].branches[0].nodeDisplayId,a.id);
  const newSource=copyIdentity('source','sample','source:letter');
  assert.equal(result.relations[0].fields.source_id,newSource);assert.equal(result.citations[0].locator.sourceId,newSource);
  assert.equal(result.citations[0].target.id,result.relations[0].id);assert.equal(result.sourceVersions[0].sourceId,newSource);
  await decodeWorkspaceV3(JSON.stringify(result));
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,target);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,result);
});

test('paste into an existing layer under a parent and reject identity or type conflicts atomically',async()=>{
  const s=source(),data=prepareBranchTransfer(s,viewId,ids,{}),target=clone(s);target.id='target';
  const operation=command(data,{viewId,targetLayerId:'layer:letters',parentId:'node:private'});
  const out=(await prepareVersionedWorkspaceBatch(target,[operation])).workspace;
  const n=out.views[0].authoredDisplay.nodeDisplays.find(v=>v.id===copiedDisplayId('sample',ids[0]));
  assert.equal(n.mailuoParentDisplayId,'node:private');assert.equal(out.records.length,target.records.length+2);
  await assert.rejects(prepareVersionedWorkspaceBatch(out,[operation]),/标识|使用/);
  const incompatible=clone(target);incompatible.schema.recordTypes[0].label='不同';
  const before=clone(incompatible);await assert.rejects(prepareVersionedWorkspaceBatch(incompatible,[operation]),/类型.*不同/);assert.deepEqual(incompatible,before);
  const collision=clone(target);collision.extension={opaque:copiedDisplayId('sample',ids[0])};
  await assert.rejects(prepareVersionedWorkspaceBatch(collision,[operation]),/标识/);
});

test('partial multiparty relations require an explicit choice and keep only selected participants',async()=>{
  const s=source(),config=s.views[0].authoredDisplay;
  s.schema.relationTypes.push({id:'type:mail',version:1,fields:[],roles:{sender:{min:1},recipient:{min:1},carrier:{min:1}}});
  s.relations.push({id:'relation:mail',typeId:'type:mail',schemaVersion:1,fields:{},roles:{sender:['person:a'],recipient:['person:b'],carrier:['private:third']}});
  config.relationDisplays.push({id:'display:mail',relationId:'relation:mail',layerId:'layer:letters',branches:[
    {id:'sender',role:'sender',participantId:'person:a',nodeDisplayId:ids[0]},
    {id:'recipient',role:'recipient',participantId:'person:b',nodeDisplayId:ids[1]},
    {id:'carrier',role:'carrier',participantId:'private:third',nodeDisplayId:'node:private'}]});
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/逐条/);
  const keep=prepareBranchTransfer(s,viewId,ids,{'relation:mail':'keep'});
  assert.doesNotMatch(JSON.stringify(keep),/private:third|PRIVATE OTHER CONTENT/);
  const out=(await prepareVersionedWorkspaceBatch(empty(),[command(keep)])).workspace;
  const mail=out.relations.find(r=>r.typeId==='type:mail');assert.deepEqual(mail.roles.carrier,[]);
  assert.equal(mail.mailuoRelationCompletion.status,'incomplete');
  const skip=prepareBranchTransfer(s,viewId,ids,{'relation:mail':'skip'});
  assert.equal((await prepareVersionedWorkspaceBatch(empty(),[command(skip)])).workspace.relations.length,1);
});

test('external record references, unsupported extensions and forged data are rejected',async()=>{
  const s=source();s.schema.recordTypes[0].fields.push({id:'friend',dataType:'record-reference'});s.records[0].fields.friend='private:third';
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/导入批次|外/);
  delete s.records[0].fields.friend;s.records[0].extension={owner:'private:third'};
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/扩展/);
  delete s.records[0].extension;
  const data=prepareBranchTransfer(s,viewId,ids,{});data.workspace.records.push(clone(s.records[2]));
  await assert.rejects(prepareVersionedWorkspaceBatch(empty(),[command(data)]));
});

test('explicit display and branch styles survive transfer; inherited styles and missing sources are rejected',async()=>{
  const s=source(),line=s.views[0].authoredDisplay.relationDisplays[0];
  s.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:ids[0],style:{fill:'#aabbcc'}}]},
    edge:{displays:[{displayId:line.id,style:{color:'#334455'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
  const data=prepareBranchTransfer(s,viewId,ids,{}),result=(await prepareVersionedWorkspaceBatch(empty(),[command(data)])).workspace;
  const config=result.views[0].authoredDisplay,styles=result.views[0].authoredStyles;
  assert.equal(styles.node.displays[0].nodeDisplayId,copiedDisplayId('sample',ids[0]));
  assert.equal(styles.edge.displays[0].displayId,config.relationDisplays[0].id);
  assert.equal(styles.edge.displays[0].branches[0].branchId,config.relationDisplays[0].branches[0].id);
  const inherited=clone(s);inherited.views[0].authoredStyles.node.defaults={fill:'#123456'};
  assert.throws(()=>prepareBranchTransfer(inherited,viewId,ids,{}),/继承样式/);
  const missing=clone(s);missing.sources=[];
  assert.throws(()=>prepareBranchTransfer(missing,viewId,ids,{}),/找不到来源/);
});

test('schema defaults and opaque selected fields cannot leave source identities in the target',()=>{
  const s=source();s.schema.recordTypes[0].fields.push({id:'mentor',dataType:'record-reference',defaultValue:'private:third'});
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/类型定义.*引用/);
  delete s.schema.recordTypes[0].fields.at(-1).defaultValue;
  s.schema.recordTypes[0].fields.push({id:'notes',dataType:'object'});s.records[0].fields.notes={related:'private:third'};
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/字段.*引用/);
});

test('opaque fields cannot retain a source display identity',()=>{
  const s=source();s.schema.recordTypes[0].fields.push({id:'note',dataType:'object'});
  s.records[0].fields.note={linkedDisplay:'node:private'};
  assert.throws(()=>prepareBranchTransfer(s,viewId,ids,{}),/字段.*引用/);
});

test('copying an interior branch preserves internal parents and drops unselected ancestry',async()=>{
  const s=source(),config=s.views[0].authoredDisplay;
  s.records.push({id:'outside:root',typeId:'fixture.person',schemaVersion:1,fields:{name:'不复制'}});
  config.nodeDisplays.push({id:'node:outside:root',entityId:'outside:root',layerId:'layer:letters'});
  config.nodeDisplays.find(n=>n.id===ids[0]).mailuoParentDisplayId='node:outside:root';
  config.nodeDisplays.find(n=>n.id==='node:private').mailuoParentDisplayId='node:outside:root';
  s.schema.relationTypes.push({id:'mail:type',version:1,fields:[],roles:{sender:{min:1},recipient:{min:1},carrier:{min:1}}});
  s.relations.push({id:'mail:relation',typeId:'mail:type',schemaVersion:1,fields:{},roles:{sender:['person:a'],recipient:['person:b'],carrier:['private:third']}});
  config.relationDisplays.push({id:'mail:display',relationId:'mail:relation',layerId:'layer:letters',branches:[
    {id:'sender',role:'sender',participantId:'person:a',nodeDisplayId:ids[0]},
    {id:'recipient',role:'recipient',participantId:'person:b',nodeDisplayId:ids[1]},
    {id:'carrier',role:'carrier',participantId:'private:third',nodeDisplayId:'node:private'}]});
  const data=prepareBranchTransfer(s,viewId,ids,{'mail:relation':'keep'});
  assert.doesNotMatch(JSON.stringify(data),/outside:root|private:third|不复制/);
  const result=(await prepareVersionedWorkspaceBatch(empty(),[command(data)])).workspace,displays=result.views[0].authoredDisplay.nodeDisplays;
  const a=displays.find(n=>n.id===copiedDisplayId('sample',ids[0])),b=displays.find(n=>n.id===copiedDisplayId('sample',ids[1]));
  assert.equal(a.mailuoParentDisplayId,undefined);assert.equal(b.mailuoParentDisplayId,a.id);
  assert.equal(result.relations.find(r=>r.typeId==='mail:type').mailuoRelationCompletion.status,'incomplete');
});

test('a detached transfer maps the pinned judgment into the receiving project and rejects an unrelated id',async()=>{
  const original=source(),display=original.views[0].authoredDisplay.relationDisplays[0];
  display.mailuoVisibleSemanticIds=['legacy-relation:'+display.relationId];
  const data=prepareBranchTransfer(original,viewId,ids,{});
  const api=createWorkspaceHistoryApi(),target=empty();
  const session=await act(api,await api.startWorkspaceSession('target',target),'paste',{kind:'edit',operations:[command(data)]});
  const result=clone(session.workspace),line=result.views[0].authoredDisplay.relationDisplays[0];
  assert.notEqual(line.relationId,display.relationId);
  assert.deepEqual(line.mailuoVisibleSemanticIds,['legacy-relation:'+line.relationId]);
  await decodeWorkspaceV3(JSON.stringify(result));
  display.mailuoVisibleSemanticIds=['not-owned'];
  assert.throws(()=>prepareBranchTransfer(original,viewId,ids,{}));
});

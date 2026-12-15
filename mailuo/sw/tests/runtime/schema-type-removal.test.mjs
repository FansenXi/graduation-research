import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,defaultNodeOperations,defaultRelationOperations,inspectWorkspaceHistorySession,prepareVersionedWorkspaceBatch,workspaceV3CommandRegistry,workspaceV2CommandRegistry} from '../../dist/workspace-commands/src/index.js';
import {decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

const file=new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
async function input(){
  const {workspace}=await decodeProject(await readFile(file));
  workspace.schema.recordTypes.push({id:'folio',version:2,label:'书页',fields:[{id:'leaf',dataType:'number'},{id:'name',dataType:'string'}],extra:{keptOnUndo:21}});
  workspace.schema.relationTypes.push({id:'folio',version:1,label:'抄写',roles:{writer:{min:1}},fields:[]});
  return workspace;
}
const record={type:'schema.type.remove',target:'record',id:'folio',expectedVersion:2};
const relation={...record,target:'relation',expectedVersion:1};
const apply=(input,op)=>prepareVersionedWorkspaceBatch(input,[op]);
async function blocked(input,op,why){
  const copy=structuredClone(input),preview=await prepareVersionedWorkspaceBatch(input,[op],{preview:true});
  assert.equal(preview.blocked,true);
  assert.equal(preview.typeRemovalPreview.canCommit,false);
  assert.deepEqual(preview.workspace,copy);
  assert.deepEqual(preview.changes,[]);
  assert.match(preview.typeRemovalPreview.blockers.join(' '),why);
  await assert.rejects(()=>apply(input,op),why);
  assert.deepEqual(input,copy);
}

test('type removal is a versioned standalone edit and respects both schema namespaces',async()=>{
  assert.ok(workspaceV3CommandRegistry[record.type]);
  assert.equal(workspaceV2CommandRegistry[record.type],undefined);
  const initial=await input();
  for(const op of [record,relation]){
    const expected=structuredClone(initial);
    expected.schema[op.target==='record'?'recordTypes':'relationTypes'].pop();
    const changed=await apply(initial,op);
    assert.equal(changed.typeRemovalPreview.canCommit,true);
    assert.deepEqual(changed.workspace,expected);
    await assert.rejects(()=>apply(expected,op),/不存在/);
  }
  for(const bad of [{expectedVersion:1},{expectedVersion:0},{expectedVersion:1.5},{expectedVersion:undefined},
    {target:'source'},{id:''},{extra:true},{clearCanvasDefault:true}]){
    await assert.rejects(()=>apply(initial,{...record,...bad}));
  }
  await assert.rejects(()=>prepareVersionedWorkspaceBatch(initial,[record,relation]),/单独/);
  await assert.rejects(()=>apply({...initial,formatVersion:'0.5.2'},record));
});

test('reject record use and every relationship meaning including non-primary assertions',async()=>{
  const initial=await input(),[edge]=initial.relations;
  await blocked(initial,{...record,id:'fixture.person',expectedVersion:1},/2 条记录/);
  const types=new Set(edge.mailuoSemantics.items.map(item=>item.relationTypeId));
  assert.equal(types.size,3);
  for(const id of types)await blocked(initial,{...relation,id},/1 条关系/);
  initial.schema.relationTypes.at(-1).roles.writer={min:1,label:'抄写人',allowedTypes:['folio']};
  await blocked(initial,record,/抄写.*抄写人/);
});

test('inspect typed styles, exclusive label fields, presentation, spatial strata and unknown references',async()=>{
  function style(scope,match){
    return {format:'mailuo-authored-styles',version:1,[scope]:{rules:[{id:'mark',priority:1,match,style:scope==='edge'?{widthPx:3}:{shape:'square'}}]}};
  }
  for(const [styles,op] of [[style('node',{typeId:'folio'}),record],[style('edge',{typeId:'folio'}),relation],
    [style('node',{field:{fieldId:'leaf',equals:2}}),record],
    [{format:'mailuo-authored-styles',version:1,node:{defaults:{labels:{detail:{fields:[{fieldId:'leaf'}]}}}}},record]]){
    const w=await input();
    w.views[0].authoredStyles=styles;
    await blocked(w,op,/样式/);
  }
  const shared=await input();
  shared.views[0].authoredStyles=style('node',{field:{fieldId:'name',equals:'folio'}});
  assert.ok((await apply(shared,record)).typeRemovalPreview.canCommit);
  const presentation=await input();
  presentation.schema.presentation={typeLabels:{folio:'书页'}};
  await blocked(presentation,record,/名称/);
  const spatial=await input();
  spatial.views[0].spatial={layers:[{strata:[{types:['folio']}]}]};
  await blocked(spatial,record,/分层/);
  for(const extension of [{id:'folio'},{folio:1}]){
    const w=await input();
    w.extension=extension;
    await blocked(w,record,/扩展/);
  }
});

test('remove an unused default relation type only with preference consent, undo, redo and replay exactly',async()=>{
  const w=await input(),id='remove-type-test';
  w.mailuoEditorPreferences={format:'mailuo-editor-preferences',version:1,defaultCanvasRelationTypeId:'folio',other:{keep:true},schemaDropReminderDisabled:true};
  await blocked(w,relation,/默认/);
  const api=createWorkspaceHistoryApi();
  let state=await api.startWorkspaceSession(id,w);
  async function applyHistory(action){
    const prepared=await api.prepareHistoryAction(state,{workspaceId:id,requestId:randomUUID(),expectedRevision:state.revision,action});
    state=(await api.commitHistoryAction(state,prepared)).session;
    return state.workspace;
  }
  const expected=structuredClone(w);
  expected.schema.relationTypes.pop();delete expected.mailuoEditorPreferences.defaultCanvasRelationTypeId;
  assert.deepEqual(await applyHistory({kind:'edit',operations:[{...relation,clearCanvasDefault:true}]}),expected);
  assert.deepEqual(await applyHistory({kind:'undo'}),w);
  assert.deepEqual(await applyHistory({kind:'redo'}),expected);
  assert.deepEqual((await inspectWorkspaceHistorySession(api.serializeWorkspaceSession(state))).workspace,expected);
});

test('authority does not issue a committable plan for an in-use type, forged intent or stale preview',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-remove-type-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(root),w=await input();
  const original=await decodeProject(await readFile(file));
  const {sessionId,clientId}=await authority.open(await encodeProject(await replaceProjectWorkspace(original,new TextEncoder().encode(JSON.stringify(w)))));
  async function preview({type,...args}){
    const request={expectedRevision:0,requestId:randomUUID(),intent:{mode:'remove',...args}};
    const result=await authority.previewSchemaMigration(sessionId,clientId,request);
    return {request:{...request,previewId:result.previewId},removal:result.removal};
  }
  const commit=req=>authority.commitSchemaMigration(sessionId,clientId,req);
  const used=await preview({...relation,id:'fixture.teaching'});
  assert.equal(used.removal.canCommit,false);
  await assert.rejects(()=>commit(used.request),/预览/);
  const idle=await preview(record),other=await preview(relation);
  assert.equal(idle.removal.canCommit,true);
  await assert.rejects(()=>commit({...idle.request,intent:other.request.intent}),/预览/);
  const result=await commit(idle.request);
  const expected=structuredClone(w);expected.schema.recordTypes.pop();
  assert.deepEqual(result.workspace,expected);
  assert.equal((await commit(idle.request)).receipt.replayed,true);
  await assert.rejects(()=>commit(other.request),/预览/);
  const saved=await authority.export(sessionId,clientId,1);
  assert.deepEqual((await decodeProject(saved.bytes)).workspace,expected);
});

test('relation evidence roles, direction and numeric width keep their final provider',async()=>{
  for(const presentation of [{fieldRoles:{relationEvidenceStatus:'quality'}},{evidencePolicy:{relationStatusField:'quality'}}]){
    const w=await input();
    w.schema.relationTypes.at(-1).fields.push({id:'quality',dataType:'string'});
    w.views[0].presentation=presentation;
    await blocked(w,relation,/显示设置/);
  }
  for(const defaults of [{direction:{fromRole:'writer',toRole:'editor'}},{widthPx:{fieldId:'quality',domain:[0,1],rangePx:[1,3],fallback:2}}]){
    const w=await input();
    w.schema.relationTypes.at(-1).fields.push({id:'quality',dataType:'number'});
    w.schema.relationTypes.at(-1).roles.editor={min:1};
    w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{defaults}};
    await blocked(w,relation,/样式/);
  }
});

test('removing both last unused types keeps default node and relation creation operational',async()=>{
  const {format,formatVersion,id,schema,exchange}=await input();
  let w={format,formatVersion,id,exchange,views:[{id:'canvas',positions:{}}],records:[],relations:[],sources:[],
    schema:{recordTypes:schema.recordTypes.slice(-1),relationTypes:schema.relationTypes.slice(-1)}};
  w=(await apply(w,record)).workspace;
  w=(await apply(w,relation)).workspace;
  assert.deepEqual(w.schema,{recordTypes:[],relationTypes:[]});
  for(const recordId of ['a','b']){
    const {editor}=await decodeWorkspaceV3(JSON.stringify(w));
    const ops=defaultNodeOperations(editor,{recordId,typeId:'default-'+recordId,name:recordId});
    w=(await prepareVersionedWorkspaceBatch(w,ops)).workspace;
  }
  const {editor}=await decodeWorkspaceV3(JSON.stringify(w));
  const ops=defaultRelationOperations(editor,{relationId:'edge',typeId:'default-link',sourceId:'a',targetId:'b'});
  w=(await prepareVersionedWorkspaceBatch(w,ops)).workspace;
  assert.deepEqual(w.records.map(r=>r.typeId),['default-a','default-b']);
  assert.equal(w.relations[0].typeId,'default-link');
  assert.equal(w.schema.relationTypes[0].label,'待分类关系');
});

test('CLI and store previews disclose conflicts without mutating stored data',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-type-cli-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('../../tools/workspace-edit.mjs',import.meta.url));
  function invoke(...args){
    const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  }
  const w=await input();
  await writeFile(join(root,'base.json'),JSON.stringify(w));
  invoke('store','init','--store','changes','--workspace','base.json');
  for(const op of [{...relation,id:'fixture.teaching'},relation]){
    await writeFile(join(root,'edit.json'),JSON.stringify([op]));
    const standalone=invoke('preview','--workspace','base.json','--operations','edit.json');
    const stored=invoke('store','preview','--store','changes','--expect-revision','0','--operations','edit.json');
    assert.equal(stored.revision,0);
    assert.deepEqual(stored.typeRemovalPreview,standalone.typeRemovalPreview);
    assert.equal(standalone.typeRemovalPreview.canCommit,op.id===relation.id);
    if(op.id!==relation.id)assert.match(standalone.typeRemovalPreview.blockers.join(' '),/1 条关系/);
  }
  assert.deepEqual(JSON.parse(await readFile(join(root,'base.json'),'utf8')),w);
});

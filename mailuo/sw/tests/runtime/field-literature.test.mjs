import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {prepareWorkspaceBatchV3,createWorkspaceHistoryApi,planInstanceImport,previewNodeDeletionV3} from '../../dist/workspace-commands/src/index.js';

const links=(fields)=>({format:'mailuo-field-sources',version:1,fields});
const w={format:'mailuo-workspace',formatVersion:'0.5.3',id:'field-literature',exchange:{format:'mailuo-exchange',version:1},schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string'},{id:'birth',dataType:'number'},{id:'life',dataType:'text'}]}],relationTypes:[]},records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲',birth:1900,life:'经历'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'}}],sources:[{id:'s',title:'同名'},{id:'t',title:'同名'}],relations:[],views:[]};
const clone=structuredClone;
async function edit(workspace,operations){return (await prepareWorkspaceBatchV3(workspace,operations)).workspace;}
async function act(api,session,requestId,action){return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId,action}))).session;}
test('one atomic source creation and field link, ordinary edit, explicit unlink and history',async()=>{
 const api=createWorkspaceHistoryApi();let s=await api.startWorkspaceSession(w.id,clone(w));
 const record={...clone(w.records[0]),mailuoFieldSources:links([{fieldId:'birth',sourceIds:['s','new']}])};
 s=await act(api,s,'create',{kind:'edit',operations:[{type:'source.upsert',value:{id:'new',title:'只有书名'}},{type:'record.upsert',value:record}]});const after=clone(s.workspace);
 assert.equal(after.sources.find(x=>x.id==='new').title,'只有书名');
 s=await act(api,s,'undo',{kind:'undo'});assert.deepEqual(s.workspace,w);
 s=await act(api,s,'redo',{kind:'redo'});assert.deepEqual(s.workspace,after);
 const old=clone(after.records[0]);delete old.mailuoFieldSources;old.fields.name='甲改名';
 const edited=await edit(after,[{type:'record.upsert',value:old}]);assert.deepEqual(edited.records[0].mailuoFieldSources,record.mailuoFieldSources);
 const unlinked=clone(edited.records[0]);unlinked.mailuoFieldSources=links([{fieldId:'birth',sourceIds:['new']}]);
 const result=await edit(edited,[{type:'record.upsert',value:unlinked}]);assert.deepEqual(result.records[0].mailuoFieldSources,unlinked.mailuoFieldSources);assert.equal(result.sources.length,3);
});
test('field IDs migrate explicitly or drop with reversible complete workspace',async()=>{
 const initial=clone(w);initial.records[0].mailuoFieldSources=links([{fieldId:'birth',sourceIds:['s','t']}]);
 const api=createWorkspaceHistoryApi();let s=await api.startWorkspaceSession(w.id,initial);
 const next={...clone(w.schema.recordTypes[0]),version:2,fields:[{id:'name',dataType:'string'},{id:'born',dataType:'number'},{id:'life',dataType:'text'}]};
 s=await act(api,s,'rename',{kind:'edit',operations:[{type:'schema.migrate',value:{next,rename:{birth:'born'}}}]});
 assert.deepEqual(s.workspace.records[0].mailuoFieldSources,links([{fieldId:'born',sourceIds:['s','t']}]));
 const renamed=clone(s.workspace),drop={...clone(next),version:3,fields:next.fields.filter(f=>f.id!=='born')};
 s=await act(api,s,'drop',{kind:'edit',operations:[{type:'schema.migrate',value:{next:drop,drop:['born']}}]});assert.deepEqual(s.workspace.records[0].mailuoFieldSources,links([]));assert.deepEqual(s.workspace.sources,w.sources);
 s=await act(api,s,'undo-drop',{kind:'undo'});assert.deepEqual(s.workspace,renamed);
 s=await act(api,s,'undo-rename',{kind:'undo'});assert.deepEqual(s.workspace,initial);
});
test('changing a field label keeps the same field association',async()=>{
 const initial=clone(w);initial.records[0].mailuoFieldSources=links([{fieldId:'birth',sourceIds:['s']}]);
 const next=clone(w.schema.recordTypes[0]);next.version=2;next.fields.find(field=>field.id==='birth').label='出生年份';
 const result=await edit(initial,[{type:'schema.migrate',value:{next}}]);
 assert.deepEqual(result.records[0].mailuoFieldSources,initial.records[0].mailuoFieldSources);
});
test('unresolved existing source is preserved, new unresolved and malformed links are rejected',async()=>{
 const initial=clone(w);initial.records[0].mailuoFieldSources=links([{fieldId:'birth',sourceIds:['missing']}]);
 await decodeWorkspaceV3(JSON.stringify(initial));const changed=clone(initial.records[0]);changed.fields.name='保留';
 const result=await edit(initial,[{type:'record.upsert',value:changed}]);assert.deepEqual(result.records[0].mailuoFieldSources,initial.records[0].mailuoFieldSources);
 const bad=clone(result.records[0]);bad.mailuoFieldSources.fields[0].sourceIds.push('missing2');await assert.rejects(()=>edit(result,[{type:'record.upsert',value:bad}]),/找不到来源/);
 bad.mailuoFieldSources.fields[0].sourceIds=['s','s'];await assert.rejects(()=>edit(result,[{type:'record.upsert',value:bad}]));
 const opaque=clone(w);opaque.records[0].mailuoFieldSources={format:'foreign',version:2,data:'保留'};const update=clone(opaque.records[0]);update.fields.name='保留扩展';assert.deepEqual((await edit(opaque,[{type:'record.upsert',value:update}])).records[0].mailuoFieldSources,opaque.records[0].mailuoFieldSources);
});
test('a rejected link never publishes its newly created source',async()=>{
 const api=createWorkspaceHistoryApi();const s=await api.startWorkspaceSession(w.id,clone(w));
 const record=clone(w.records[0]);record.mailuoFieldSources=links([{fieldId:'birth',sourceIds:['wrong-id']}]);
 await assert.rejects(()=>act(api,s,'invalid',{kind:'edit',operations:[{type:'source.upsert',value:{id:'new',title:'仅标题'}},{type:'record.upsert',value:record}]}),/找不到来源/);
 assert.deepEqual(s.workspace,w);assert.equal(s.canUndo,false);
});
test('instance import uses batch identities and deletion preview keeps literature',async()=>{
 const input={records:[{...clone(w.records[0]),mailuoFieldSources:links([{fieldId:'birth',sourceIds:['s']}])}],sources:[{id:'s',title:'新文献'}]};
 const editor=(await decodeWorkspaceV3(JSON.stringify(w))).editor,plan=planInstanceImport(editor,input,(kind,id)=>`new:${kind}:${id}`);
 const imported=await edit(w,plan.operations),record=imported.records.find(row=>row.id==='new:record:a');
 assert.deepEqual(record.mailuoFieldSources,links([{fieldId:'birth',sourceIds:['new:source:s']}]));assert.equal(imported.sources.find(row=>row.id==='s').title,'同名');
 const preview=await previewNodeDeletionV3(imported,{type:'record.delete-linked',id:record.id});assert.deepEqual(preview.fieldSources,record.mailuoFieldSources.fields);assert.ok(preview.preservedSources.some(source=>source.id==='new:source:s'));assert.equal(preview.canCommit,true);
});

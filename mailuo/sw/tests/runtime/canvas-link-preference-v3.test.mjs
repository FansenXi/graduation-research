import assert from 'node:assert/strict';
import {createWorkspaceHistoryApi,inspectWorkspaceHistorySession,canCompleteCanvasLink} from '../../dist/workspace-commands/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/versioned-batch.js';
import {classifyWorkspaceOccurrence} from '../../dist/workspace-commands/src/workspace-identity-classification.js';
import {decodeWorkspaceVersioned} from '../../dist/package-io/src/index.js';

const base={format:'mailuo-workspace',formatVersion:'0.5.3',id:'canvas-preference',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[{id:'person',version:1,fields:[]}],relationTypes:[]},records:[{id:'a',typeId:'person',schemaVersion:1,fields:{}},{id:'b',typeId:'person',schemaVersion:1,fields:{}}],relations:[],sources:[],views:[],
  mailuoEditorPreferences:{format:'mailuo-editor-preferences',version:1,schemaDropReminderDisabled:true,other:{keep:'opaque'}}};
const type={id:'user:type',version:1,label:'作者选择',roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[]};
const ops=[{type:'schema.relation.publish',value:type},{type:'relation.upsert',value:{id:'relation:new',typeId:type.id,schemaVersion:1,roles:{source:['a'],target:['b']},fields:{}}},{type:'project.preference.canvas-link-type',typeId:type.id}];
const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(base.id,base),i=0;
async function act(action){const req={workspaceId:base.id,expectedRevision:session.revision,requestId:`request:${++i}`,action};const plan=await api.prepareHistoryAction(session,req);session=(await api.commitHistoryAction(session,plan)).session;return structuredClone(session.workspace)}
const after=await act({kind:'edit',operations:ops});assert.equal(after.mailuoEditorPreferences.defaultCanvasRelationTypeId,type.id);assert.equal(after.mailuoEditorPreferences.schemaDropReminderDisabled,true);assert.deepEqual(after.mailuoEditorPreferences.other,{keep:'opaque'});
assert.deepEqual(classifyWorkspaceOccurrence(after,['mailuoEditorPreferences','defaultCanvasRelationTypeId'],false),{kind:'reference',domain:'relation-type'});
assert.deepEqual(await act({kind:'undo'}),base);assert.deepEqual(await act({kind:'redo'}),after);
const inspected=await inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session));assert.deepEqual(inspected.workspace,after);
const renamed=await prepareVersionedWorkspaceBatch(after,[{type:'schema.relation.publish',value:{...type,version:2,label:'已修改名称'}},
  {type:'relation.upsert',value:{...after.relations[0],schemaVersion:2}}]);
assert.equal(renamed.workspace.mailuoEditorPreferences.defaultCanvasRelationTypeId,type.id);
assert.equal(renamed.workspace.schema.relationTypes.find(item=>item.id===type.id).label,'已修改名称');
const renamedEditor=(await decodeWorkspaceVersioned(JSON.stringify(renamed.workspace))).editor;
assert.equal(canCompleteCanvasLink(renamedEditor,renamed.workspace.schema.relationTypes.find(item=>item.id===type.id),'a','b','relation:probe'),true);
await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,[{type:'project.preference.canvas-link-type',typeId:'missing'}]),/不存在/);
await assert.rejects(()=>prepareVersionedWorkspaceBatch({...base,mailuoEditorPreferences:{format:'other',defaultCanvasRelationTypeId:'keep'}},ops),/不能安全修改/);
await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,[{type:'project.preference.canvas-link-type',typeId:'',other:'x'}]),/invalid canvas link/);
console.log('PASS project-scoped relation type is atomic with creation and history');

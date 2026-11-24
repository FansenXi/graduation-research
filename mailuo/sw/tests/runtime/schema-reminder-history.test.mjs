import assert from 'node:assert/strict';
import {createWorkspaceHistoryApi,inspectWorkspaceHistorySession} from '../../dist/workspace-commands/src/index.js';

const base={format:'mailuo-workspace',formatVersion:'0.5.3',id:'test:reminder-history',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true},{id:'year',dataType:'number'}]}],relationTypes:[]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲',year:1664}}],relations:[],sources:[],views:[],
  mailuoEditorPreferences:{format:'mailuo-editor-preferences',version:1,other:{keep:true}}};
const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(base.id,base),index=0;
async function execute(action){const request={workspaceId:base.id,expectedRevision:session.revision,requestId:`req:${++index}`,action};const plan=await api.prepareHistoryAction(session,request);session=(await api.commitHistoryAction(session,plan)).session;return structuredClone(session.workspace);}
const renamed=await execute({kind:'edit',operations:[{type:'record.upsert',value:{...base.records[0],fields:{name:'甲新',year:1664}}}]});
const deleted=await execute({kind:'edit',operations:[{type:'schema.migrate',value:{next:{id:'person',version:2,fields:[{id:'name',dataType:'string',required:true}]},drop:['year']}},{type:'project.preference.schema-drop-reminder',disabled:true}]});
assert.equal(deleted.mailuoEditorPreferences.schemaDropReminderDisabled,true);
const withPreference=value=>({...structuredClone(value),mailuoEditorPreferences:{...value.mailuoEditorPreferences,schemaDropReminderDisabled:true}});
assert.deepEqual(await execute({kind:'undo'}),withPreference(renamed));
assert.deepEqual(await execute({kind:'undo'}),withPreference(base));
assert.deepEqual(await execute({kind:'redo'}),withPreference(renamed));
assert.deepEqual(await execute({kind:'redo'}),deleted);
const inspected=await inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session));
assert.deepEqual(inspected.workspace,deleted);assert.equal(inspected.canUndo,true);assert.equal(inspected.canRedo,false);
console.log('PASS reminder persists through earlier edits, undo/redo and validated history reload');

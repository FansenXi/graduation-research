import assert from 'node:assert/strict';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/versioned-batch.js';

const base={format:'mailuo-workspace',formatVersion:'0.5.3',id:'test:project-preference',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[]};
const op={type:'project.preference.schema-drop-reminder',disabled:true};
const result=await prepareVersionedWorkspaceBatch(base,[op]);
assert.deepEqual(result.workspace.mailuoEditorPreferences,{format:'mailuo-editor-preferences',version:1,schemaDropReminderDisabled:true});
assert.equal(base.mailuoEditorPreferences,undefined);
const withExtension={...base,mailuoEditorPreferences:{format:'mailuo-editor-preferences',version:1,other:{value:'保留'}}};
const kept=await prepareVersionedWorkspaceBatch(withExtension,[op]);
assert.deepEqual(kept.workspace.mailuoEditorPreferences.other,{value:'保留'});
await assert.rejects(()=>prepareVersionedWorkspaceBatch({...base,mailuoEditorPreferences:{other:'opaque'}},[op]),/不能安全修改/);
await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,[{...op,unknown:true}]),/invalid schema removal reminder preference/);
await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,[op,op]),/invalid schema removal reminder preference/);
console.log('PASS project reminder preference validation and opaque data preservation');

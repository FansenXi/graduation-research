import assert from 'node:assert/strict';
import {importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {executeGraphBatch} from '../../dist/workspace-commands/src/index.js';

const input={
 format:'mailuo-workspace',formatVersion:'0.5.1',id:'semantic-edit',
 schema:{recordTypes:[{id:'person',version:1,fields:[]}],relationTypes:[
  {id:'teacher',version:1,roles:{teacher:{min:1,max:1},student:{min:1,max:1}},fields:[
   {id:'evidence',dataType:'source-reference-list'}]},
  {id:'correspondence',version:1,roles:{sender:{min:1,max:1},recipient:{min:1,max:1}},fields:[]},
 ]},
 records:['A','B'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{}})),
 relations:[{id:'r',typeId:'teacher',schemaVersion:1,roles:{teacher:['A'],student:['B']},fields:{}}],
 sources:[{id:'s1'}],views:[],
};
const {editor}=importWorkspaceJson(JSON.stringify(input),'local');
const current=()=>editor.snapshot.relations.get('r');
let relation=current();
executeGraphBatch(editor,[{type:'relation.semantic.upsert',relationId:'r',expectedRevision:relation.revision??0,value:{
 id:'semantic:correspondence',relationTypeId:'correspondence',schemaVersion:1,
 roles:{sender:['B'],recipient:['A']},fields:{},
}}]);
relation=current();
assert.equal(editor.snapshot.relations.size,1);
assert.equal(relation.mailuoSemantics.items.length,2);
assert.ok(relation.mailuoSemantics.items.some(item=>item.id==='legacy-relation:r'));
assert.ok(relation.mailuoSemantics.items.some(item=>item.id==='semantic:correspondence'));
executeGraphBatch(editor,[{type:'relation.semantic.upsert',relationId:'r',expectedRevision:relation.revision,value:{
 id:'semantic:teacher-evidence',relationTypeId:'teacher',schemaVersion:1,
 roles:{teacher:['A'],student:['B']},fields:{evidence:['s1']},
}}]);
relation=current();
assert.deepEqual(relation.mailuoSemantics.items.find(item=>item.id==='semantic:teacher-evidence').sourceIds,['s1']);
assert.throws(()=>executeGraphBatch(editor,[{type:'relation.semantic.upsert',relationId:'r',expectedRevision:relation.revision,value:{
 id:'semantic:invalid',relationTypeId:'correspondence',schemaVersion:1,
 roles:{sender:['A'],recipient:['C']},fields:{},
}}]),/same direct endpoint pair/);
const before=editor.exportSession();
assert.throws(()=>executeGraphBatch(editor,[{type:'relation.semantic.upsert',relationId:'r',expectedRevision:relation.revision,value:{
 id:'semantic:bad-source',relationTypeId:'teacher',schemaVersion:1,
 roles:{teacher:['A'],student:['B']},fields:{evidence:['missing']},
}}]),/missing source/);
assert.deepEqual(editor.exportSession(),before);
executeGraphBatch(editor,[{type:'relation.semantic.remove',relationId:'r',semanticId:'semantic:correspondence',expectedRevision:relation.revision}]);
assert.equal(current().mailuoSemantics.items.some(item=>item.id==='semantic:correspondence'),false);
assert.equal(editor.snapshot.relations.size,1);
console.log('PASS relation semantic add/update/remove, shared identity, endpoint validation and source preservation');

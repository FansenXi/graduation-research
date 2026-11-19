import assert from 'node:assert/strict';
import {importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {executeGraphBatch,prepareRelationDraft} from '../../dist/workspace-commands/src/index.js';

const relation={
  id:'letter',typeId:'letters',schemaVersion:1,revision:1,
  fields:{description:'初始说明',archive:'collection:copy',optional:null},
  roles:{sender:['a'],recipient:['b']},
};
const input={format:'mailuo-workspace',formatVersion:'0.5.1',id:'draft-sample',
  schema:{
    recordTypes:[{id:'person',version:1,fields:[]}],
    relationTypes:[{id:'letters',version:1,roles:{sender:{min:1,max:1},recipient:{min:1,max:1}},fields:[
      {id:'description',dataType:'text',required:true},
      {id:'archive',dataType:'source-reference',required:true},
      {id:'optional',dataType:'text'},
    ]}],
  },
  records:['a','b','c'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{}})),
  relations:[relation],sources:[{id:'collection:copy'}],views:[],
};
const {editor}=importWorkspaceJson(JSON.stringify(input),'fixture');
const current=()=>editor.snapshot.relations.get('letter');
const changeRelation=(previous,patch)=>executeGraphBatch(editor,[{
  type:'relation.upsert',value:{...previous,...patch},expectedRevision:previous.revision,
}]);
const draft={...relation,fields:{...relation.fields,description:'作者手稿'}};

changeRelation(relation,{roles:{...relation.roles,recipient:['c']}});
const saved=current();
const plan=prepareRelationDraft(relation,saved,draft);
assert.equal(plan.status,'ready');
assert.equal(plan.operation.expectedRevision,2);
assert.deepEqual(plan.differences.map(({group,key,externalChanged,draftChanged})=>[group,key,externalChanged,draftChanged]),[
  ['fields','description',false,true],['roles','recipient',true,false],
]);
assert.deepEqual(plan.differences[1],{
  group:'roles',key:'recipient',baseline:{present:true,value:['b']},latest:{present:true,value:['c']},
  draft:{present:true,value:['b']},externalChanged:true,draftChanged:false,conflict:false,
});
executeGraphBatch(editor,[plan.operation]);
assert.deepEqual(current().roles.recipient,['c']);
assert.equal(current().fields.description,'作者手稿');
assert.equal(current().fields.archive,'collection:copy');
assert.equal(current().fields.optional,null);
assert.equal(current().revision,3);
assert.equal(relation.fields.description,'初始说明');
assert.deepEqual(draft.roles.recipient,['b']);
assert.throws(()=>executeGraphBatch(editor,[plan.operation]),/stale relation revision/);

const external={...current(),fields:{...current().fields,description:'外部新说明'}};
const clash=prepareRelationDraft(relation,external,draft);
assert.equal(clash.status,'conflict');
assert.equal(clash.unresolved.length,1);
const {group,key,latest, draft: shownDraft}=clash.unresolved[0];
const resolution={group,key,seenLatest:latest,seenDraft:shownDraft,use:'latest'};
const keepExternal=prepareRelationDraft(relation,external,draft,[resolution]);
assert.equal(keepExternal.status,'ready');
assert.equal(keepExternal.operation,undefined);
const keepDraft=prepareRelationDraft(relation,external,draft,[{...resolution,use:'draft'}]);
assert.equal(keepDraft.status,'ready');
assert.equal(keepDraft.operation.value.fields.description,draft.fields.description);
assert.equal(prepareRelationDraft(relation,external,{...draft,fields:{...draft.fields,description:'草稿有新修改'}},[resolution]).status,'conflict');
assert.equal(prepareRelationDraft(relation,{...external,fields:{...external.fields,description:'外部再改'}},draft,[resolution]).status,'conflict');
assert.equal(prepareRelationDraft(relation,external,draft,[{...resolution,use:'invalid-choice'}]).status,'conflict');
assert.throws(()=>prepareRelationDraft(relation,external,draft,[resolution,resolution]),/duplicate/);

const omit={...draft,fields:{...draft.fields}};
delete omit.fields.optional;
const blank={...external,fields:{...external.fields,optional:''}};
const missing=prepareRelationDraft(relation,blank,omit).unresolved.find(entry=>entry.key==='optional');
assert.deepEqual(missing.baseline,{present:true,value:null});
assert.deepEqual(missing.latest,{present:true,value:''});
assert.deepEqual(missing.draft,{present:false});
assert.equal(prepareRelationDraft(relation,undefined,draft).reason,'deleted');
assert.equal(prepareRelationDraft(relation,{...external,schemaVersion:2},draft).reason,'type-changed');

const invalid=prepareRelationDraft(current(),current(),{...current(),roles:{sender:['a'],recipient:['missing']}});
const previous=editor.exportSession();
assert.throws(()=>executeGraphBatch(editor,[invalid.operation]),/dangling|missing/i);
assert.deepEqual(editor.exportSession(),previous);
console.log('PASS relation draft reapply, explicit conflicts, schema validation and stale revision protection');

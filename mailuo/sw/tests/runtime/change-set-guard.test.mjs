import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {existingSemantics} from '../../dist/core-model/src/relation-semantics.js';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {relationContext} from '../../tools/project-client/relation-context.mjs';
import {planChangeSet,changeSummary} from '../../tools/project-change-set.mjs';

const input=new URL('../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
async function fixture(){
  const {workspace:w}=await decodeProject(await readFile(input));
  const r=w.relations[0];
  const other=structuredClone(r);
  other.id='other';other.roles.recipient=['person:c'];
  w.relations.push(other);
  const assertion=existingSemantics(r)[0];
  assertion.sourceIds=['source:letter'];
  assertion.extra={preserve:true};
  r.mailuoSemantics={format:'mailuo-relation-semantics',version:1,items:[assertion],sourceRelationIds:[r.id],fusionSeed:0};
  w.citations[0].target.semanticId=assertion.id;
  return w;
}
const changes=[
  {type:'relation-type.derive',fromTypeId:'fixture.correspondence',id:'revised',label:'旧说'},
  {type:'semantic.reclassify',relationId:'relation:letter',semanticId:'legacy-relation:relation:letter',typeId:'revised'},
  {type:'record.note.set',recordId:'person:a',note:'人物笔记的明确修订'},
];

test('reclassifying a cited assertion keeps its evidence, extension and other uses of the shared type',async()=>{
  const base=await fixture(),api=createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('reclassify',base);
  const apply=async action=>{
    const prepared=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:randomUUID(),action});
    session=(await api.commitHistoryAction(session,prepared)).session;
    return changeSummary(prepared.changes);
  };
  const result=await apply(planChangeSet(base,changes));
  const after=session.workspace;
  assert.deepEqual(after.citations,base.citations);
  assert.deepEqual(after.relations[1],base.relations[1]);
  assert.deepEqual(after.schema.relationTypes[0],base.schema.relationTypes[0]);
  assert.deepEqual(after.relations[0].mailuoSemantics.items[0],{...base.relations[0].mailuoSemantics.items[0],relationTypeId:'revised'});
  assert.deepEqual(after.relations[0].fields,base.relations[0].fields);
  assert.equal(after.records.find(r=>r.id==='person:a').mailuoNote,changes[2].note);
  const context=relationContext(after,{relationId:base.relations[0].id});
  assert.deepEqual(context.relations[0].evidence[0].value,base.citations[0]);
  assert.equal(context.sources[0].id,'source:letter');
  assert.deepEqual(result.find(c=>c.kind==='relation').after,after.relations[0]);
  await apply({kind:'undo'});
  assert.deepEqual(session.workspace,base);
});

test('narrow operations reject overwritten identities, altered field types and missing evidence',async()=>{
  const base=await fixture();
  const original=base.schema.relationTypes[0],before=structuredClone(base);
  const incompatible={...original,id:'bad',fields:original.fields.map(f=>f.id==='source_id'?{...f,dataType:'string'}:f)};
  const other={...base,schema:{...base.schema,relationTypes:[original,incompatible]}};
  assert.throws(()=>planChangeSet(other,[{...changes[1],typeId:'bad'}]),/不一致/);
  assert.throws(()=>planChangeSet(base,[{...changes[0],id:original.id}]),/ID/);
  assert.throws(()=>planChangeSet(base,[{...changes[0],label:original.label}]),/同名/);
  assert.throws(()=>planChangeSet(base,[changes[0],{...changes[1],semanticId:'missing'}]),/原语义/);
  assert.throws(()=>planChangeSet(base,[changes[0],{...changes[1],fields:{}}]),/fields/);
  const addition={type:'semantic.add',relationId:'relation:letter',semanticId:'fresh',typeId:original.id,roles:base.relations[0].roles,fields:{}};
  assert.throws(()=>planChangeSet(base,[{...addition,semanticId:changes[1].semanticId}]),/ID/);
  assert.throws(()=>planChangeSet(base,[{...addition,fields:{source_id:'missing'}}]),/找不到来源/);
  assert.throws(()=>planChangeSet(base,[{...addition,fields:{newField:'opaque'}}]),/没有该字段/);
  assert.deepEqual(base,before);
});

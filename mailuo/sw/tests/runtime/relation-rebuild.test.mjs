import assert from 'node:assert/strict';
import {rebuildPortablePackRelations,importPack} from '../../dist/package-io/src/index.js';

const pack={
 format:'mailuo-workspace',formatVersion:'0.5.1',id:'rebuild-relations',
 schema:{recordTypes:[{id:'person',version:1,fields:[]}],relationTypes:[
  {id:'teacher-student',version:1,roles:{teacher:{min:1,max:1},student:{min:1,max:1}},fields:[]},
  {id:'letters',version:1,roles:{sender:{min:1,max:1},recipient:{min:1,max:1}},fields:[]},
 ]},
 records:['A','B'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{}})),
 relations:[
  {id:'r-teacher',typeId:'teacher-student',schemaVersion:1,roles:{teacher:['A'],student:['B']},fields:{}},
  {id:'r-letters',typeId:'letters',schemaVersion:1,roles:{sender:['B'],recipient:['A']},fields:{}},
 ],
 sources:[],views:[{id:'v',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
  layers:[{id:'L',name:'layer',visible:true}],
  nodeDisplays:[{id:'a',entityId:'A',layerId:'L'},{id:'b',entityId:'B',layerId:'L'}],
  relationDisplays:[{id:'d1',relationId:'r-teacher',layerId:'L',branches:[]},{id:'d2',relationId:'r-letters',layerId:'L',branches:[]}]} }],
 citations:[{id:'c1',target:{kind:'relation',id:'r-letters'}},{id:'c2',target:{kind:'record',id:'A'}}],
 contexts:[{context:{id:'ctx'},claims:[{relationId:'r-teacher'}],relationIds:['r-letters','r-teacher']}],
};
const rebuilt=rebuildPortablePackRelations(pack,12345);
assert.equal(rebuilt.relations.length,1);
assert.equal(rebuilt.relations[0].id,'r-letters'.localeCompare('r-teacher')<0?'r-letters':'r-teacher');
const canonical=rebuilt.relations[0].id;
assert.equal(rebuilt.views[0].authoredDisplay.relationDisplays[0].relationId,canonical);
assert.equal(rebuilt.views[0].authoredDisplay.relationDisplays[1].relationId,canonical);
assert.equal(rebuilt.citations[0].target.id,canonical);
assert.deepEqual(rebuilt.contexts[0].relationIds,[canonical]);
assert.equal(rebuilt.contexts[0].claims[0].relationId,canonical);
assert.deepEqual(rebuilt.mailuoRelationFusion.groups[0].sourceIds,['r-letters','r-teacher'].sort());
assert.equal(rebuilt.mailuoRelationFusion.seed,12345);
assert.equal(pack.relations.length,2,'source pack is immutable');
const imported=importPack(rebuilt);
assert.equal(imported.editor.snapshot.relations.size,1);
const again=rebuildPortablePackRelations(rebuilt,12345);
assert.deepEqual(again.relations,rebuilt.relations);
console.log('PASS historical relation rebuild, view/citation/context remapping, seed persistence and idempotency');

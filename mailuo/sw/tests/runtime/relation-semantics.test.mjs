import assert from 'node:assert/strict';
import {importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {executeGraphBatch} from '../../dist/workspace-commands/src/index.js';
import {directPair,directPairKey,relationEndpointUniquenessKey,fuseDuplicateRelations} from '../../dist/core-model/src/index.js';

const pack=(relations)=>({
 format:'mailuo-workspace',formatVersion:'0.5.1',id:'relation-unique',
 schema:{recordTypes:[{id:'person',version:1,fields:[]}],
 relationTypes:[
  {id:'direct-a',version:1,roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[]},
  {id:'direct-b',version:1,roles:{left:{min:1,max:1},right:{min:1,max:1}},fields:[]},
 ]},
 records:['A','B','C'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{}})),
 relations, sources:[],views:[],
});
const first={id:'r1',typeId:'direct-a',schemaVersion:1,roles:{source:['A'],target:['B']},fields:{}};
// A key must not decide the order shown to the editor or reinterpret a group as a pair.
const reversed={...first,roles:{reviewer:['B'],unused:[],author:['A']}};
assert.deepEqual(directPair(reversed),['B','A']);
assert.equal(directPairKey(reversed),relationEndpointUniquenessKey(first));
for(const r of [
  {...first,roles:{members:['A','B']}},
  {...first,roles:{...first.roles,witness:['A']}},
  {...first,roles:{source:['A'],target:['A']}},
  {...first,mailuoRelationCompletion:{status:'incomplete'}}
])assert.equal(directPairKey(r),undefined);
const {editor}=importWorkspaceJson(JSON.stringify(pack([first])),'local');
assert.equal(relationEndpointUniquenessKey(first),relationEndpointUniquenessKey({...first,roles:{source:['B'],target:['A']}}));
const before=editor.exportSession();
assert.throws(()=>executeGraphBatch(editor,[{type:'relation.upsert',value:{
 id:'r2',typeId:'direct-b',schemaVersion:1,roles:{left:['B'],right:['A']},fields:{}
}}]),/duplicate direct relation/);
assert.deepEqual(editor.exportSession(),before);

const legacy={...first,id:'r0',typeId:'direct-b',roles:{left:['B'],right:['A']}};
const imported=importWorkspaceJson(JSON.stringify(pack([first,legacy])),'legacy');
assert.equal(imported.editor.snapshot.relations.size,2,'legacy duplicate data remains loadable for rebuild');
assert.throws(()=>executeGraphBatch(imported.editor,[{type:'relation.upsert',value:{...first,fields:{note:'edited'}}}]),/duplicate direct relation/);

const fused=fuseDuplicateRelations([first,legacy],42);
const rebuilt=importWorkspaceJson(JSON.stringify(pack(fused.relations)),'rebuilt');
assert.equal(rebuilt.editor.snapshot.relations.size,1);
const hyperA={id:'h1',typeId:'direct-a',schemaVersion:1,roles:{author:['A','B'],editor:['C']},fields:{}};
const hyperB={id:'h2',typeId:'direct-b',schemaVersion:1,roles:{author:['B','A'],editor:['C']},fields:{}};
const hyperDifferent={id:'h3',typeId:'direct-b',schemaVersion:1,roles:{author:['A','C'],editor:['B']},fields:{}};
assert.equal(fuseDuplicateRelations([hyperA,hyperB,hyperDifferent],7).relations.length,2,
 'identical role-labelled hyperedges fuse; different role assignments remain distinct');
const single=fuseDuplicateRelations([first],99);
assert.equal(single.relations[0].mailuoSemantics.items.length,1,'rebuild materializes the legacy relation as its first semantic assertion');
assert.equal(single.relations[0].mailuoSemantics.fusionSeed,99);
assert.deepEqual(single.relations[0].mailuoSemantics.sourceRelationIds,['r1']);
console.log('PASS binary endpoint uniqueness on writes; legacy duplicates remain importable until explicit rebuild; fused pack imports cleanly');

// A group with two members and a directed pair involving the same people remain distinct.
const members={...first,id:'members',roles:{member:['A','B']}};
const manyRoles={...first,id:'multi',roles:{teacher:['A'],student:['B'],witness:['A']}};
const draft={...first,id:'draft',mailuoRelationCompletion:{
 format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'witness',minimum:1,actual:0}]}};
const shuffled=[members,legacy,draft,manyRoles,first];
const stable=fuseDuplicateRelations(shuffled,77);
assert.equal(stable.relations.length,4);
assert.deepEqual(stable.relations,fuseDuplicateRelations([...shuffled].reverse(),77).relations);
assert.deepEqual(stable.relations,fuseDuplicateRelations(stable.relations,77).relations);
assert.throws(()=>fuseDuplicateRelations([first,first],42),/duplicate relation ID/);
assert.throws(()=>fuseDuplicateRelations([...fused.relations,first],42),/conflicting relation source/);
assert.throws(()=>fuseDuplicateRelations([first],-1),/seed/);

const extended={...single.relations[0],research:{tags:['original']}};
extended.mailuoSemantics.extra={detail:'source collection'};
const merged=fuseDuplicateRelations([extended,{...legacy,research:{tags:['canonical']}}],42).relations[0];
assert.deepEqual(merged.research,{tags:['canonical']});
assert.deepEqual(merged.mailuoSemantics.sourceExtensions,[
 {sourceRelationId:'r1',properties:{research:{tags:['original']}},collection:{extra:{detail:'source collection'}}},
]);
assert.deepEqual(fuseDuplicateRelations([merged],42).relations,[merged]);

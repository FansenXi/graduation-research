import assert from 'node:assert/strict';
import {fuseDuplicateRelations} from '../../dist/core-model/src/index.js';

const relation=(id,source,target,type,roles={source:[source],target:[target]})=>({
 id,typeId:type,schemaVersion:1,roles,fields:{claim:type},
});

const binary=[
 relation('r-z','A','B','communication'),
 relation('r-a','B','A','teacher-student',{teacher:['B'],student:['A']}),
 relation('r-m','A','B','academic-collaboration'),
];
const merged=fuseDuplicateRelations(binary,17);
assert.equal(merged.relations.length,1);
assert.equal(merged.relations[0].id,'r-a');
assert.equal(merged.relations[0].mailuoSemantics.items.length,3);
assert.equal(merged.relationIdMap.get('r-z'),'r-a');
assert.equal(merged.relationIdMap.get('r-m'),'r-a');

const hyper=[
 relation('h1','A','B','collaboration',{author:['A','B'],editor:['C']}),
 relation('h2','B','A','collaboration',{author:['B','A'],editor:['C']}),
 relation('h3','A','B','causation',{cause:['A'],effect:['B','C']}),
];
assert.equal(fuseDuplicateRelations(hyper,1).relations.length,2);

const seededA=fuseDuplicateRelations(binary,1);
const seededB=fuseDuplicateRelations(binary,2);
assert.equal(seededA.relations[0].id,seededB.relations[0].id);
assert.notDeepEqual(seededA.groups[0].semanticIds,seededB.groups[0].semanticIds);
assert.deepEqual(seededA,fuseDuplicateRelations(binary,1));

const twice=fuseDuplicateRelations(merged.relations,17);
assert.deepEqual(twice.relations,merged.relations);
assert.deepEqual(merged.relations[0].mailuoSemantics.sourceRelationIds,['r-a','r-m','r-z']);
assert.deepEqual(merged.relations[0].mailuoSemantics.items.map(item=>item.fields.claim).sort(),
 ['academic-collaboration','communication','teacher-student']);

const conflicting=relation('r-conflict','A','B','other');
conflicting.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:['r-conflict'],
 items:[{id:'legacy-relation:r-z',relationTypeId:'other',schemaVersion:1,roles:conflicting.roles,fields:conflicting.fields}]};
assert.throws(()=>fuseDuplicateRelations([binary[0],conflicting],3),/conflicting semantic identity/);
assert.throws(()=>fuseDuplicateRelations(binary,-1),/seed/);
console.log('PASS multi-semantic relation fusion, stable canonical IDs, seeded random order, hyperedge role preservation and idempotency');

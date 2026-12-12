import assert from 'node:assert/strict';
import test from 'node:test';
import {directPair,roleAssignments,initialRoleIndex,matchesRoles,samePair,semanticValue} from '../../apps/web-react/src/relation-semantic-form.ts';

const pair={roles:{from:['a'],to:['b']}};
const records=new Map([['a',{typeId:'person'}],['b',{typeId:'letter'}]]);

test('offer additional meanings only for two occupied roles with distinct records',()=>{
  assert.deepEqual(directPair(pair),['a','b']);
  assert.equal(samePair(pair,{roles:{x:['b'],y:['a'],z:[]}}),true);
  for(const roles of [{members:['a','b']},{x:['a'],y:['a']},{x:['a'],y:['b'],z:['a']}]){
    assert.equal(directPair({roles}),undefined);
  }
  assert.equal(directPair({...pair,mailuoRelationCompletion:{status:'incomplete'}}),undefined);
});

test('direction choices honor allowed endpoint types and mandatory roles',()=>{
  const rule={min:1,max:1};
  const roles={writer:rule,letter:rule,optional:{min:0}};
  const choices=roleAssignments({roles},['a','b'],{records});
  assert.equal(choices.length,2);
  assert.ok(matchesRoles(choices[1],{writer:['b'],letter:['a']}));
  const limited={...roles,writer:{...rule,allowedTypes:['person']}};
  assert.deepEqual(roleAssignments({roles:limited},['a','b'],{records}),[{writer:['a'],letter:['b']}]);
  assert.deepEqual(roleAssignments({roles:{...roles,third:rule}},['a','b'],{records}),[]);
});

test('editing a declared source retains unrelated evidence without keeping the obsolete source',()=>{
  const type={id:'letters',version:1,fields:[{id:'refs',dataType:'source-reference-list'}]};
  const original={id:'sem1',fields:{refs:['old']},sourceIds:['old','other']};
  const next=semanticValue(type,pair.roles,{refs:['new']},original);
  assert.equal(next.id,original.id);
  assert.deepEqual(next.sourceIds,['other']);
  assert.deepEqual(next.fields.refs,['new']);
});

test('no default assertion from endpoint order, without losing explicit roles or the only valid assignment',()=>{
  const rule={min:1,max:1};
  const choices=roleAssignments({roles:{teacher:rule,student:rule}},['a','b'],{records});
  assert.equal(initialRoleIndex(choices),-1);
  assert.equal(initialRoleIndex([...choices].reverse()),-1);
  assert.equal(initialRoleIndex([]),-1);
  assert.equal(initialRoleIndex([choices[0]]),0);
  assert.equal(initialRoleIndex(choices,{teacher:['b'],student:['a']}),1);
  assert.equal(initialRoleIndex([choices[0]],choices[1]),-1);
});

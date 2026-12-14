import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sameValue} from '../../dist/workspace-commands/src/value-equality.js';

test('snapshot comparison preserves nested array order, owns keys and tolerates reordered object fields',()=>{
  const nested=JSON.parse('{"fields":{"__proto__":{"a":0},"id":"a","name":null},"nodes":[{"id":0},{"id":1}]}');
  const other=JSON.parse('{"nodes":[{"id":0},{"id":1}],"fields":{"name":null,"id":"a","__proto__":{"a":0}}}');
  assert.ok(sameValue(nested,other));
  other.nodes.reverse();
  assert.ok(!sameValue(nested,other));
  other.nodes.reverse();
  other.fields.__proto__.a=false;
  assert.ok(!sameValue(nested,other));
  assert.ok(!sameValue({id:'x'},Object.assign(Object.create({id:'x'}),{key:'x'})));
  assert.ok(!sameValue(['a'],{0:'a'}));
  assert.ok(!sameValue({list:[null]},{list:[false]}));
  assert.ok(!sameValue({a:1},{a:1,b:null}));
});
test('undefined is omitted only in optional object fields when explicitly requested',()=>{
  const left={a:undefined,list:[{b:1,c:undefined}]},right={list:[{b:1}],different:undefined};
  assert.equal(sameValue(left,right),false);
  assert.equal(sameValue(left,right,true),true);
  assert.equal(sameValue(left,{a:null,list:[{b:1}]},true),false);
  assert.equal(sameValue({a:[undefined]},{a:[]},true),false);
  assert.equal(sameValue({a:undefined},{b:undefined}),false);
});

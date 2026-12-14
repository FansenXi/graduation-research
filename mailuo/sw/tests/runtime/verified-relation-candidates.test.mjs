import assert from 'node:assert/strict';
import test from 'node:test';
import {relationCandidatesFor} from '../../dist/workspace-commands/src/relation-candidates.js';

test('a canvas pair counts distinct participants while forms preserve all role occurrences',()=>{
  const roles={sender:['a'],coauthors:['a','b']};
  const multi={id:'r1',roles,semantics:[{id:'sem',roles,fields:{unknown:[2,3]}}]};
  const pair={id:'r2',roles:{source:['b'],target:['a']}};
  const graph=[multi,{id:'r3',roles:{witness:['c'],...roles}},pair,{id:'r4',roles:{source:['a','a']}}];
  const before=structuredClone(graph);
  assert.deepEqual(relationCandidatesFor(graph,['b','a'],true),[before[0],before[2]]);
  assert.deepEqual(relationCandidatesFor(graph,['a','a'],true),[]);
  assert.deepEqual(relationCandidatesFor(graph,['a','b','c'],true),[]);
  assert.deepEqual(relationCandidatesFor(graph,['a','b'],false),[before[2]]);
  assert.deepEqual(relationCandidatesFor(graph,['a','b','a'],false),[before[0]]);
  assert.deepEqual(relationCandidatesFor(graph,['a','a'],false),[before[3]]);
  assert.deepEqual(graph,before);
});

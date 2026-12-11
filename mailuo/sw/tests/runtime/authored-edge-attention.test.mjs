import test from 'node:test';
import assert from 'node:assert/strict';
import {authoredEdgeAttentionWeight,AUTHORED_CONTEXT_EDGE_WEIGHT} from '../../apps/web-react/src/authored-edge-attention.ts';

test('neutral canvas preserves every authored relation at full visual weight',()=>{
  const focus=new Set<string>();
  assert.equal(authoredEdgeAttentionWeight('branch:a',focus),1);
  assert.equal(authoredEdgeAttentionWeight('branch:b',focus),1);
});

test('relation tracing emphasizes focused branches without removing context branches',()=>{
  const focus=new Set(['branch:a','branch:c']);
  assert.equal(authoredEdgeAttentionWeight('branch:a',focus),1);
  assert.equal(authoredEdgeAttentionWeight('branch:c',focus),1);
  assert.equal(authoredEdgeAttentionWeight('branch:b',focus),AUTHORED_CONTEXT_EDGE_WEIGHT);
  assert.ok(AUTHORED_CONTEXT_EDGE_WEIGHT>0);
});

test('attention state does not change branch identity or geometry inputs',()=>{
  const focus=new Set(['branch:a']);
  const branches=[{renderId:'branch:a',from:{x:0,y:0},to:{x:100,y:0}},
    {renderId:'branch:b',from:{x:0,y:20},to:{x:100,y:20}}];
  const before=structuredClone(branches);
  const weights=branches.map(branch=>authoredEdgeAttentionWeight(branch.renderId,focus));
  assert.deepEqual(branches,before);
  assert.deepEqual(weights,[1,AUTHORED_CONTEXT_EDGE_WEIGHT]);
});

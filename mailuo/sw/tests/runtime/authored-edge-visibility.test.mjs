import test from 'node:test';
import assert from 'node:assert/strict';
import {visibleAuthoredBranches} from '../../apps/web-react/src/spatial/authored-edge-visibility.ts';

const branch=(id,display,target,partial=true)=>({renderId:id,relationId:'relation',endpointRenderIds:[display,target],...(partial?{partial:{missing:[{role:'recipient',participantId:'missing'}]}}:{})});

test('partial relation keeps one surviving valid branch and does not fabricate missing branches',()=>{
  const one=[branch('one','display:A','node:A')];
  assert.deepEqual(visibleAuthoredBranches(one),one);
  assert.equal(visibleAuthoredBranches(one).length,1);
  assert.deepEqual(visibleAuthoredBranches(one)[0].partial.missing,[{role:'recipient',participantId:'missing'}]);
});

test('partial relation keeps all valid role branches even when they share one participant display',()=>{
  const twoRolesOneDisplay=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A')];
  assert.deepEqual(visibleAuthoredBranches(twoRolesOneDisplay),twoRolesOneDisplay);
});

test('partial relation keeps branches across distinct displays and relation displays',()=>{
  const branches=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A-copy'),branch('other','display:B','node:B')];
  assert.deepEqual(visibleAuthoredBranches(branches),branches);
});

test('malformed render geometry is rejected without applying participant-count heuristics',()=>{
  const valid=branch('valid','display:A','node:A');
  const empty={...valid,renderId:'empty',endpointRenderIds:[]};
  const duplicate={...valid,renderId:'duplicate',endpointRenderIds:['same','same']};
  assert.deepEqual(visibleAuthoredBranches([valid,empty,duplicate]),[valid]);
});

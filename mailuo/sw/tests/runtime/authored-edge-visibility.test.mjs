import test from 'node:test';
import assert from 'node:assert/strict';
import {visibleAuthoredBranches} from '../../apps/web-react/src/spatial/authored-edge-visibility.ts';

const branch=(id,display,target,partial=true)=>({renderId:id,relationId:'relation',endpointRenderIds:[display,target],...(partial?{partial:{missing:[]}}:{})});
test('partial relation visibility uses concrete endpoints scoped to each relation display',()=>{
  const zero=[];
  const one=[branch('one','display:A','node:A')];
  const twoRolesOneDisplay=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A')];
  const sameRecordDifferentDisplays=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A-copy')];
  const otherRelationDisplay=[branch('other','display:B','node:B')];
  assert.deepEqual(visibleAuthoredBranches(zero),[]);
  assert.deepEqual(visibleAuthoredBranches(one),[]);
  assert.deepEqual(visibleAuthoredBranches(twoRolesOneDisplay),[]);
  assert.deepEqual(visibleAuthoredBranches([...one,...otherRelationDisplay]),[]);
  assert.deepEqual(visibleAuthoredBranches(sameRecordDifferentDisplays),sameRecordDifferentDisplays);
  const complete=branch('complete','display:C','node:C',false);
  assert.deepEqual(visibleAuthoredBranches([complete]),[complete]);
});

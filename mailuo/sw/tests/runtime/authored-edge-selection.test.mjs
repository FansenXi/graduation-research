import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTHORED_COINCIDENT_OFFSET_PX,
  authoredCoincidentBranchGroups,
  authoredCurveControl,
  authoredCurvePoint,
  authoredEdgeLabelT,
  authoredEndpointPairKey,
  AUTHORED_EDGE_LABEL_T_DEFAULT,
} from '../../apps/web-react/src/authored-edge-selection.ts';

const branch=(renderId,a,b)=>({renderId,endpointRenderIds:[a,b]});

test('endpoint pairs ignore branch direction',()=>{
  assert.equal(authoredEndpointPairKey(['hub','a']),authoredEndpointPairKey(['a','hub']));
  assert.notEqual(authoredEndpointPairKey(['hub','a']),authoredEndpointPairKey(['hub','b']));
});

test('only branches sharing the exact display pair are separated',()=>{
  const edges=[branch('writer','hub','a'),branch('subject','hub','a'),branch('object','hub','b')];
  const groups=authoredCoincidentBranchGroups(['writer','subject','object'],edges);
  assert.deepEqual([...groups.values()].map(ids=>ids.length).sort(),[1,2]);
  const pair=authoredEndpointPairKey(['hub','a']);
  assert.deepEqual(groups.get(pair),['subject','writer']);
  // Every member of a multi-role hub still gets its own straight line when the targets differ.
  const distinct=authoredCoincidentBranchGroups(['writer','object'],edges);
  assert.equal([...distinct.values()].every(ids=>ids.length===1),true);
});

test('branches with coincident endpoints but opposite direction still group together',()=>{
  const edges=[branch('forward','hub','a'),branch('reverse','a','hub')];
  const groups=authoredCoincidentBranchGroups(['forward','reverse'],edges);
  assert.deepEqual([...groups.values()],[['forward','reverse']]);
});

test('one caption parameter is clamped and falls back only when layout placement is absent',()=>{
  assert.equal(AUTHORED_EDGE_LABEL_T_DEFAULT,.7);
  assert.equal(authoredEdgeLabelT({}),.7);
  assert.equal(authoredEdgeLabelT({edgeLabelPlacement:{t:.42}}),.42);
  assert.equal(authoredEdgeLabelT({edgeLabelPlacement:{t:-.2}}),0);
  assert.equal(authoredEdgeLabelT({edgeLabelPlacement:{t:1.8}}),1);
  assert.equal(authoredEdgeLabelT({edgeLabelPlacement:{t:Number.NaN}}),.7);
});

test('symmetric quadratic keeps endpoints and bulges by the requested offset',()=>{
  const from={x:0,y:0},to={x:100,y:0},normal={x:0,y:1},control=authoredCurveControl(from,to,normal,7);
  assert.deepEqual(authoredCurvePoint(from,control,to,0),from);
  assert.deepEqual(authoredCurvePoint(from,control,to,1),to);
  const middle=authoredCurvePoint(from,control,to,.5);
  assert.equal(middle.x,50);
  assert.equal(middle.y,7);
  // Negative offsets mirror the curve without changing the tangent at either endpoint.
  const mirrored=authoredCurvePoint(from,authoredCurveControl(from,to,normal,-7),to,.5);
  assert.equal(mirrored.y,-7);
  assert.equal(AUTHORED_COINCIDENT_OFFSET_PX,7);
});

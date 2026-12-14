import test from 'node:test';
import {lineIntersectsRect} from '../../dist/layout-engine/src/edge-label-placement.js';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundled=await build({entryPoints:['apps/web-react/src/spatial/interaction/edge-label-placement.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {placeEdgeLabels}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const overlap=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;

test('relation captions avoid actual node and title boxes and keep their own branch anchor',()=>{
  const lines=[{renderId:'branch:a',relationId:'relation:a',from:{x:150,y:40},to:{x:150,y:260}},
    {renderId:'branch:b',relationId:'relation:b',from:{x:250,y:40},to:{x:250,y:260}}];
  const requests=lines.map(line=>({renderId:line.renderId,relationId:line.relationId,width:70,height:16}));
  const obstacles=[{x:110,y:120,width:80,height:35},{x:225,y:60,width:50,height:24}];
  const before=structuredClone({lines,requests,obstacles}),placed=placeEdgeLabels(requests,lines,obstacles,400,300);
  assert.equal(placed.size,2);assert.deepEqual({lines,requests,obstacles},before);
  for(const request of requests){const value=placed.get(request.renderId);assert(value.resolved);assert(obstacles.every(box=>!overlap(value.rect,box)));
    const line=lines.find(item=>item.renderId===request.renderId);assert.equal(value.anchor.x,line.from.x);assert(value.anchor.y>=line.from.y&&value.anchor.y<=line.to.y);}
  assert(!overlap(placed.get('branch:a').rect,placed.get('branch:b').rect));
  assert.deepEqual([...placeEdgeLabels([...requests].reverse(),lines,obstacles,400,300)],[...placed],'stable IDs break equal-priority ties');
});

test('unplaceable labels are reported to the caller rather than silently hidden',()=>{
  const lines=[{renderId:'a',relationId:'r',from:{x:20,y:50},to:{x:180,y:50}}];
  const placed=placeEdgeLabels([{renderId:'a',relationId:'r',width:150,height:30}],lines,[{x:0,y:0,width:200,height:100}],200,100);
  assert.equal(placed.size,0);
});

test('a layout-preferred anchor wins when it is free and is marked as layout-sourced',()=>{
  const lines=[{renderId:'a',relationId:'r',from:{x:30,y:100},to:{x:270,y:100}}];
  const request={renderId:'a',relationId:'r',width:60,height:16,preferred:{t:.3,side:'above'}};
  const placed=placeEdgeLabels([request],lines,[],300,200);
  assert.equal(placed.get('a').source,'layout');
  assert.equal(placed.get('a').anchor.x,102);
});

test('an occupied preferred anchor falls back in fixed order and reports runtime fallback',()=>{
  const lines=[{renderId:'a',relationId:'r',from:{x:30,y:100},to:{x:270,y:100}}];
  const request={renderId:'a',relationId:'r',width:60,height:16,preferred:{t:.5,side:'above'}};
  const placed=placeEdgeLabels([request],lines,[{x:115,y:70,width:80,height:30}],300,200);
  assert.equal(placed.get('a').source,'fallback');
  assert.ok(placed.get('a').rect.y>100);
});

test('a missing preferred anchor preserves the legacy fallback and duplicate preferred is harmless',()=>{
  const lines=[{renderId:'a',relationId:'r',from:{x:30,y:100},to:{x:270,y:100}}];
  const legacy=placeEdgeLabels([{renderId:'a',relationId:'r',width:60,height:16}],lines,[],300,200);
  assert.equal(legacy.get('a').source,'fallback');
  const duplicate=placeEdgeLabels([{renderId:'a',relationId:'r',width:60,height:16,preferred:{t:.5,side:'above'}}],lines,[],300,200);
  assert.equal(duplicate.get('a').source,'layout');
});

test('a binary relation name may follow its other branch, while a role stays on its own branch',()=>{
  const lines=[{renderId:'left',relationId:'r',displayId:'d',from:{x:50,y:100},to:{x:150,y:100}},
    {renderId:'right',relationId:'r',displayId:'d',from:{x:150,y:100},to:{x:250,y:100}}];
  const obstacles=[{x:0,y:0,width:151,height:200}];
  const base={renderId:'left',relationId:'r',displayId:'d',width:35,height:12};
  const name=placeEdgeLabels([{...base,scope:'relation'}],lines,obstacles,300,200).get('left');
  assert.equal(name?.anchorLineId,'right');
  assert.equal(placeEdgeLabels([{...base,scope:'branch'}],lines,obstacles,300,200).size,0);
});

test('label clipping includes the boundary in both directions and treats a point as a zero-length line',()=>{
  const box={x:2,y:3,width:4,height:5};
  for(const [start,end,hit] of [
    [[0,0],[1,1],false],[[0,3],[7,3],true],[[0,2],[7,2],false],
    [[6,0],[6,10],true],[[7,0],[7,10],false],[[2,8],[2,8],true],
    [[2,9],[2,9],false],[[3,5],[3,5],true],[[2,7],[1,9],true],
    [[0,5],[5,0],true],[[0,4.99],[4.99,0],false],[[0,0],[10,10],true],
  ]){
    const from={x:start[0],y:start[1]},to={x:end[0],y:end[1]};
    assert.equal(lineIntersectsRect({from,to},box),hit);
    assert.equal(lineIntersectsRect({from:to,to:from},box),hit);
  }
});

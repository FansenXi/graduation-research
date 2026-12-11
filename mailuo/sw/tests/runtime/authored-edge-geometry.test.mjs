import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundled=await build({
  stdin:{
    contents:`export {pickAuthoredEdgeGeometry} from './apps/web-react/src/authored-edge-geometry.ts';`,
    resolveDir:process.cwd(),
    loader:'ts',
  },
  bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',
});
const mod=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

const line={
  renderId:'branch-1',relationId:'relation-1',
  from:{x:0,y:0},to:{x:100,y:0},widthPx:2,pattern:'solid',
  patternOffsetPx:0,opacity:1,arrows:[],
  pickSegments:[
    {from:{x:0,y:0},to:{x:0,y:30}},
    {from:{x:0,y:30},to:{x:100,y:30}},
    {from:{x:100,y:30},to:{x:100,y:0}},
  ],
};

test('picking follows the rendered polyline rather than the invisible endpoint chord',()=>{
  const visible=new Set(['branch-1']);
  const onRoute=mod.pickAuthoredEdgeGeometry({x:50,y:30},[line],visible,()=>true);
  assert.equal(onRoute.some(hit=>hit.renderId==='branch-1'),true);
  const onChord=mod.pickAuthoredEdgeGeometry({x:50,y:0},[line],visible,()=>true);
  assert.equal(onChord.some(hit=>hit.renderId==='branch-1'),false);
});

test('rendered route remains non-pickable when hidden or rejected by relation policy',()=>{
  assert.deepEqual(mod.pickAuthoredEdgeGeometry({x:50,y:30},[line],new Set(),()=>true),[]);
  assert.deepEqual(mod.pickAuthoredEdgeGeometry({x:50,y:30},[line],new Set(['branch-1']),()=>false),[]);
});

test('curve route picking retains branch identity',()=>{
  const hits=mod.pickAuthoredEdgeGeometry({x:0,y:15},[line],new Set(['branch-1']),()=>true);
  assert.equal(hits.length,1);
  assert.equal(hits[0].renderId,'branch-1');
  assert.equal(hits[0].relationId,'relation-1');
});

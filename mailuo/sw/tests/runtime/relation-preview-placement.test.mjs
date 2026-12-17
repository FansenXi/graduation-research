import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['apps/web-react/src/spatial/interaction/relation-preview-placement.ts'],
  bundle:true,write:false,platform:'node',format:'esm',logLevel:'silent'});
const {placeRelationPreview}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const box=(x,y,width,height)=>({x,y,width,height});
const size={width:160,height:50},viewport={width:400,height:300},anchor=box(160,137,80,26);
test('a participant preview uses a narrow free strip instead of covering the two endpoints',()=>{
  const obstacles=[box(0,0,400,45),box(0,105,400,195)];
  const rect=placeRelationPreview(anchor,size,viewport,obstacles,[]);
  assert.deepEqual(rect,box(120,50,160,50));
  assert.deepEqual(placeRelationPreview(anchor,size,viewport,obstacles.reverse(),[]),rect);
});
test('a crossing branch steers the preview towards the opposite side of the name',()=>{
  const line={from:{x:110,y:90},to:{x:290,y:110}};
  const rect=placeRelationPreview(anchor,size,viewport,[],[line]);
  assert.equal(rect.x,120);
  assert.equal(rect.y,168);
});
test('a preview fits near a screen edge or yields when every gap is too small',()=>{
  const a=box(6,8,60,20);
  assert.deepEqual(placeRelationPreview(a,size,viewport,[],[]),box(5,33,160,50));
  assert.equal(placeRelationPreview(a,size,viewport,[box(0,0,400,300)],[]),undefined);
  assert.equal(placeRelationPreview(a,size,{width:132,height:70},[],[]),undefined);
});

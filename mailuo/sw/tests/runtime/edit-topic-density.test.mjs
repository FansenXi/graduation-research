import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundle=await build({stdin:{contents:`
  export {controlRects,editingTopicTitleWidth,topicSideWidth,placeEditingTopicTitle,placeNodeTitle,LabelLineIndex} from './apps/web-react/src/spatial/interaction/label-placement.ts';
  export {LabelCollisionIndex} from './apps/web-react/src/spatial/interaction/label-collision.ts';`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false});
const {controlRects,editingTopicTitleWidth,topicSideWidth,placeEditingTopicTitle,placeNodeTitle,LabelLineIndex,LabelCollisionIndex}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const room=()=>({width:500,height:300,occupied:new LabelCollisionIndex(3),
  bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(300)});

test('long editing topics fit into a bounded three-line box',()=>{
  const options={authored:true,reading:false,topic:true,active:false,layerId:'home',currentLayerId:'home',
    fullWidth:650,singleWidth:190,maxWidth:300,fontSize:14};
  const width=editingTopicTitleWidth(options,3);
  assert.ok(width<=300&&3*(width-10-2*14)>=650);
  assert.equal(editingTopicTitleWidth({...options,reading:true},3),undefined);
  assert.equal(editingTopicTitleWidth({...options,fullWidth:1000},3),undefined);
});

test('a topic can use a nearby free channel while avoiding bodies and titles',()=>{
  const space=room();
  space.bodies.add({x:220,y:120,width:60,height:60});
  // Block all four immediate positions, but leave a nearby row open.
  for(const box of [{x:150,y:85,width:200,height:20},{x:150,y:195,width:200,height:20},
    {x:40,y:120,width:170,height:60},{x:290,y:120,width:170,height:60}])space.occupied.add(box);
  const rect=placeNodeTitle({anchorX:250,anchorY:150,width:120,height:20,gap:20,
    important:false,active:false,searchRows:true},space);
  assert.ok(rect);
  assert.ok(!space.bodies.collides(rect)&&!space.occupied.collides(rect));
  assert.ok(Math.abs(rect.y-150)<100);
});

test('hover keeps the compact title hit box when a full box becomes available',()=>{
  const space=room(),pinned={x:145,y:110,width:190,height:22};
  const result=placeEditingTopicTitle({anchorX:240,anchorY:150,width:260,height:40,gap:15,
    important:true,active:true,pinned},space,{width:190,height:22});
  assert.deepEqual(result,{rect:pinned,wrapped:false,rows:1,truncated:true});
});

test('the two sides use the actual editing area and retain a minimum readable fragment',()=>{
  assert.equal(topicSideWidth(140,220,600,12,12,300),120);
  assert.equal(topicSideWidth(460,380,600,12,12,300),120);
  assert.equal(topicSideWidth(20,220,600,12,12,300),300);
  assert.equal(topicSideWidth(360,500,920,12,12,300),300);
});

test('a nearby compact name wins over moving a full label past its neighbour',()=>{
  const space=room();
  space.occupied.add({x:0,y:0,width:500,height:138});
  space.occupied.add({x:0,y:164,width:500,height:34});
  const request={anchorX:250,anchorY:151,width:190,height:51,preferred:'left',gap:16,
    important:false,active:false,searchRows:true};
  const placed=placeEditingTopicTitle(request,space,{width:138,height:20});
  assert.equal(placed.wrapped,false);
  assert.equal(placed.rect.y,141);
  assert.equal(placed.rect.x+placed.rect.width,234);
});

test('the previous note badge cannot block its own title during the next layout',()=>{
  const button=(name,left,edge=false)=>({classList:{contains:value=>value===name},
    closest:selector=>edge&&selector==='[data-authored-edge-labels]'?{}:null,
    getBoundingClientRect:()=>({left,top:60,width:20,height:24})});
  const host={querySelectorAll:()=>[button('spatial-content-badge',100),button('canvas-toolbar',130),
    button('link-mark',160,true),button('relation-caption',190,true)]};
  const root={closest:()=>host,getBoundingClientRect:()=>({left:40,top:30})};
  assert.deepEqual(controlRects(root,false).map(r=>r.x),[90]);
  assert.deepEqual(controlRects(root,true).map(r=>r.x),[60,90]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({stdin:{contents:`
  export {editingTopicTitleWidth,placeEditingTopicTitle,reserveEditingTopicTitle,LabelLineIndex} from './apps/web-react/src/spatial/interaction/label-placement.ts';
  export {LabelCollisionIndex} from './apps/web-react/src/spatial/interaction/label-collision.ts';`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false});
const {editingTopicTitleWidth,placeEditingTopicTitle,reserveEditingTopicTitle,LabelLineIndex,LabelCollisionIndex}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

const options={authored:true,reading:false,topic:true,active:false,layerId:'home',currentLayerId:'home',
  fullWidth:450,singleWidth:190,maxWidth:300,fontSize:14};
const room=()=>({width:530,height:370,occupied:new LabelCollisionIndex(3),
  bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(370)});
const label={anchorX:240,anchorY:150,width:editingTopicTitleWidth(options),height:41,
  preferred:'above',gap:14,active:true,important:true};
const compact={width:190,height:23};

test('an unselected topic uses two lines where its full title fits',()=>{
  assert.ok(label.width<=300);
  assert.ok(options.fullWidth<=2*(label.width-10-2*options.fontSize));
  const space=room(),result=placeEditingTopicTitle(label,space,compact);
  assert.ok(result?.wrapped);
  assert.equal(result.rect.width,label.width);
  assert.equal(result.rect.height,label.height);
  assert.ok(!space.occupied.collides(result.rect)&&!space.bodies.collides(result.rect));
});

test('crowding falls back to the compact title and never overlaps another title',()=>{
  const space=room();
  space.occupied.add({x:0,y:0,width:530,height:108});
  space.occupied.add({x:0,y:140,width:530,height:230});
  const result=placeEditingTopicTitle(label,space,compact);
  assert.equal(result?.wrapped,false);
  assert.equal(result.rect.width,compact.width);
  assert.equal(result.rect.height,compact.height);
  assert.ok(!space.occupied.collides(result.rect));
  space.occupied.add({x:0,y:108,width:530,height:32});
  assert.equal(placeEditingTopicTitle(label,space,compact),undefined);
});

test('reading, other layers, non-topics and active titles retain their existing behavior',()=>{
  for(const change of [{reading:true},{authored:false},{topic:false},{active:true},
    {layerId:'far'},{currentLayerId:undefined},{fullWidth:120},{fullWidth:900}])
    assert.equal(editingTopicTitleWidth({...options,...change}),undefined);
});

test('a reserved row can clear a branch with a short slide while preserving the next title',()=>{
  const space=room(),tile={width:100,height:20,rows:1,truncated:false};
  space.occupied.add({x:0,y:0,width:530,height:135});
  space.occupied.add({x:0,y:165,width:530,height:205});
  space.occupied.add({x:0,y:135,width:225,height:30});
  space.occupied.add({x:375,y:135,width:155,height:30});
  space.lines.add({x:266,y:0},{x:266,y:370});
  const request={...label,...tile,preferred:'right',active:false,boundedSearch:true};
  const placed=placeEditingTopicTitle(request,space,tile,[tile]);
  assert.ok(placed&&!placed.truncated);
  assert.ok(!space.lines.crosses(placed.rect)&&!space.occupied.collides(placed.rect));
  assert.equal(placed.rect.y,140);
  assert.ok(placed.rect.x>266&&placed.rect.x<=272);
  const pinned={x:254,y:140,width:100,height:20};
  assert.deepEqual(placeEditingTopicTitle({...request,pinned},space,tile,[tile]).rect,pinned);
});

test('an old caption cannot point through a different marker when reserving or retaining a row',()=>{
  const s=room(),tile={width:104,height:20,rows:1,truncated:false};
  const pinned={x:188,y:216,width:104,height:20};
  const request={...label,...tile,gap:19,preferred:'below',pinned,searchRows:true};
  // The same pinned box is reachable before another node fills the gap.
  assert.deepEqual(reserveEditingTopicTitle(request,s,[tile]).rect,pinned);
  assert.deepEqual(placeEditingTopicTitle(request,s,tile,[tile]).rect,pinned);
  s.bodies.add({x:225,y:174,width:30,height:30});
  for(const placed of [reserveEditingTopicTitle(request,s,[tile]),placeEditingTopicTitle(request,s,tile,[tile])]){
    assert.ok(placed&&!placed.truncated);
    assert.ok(placed.rect.y<174);
    assert.ok(!s.bodies.collides(placed.rect));
  }
});

test('a short root uses the next clear row before wrapping, unless its pointer target is pinned',()=>{
  const space=room(),row={width:82,height:22,rows:1,truncated:false};
  const sizes=[row,{width:46,height:42,rows:2,truncated:false}];
  space.occupied.add({x:0,y:108,width:210,height:100});
  space.occupied.add({x:270,y:108,width:255,height:100});
  const near={...label,active:false,boundedSearch:true,important:false};
  const wrapped=placeEditingTopicTitle(near,space,row,sizes);
  assert.equal(wrapped?.rows,2);
  const root={...near,preferSingleRow:true};
  const placed=placeEditingTopicTitle(root,space,row,sizes);
  assert.equal(placed?.rows,1);
  assert.ok(!space.occupied.collides(placed.rect));
  assert.deepEqual(placeEditingTopicTitle({...root,pinned:wrapped.rect},space,row,sizes),wrapped);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({stdin:{contents:`
  export {editingTopicTitleWidth,placeEditingTopicTitle,reserveEditingTopicTitle,topicTitleSizes,fitEditingTopicGap,LabelLineIndex} from './apps/web-react/src/spatial/interaction/label-placement.ts';
  export {LabelCollisionIndex} from './apps/web-react/src/spatial/interaction/label-collision.ts';`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false});
const {editingTopicTitleWidth,placeEditingTopicTitle,reserveEditingTopicTitle,topicTitleSizes,fitEditingTopicGap,LabelLineIndex,LabelCollisionIndex}=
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

test('the final gap search uses only the slack outside the ring and avoids occupied rows and lines',()=>{
  const space=room(),size={width:112,height:21,rows:1,truncated:false};
  const title={...label,gap:19,preferred:'below',active:false};
  space.bodies.add({x:225,y:135,width:30,height:30});
  space.occupied.add({x:0,y:0,width:530,height:163});
  space.occupied.add({x:0,y:190,width:530,height:180});
  assert.equal(placeEditingTopicTitle(title,space,size,[size]),undefined);
  const result=fitEditingTopicGap(title,space,[size]);
  assert.equal(result.rect.y,166);
  assert.equal(space.bodies.collides(result.rect),false);
  assert.equal(space.occupied.collides(result.rect),false);
  space.lines.add({x:0,y:173},{x:530,y:173});
  assert.equal(fitEditingTopicGap(title,space,[size]),undefined);
});

test('a three-character column can keep a closing punctuation mark with its word',()=>{
  const choices=topicTitleSizes(155,10,13,300,0,undefined,'回忆：仓库中的登记簿册');
  assert.ok(choices.some(s=>s.rows===4&&s.width===50&&!s.truncated));
  assert.ok(choices.every(s=>s.rows<=4));
  const bad=topicTitleSizes(116,10,13,300,0,undefined,'约定：去仓库碰面');
  assert.ok(!bad.some(s=>s.rows===4&&s.width<49),'a two-character row would strand the colon');
});

test('an unobstructed abbreviation yields to a complete selected title over a background line',()=>{
  const s=room(),whole={width:112,height:21,rows:1,truncated:false},short={...whole,width:52,truncated:true};
  s.occupied.add({x:0,y:0,width:530,height:111});
  s.occupied.add({x:0,y:139,width:530,height:231});
  for(const x of [190,290])s.lines.add({x,y:100},{x,y:140});
  const pick=preferComplete=>placeEditingTopicTitle({...label,active:false,preferComplete},s,short,[whole,short]);
  assert.ok(pick(false).truncated);
  assert.equal(pick(true).truncated,false);
  s.bodies.add({x:189,y:117,width:2,height:14});
  s.bodies.add({x:289,y:117,width:2,height:14});
  assert.ok(pick(true).truncated,'another node must stay visible');
});

test('a packed neighbourhood can reject the entire batch without losing titles on the perimeter',()=>{
  const space=room(),size={width:64,height:21,rows:1,truncated:false};
  for(let y=125;y<=175;y+=25)for(let x=215;x<=265;x+=25)
    space.bodies.add({x:x-15,y:y-15,width:30,height:30});
  const request={...label,gap:19,active:false};
  assert.equal(fitEditingTopicGap(request,space,[size]),undefined);
  const outer=fitEditingTopicGap({...request,anchorY:125},space,[size]);
  assert.ok(outer&&!space.bodies.collides(outer.rect));
  assert.ok(outer.rect.y+outer.rect.height<=109);
});

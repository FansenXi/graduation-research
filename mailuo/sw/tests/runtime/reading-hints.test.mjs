import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({stdin:{resolveDir:process.cwd()+'/apps/web-react/src/spatial/interaction',contents:`
  export * from './reading-hint.ts';
  export * from './label-placement.ts';
  export * from './label-collision.ts';
`},bundle:true,write:false,format:'esm',platform:'node'});
const {placeHint,topicTitleSizes,placeEditingTopicTitle,LabelCollisionIndex,LabelLineIndex,controlRects,labelOverlaps}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const anchor={x:100,y:80,width:70,height:22};
const size={width:100,height:48},viewport={width:270,height:190};
const space=()=>({...viewport,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(viewport.height)});
const topic={anchorX:136,anchorY:83,width:190,height:20,gap:14,active:false,important:true};
const shapes=topicTitleSizes(190,10,12,250,0);

test('the same hint can move above or below without covering its own label',()=>{
  const above=placeHint(anchor,size,viewport,[{x:0,y:103,width:270,height:87}]);
  const below=placeHint(anchor,size,viewport,[{x:0,y:0,width:270,height:78}]);
  assert.ok(above.y+size.height<=anchor.y-5&&below.y>=anchor.y+anchor.height+5);
  for(const rect of [above,below])assert.ok(!labelOverlaps(rect,anchor,5));
});

test('a side channel keeps the hint clear even when both vertical positions are blocked',()=>{
  const boxes=[{x:100,y:0,width:56,height:65},{x:95,y:105,width:45,height:85}];
  const rect=placeHint(anchor,{width:84,height:56},viewport,boxes);
  assert.ok(rect&&[anchor,...boxes].every(box=>!labelOverlaps(rect,box,5)));
  assert.deepEqual(placeHint(anchor,{width:84,height:56},viewport,[...boxes].reverse()),rect);
});

test('hint placement accepts a gap exactly as wide as the text, including edge padding',()=>{
  const left={x:0,y:0,width:40,height:190},right={x:150,y:0,width:120,height:190};
  const rect=placeHint(anchor,size,viewport,[left,right]);
  assert.equal(rect.x,45);
  assert.ok(rect.y>=5&&rect.y+rect.height<=185);
  assert.equal(placeHint(anchor,{...size,width:101},viewport,[left,right]),undefined);
});

test('an overfull viewport never hides a title under a transient label',()=>{
  const covered={x:0,y:0,...viewport};
  assert.equal(placeHint(anchor,size,viewport,[covered]),undefined);
  assert.equal(placeHint(anchor,{width:265,height:33},viewport,[]),undefined);
});

test('a title below the single-line limit can wrap in a free side channel',()=>{
  const s=space();
  s.occupied.add({x:0,y:0,width:148,height:190});
  const result=placeEditingTopicTitle({...topic,anchorX:137},s,shapes[0],shapes);
  assert.equal(result.rows,3);
  assert.equal(result.truncated,false);
  assert.ok(result.rect.x>=151&&result.rect.width<=111);
});

test('the note button reserves its own width on every line and keeps the folded-count row',()=>{
  const plain=topicTitleSizes(203,10,12,260,0);
  const note=topicTitleSizes(221,28,12,260,14);
  for(const rows of [1,2,3]){
    const a=plain.find(s=>s.rows===rows&&!s.truncated),b=note.find(s=>s.rows===rows&&!s.truncated);
    assert.equal(b.width-a.width,18);
    assert.equal(b.height-a.height,14);
  }
});

test('hover preserves the compact hit rectangle until a control actually occupies it',()=>{
  const s=space(),compact=shapes.find(s=>s.truncated&&s.width===88);
  const pinned={x:151,y:80,width:compact.width,height:compact.height};
  const options={...topic,pinned,active:true};
  const result=placeEditingTopicTitle(options,s,shapes[0],shapes);
  assert.equal(result.truncated,true);
  assert.deepEqual(result.rect,pinned);
  s.occupied.add(pinned);
  const moved=placeEditingTopicTitle(options,s,shapes[0],shapes);
  assert.ok(moved&&!labelOverlaps(moved.rect,pinned,3));
});

test('an extremely long title uses a real ellipsis instead of clipping a fourth line',()=>{
  const options=topicTitleSizes(1200,28,12,240,0);
  assert.ok(options.length>0&&options.every(option=>option.rows===1&&option.truncated&&option.width<=240));
});

test('last frame note buttons never feed back into title placement, while real controls do',()=>{
  const control=(className,x)=>({classList:{contains:name=>className===name},hasAttribute:()=>false,
    getBoundingClientRect:()=>({left:x,top:55,width:20,height:20})});
  const host={querySelectorAll:()=>[control('spatial-content-badge',90),control('semantic-badge',120),control('toolbar',158)]};
  const layer={closest:()=>host,getBoundingClientRect:()=>({left:8,top:12})};
  assert.deepEqual(controlRects(layer,false),[{x:150,y:43,width:20,height:20}]);
  assert.deepEqual(controlRects(layer,true).map(box=>box.x),[82,112,150]);
});

test('a previously visible complete title keeps its position until space is occupied',()=>{
  const s=space(),full=shapes.find(shape=>shape.rows===2&&!shape.truncated);
  const pinned={x:140,y:90,width:full.width,height:full.height};
  const options={...topic,anchorX:136,anchorY:108,pinned,active:true};
  const retained=placeEditingTopicTitle(options,s,shapes[0],shapes);
  assert.deepEqual(retained.rect,pinned);
  assert.equal(retained.truncated,false);
  s.bodies.add({x:pinned.x+8,y:pinned.y+8,width:6,height:6});
  const moved=placeEditingTopicTitle(options,s,shapes[0],shapes);
  assert.ok(!moved||!labelOverlaps(moved.rect,{x:pinned.x+8,y:pinned.y+8,width:6,height:6},1));
  assert.ok(!moved||moved.rect.x!==pinned.x||moved.rect.y!==pinned.y);
});

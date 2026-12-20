import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({stdin:{resolveDir:process.cwd()+'/apps/web-react/src/spatial/interaction',contents:`
  export * from './reading-hint.ts';
  export * from './label-placement.ts';
  export * from './label-collision.ts';
`},bundle:true,write:false,format:'esm',platform:'node'});
const {titleContainsPoint,placeHint,topicTitleSizes,placeEditingTopicTitle,relaxEditingTopicTitle,LabelCollisionIndex,LabelLineIndex,controlRects,labelOverlaps}=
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
  const control=(className,x)=>({classList:{contains:name=>className===name},
    closest:selector=>className==='mark'&&selector==='[data-authored-edge-labels]'?{}:null,
    getBoundingClientRect:()=>({left:x,top:55,width:20,height:20})});
  const host={querySelectorAll:()=>[control('spatial-content-badge',90),control('spatial-read-action',120),control('toolbar',158),control('mark',186)]};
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


test('a clear edge topic uses a nearby wider box and keeps its previous hit area',()=>{
  const s={width:878,height:500,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(500)};
  const label={anchorX:754,anchorY:200,gap:19,preferred:'right',important:true,active:false,width:96,height:55};
  const sizes=[{width:96,height:55,rows:3,truncated:false},{width:207,height:21,rows:1,truncated:false}];
  s.bodies.add({x:739,y:185,width:30,height:30});
  const original=placeEditingTopicTitle(label,s,sizes[0],sizes);
  assert.equal(original.rows,3);
  const relaxed=relaxEditingTopicTitle(label,s,sizes,original,'above');
  assert.equal(relaxed.rows,1);
  assert.ok(relaxed.rect.y+relaxed.rect.height<=label.anchorY-label.gap+1);
  assert.ok(!s.occupied.collides(relaxed.rect)&&!s.bodies.collides(relaxed.rect));
  const pinned={...label,pinned:relaxed.rect};
  const retained=placeEditingTopicTitle(pinned,s,sizes[0],sizes);
  assert.deepEqual(relaxEditingTopicTitle(pinned,s,sizes,retained,'above').rect,relaxed.rect);
  // A neighbouring marker in the extra clearance makes the wider box
  // unavailable; the earlier complete title remains instead.
  s.bodies.add({x:relaxed.rect.x-10,y:relaxed.rect.y+5,width:3,height:3});
  assert.deepEqual(relaxEditingTopicTitle(label,s,sizes,original,'above'),original);
});

test('a two-row topic uses a clear single row without displacing another title',()=>{
  const s={width:878,height:500,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(500)};
  const label={anchorX:754,anchorY:200,gap:19,preferred:'right',important:true,active:false,width:100,height:38};
  const sizes=[{width:100,height:38,rows:2,truncated:false},{width:180,height:21,rows:1,truncated:false}];
  s.bodies.add({x:739,y:185,width:30,height:30});
  const original=placeEditingTopicTitle(label,s,sizes[0],sizes);
  assert.equal(original.rows,2);
  const wider=relaxEditingTopicTitle(label,s,sizes,original,'above');
  assert.equal(wider.rows,1);
  assert.ok(!s.occupied.collides(wider.rect)&&!s.bodies.collides(wider.rect));
  s.occupied.add(wider.rect);
  const next=relaxEditingTopicTitle(label,s,sizes,original,'above');
  assert.ok(next===original||!s.occupied.collides(next.rect));
});

test('the relaxed candidate avoids an indexed branch and a neighbouring title',()=>{
  const s={width:878,height:500,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(500)};
  const label={anchorX:754,anchorY:200,gap:19,preferred:'right',important:true,active:false,width:96,height:55};
  const sizes=[{width:96,height:55,rows:3,truncated:false},{width:207,height:21,rows:1,truncated:false}];
  s.bodies.add({x:739,y:185,width:30,height:30});
  const original=placeEditingTopicTitle(label,s,sizes[0],sizes);
  const relaxed=relaxEditingTopicTitle(label,s,sizes,original,'above');
  s.lines.add({x:relaxed.rect.x,y:relaxed.rect.y+10},{x:relaxed.rect.x+relaxed.rect.width,y:relaxed.rect.y+10});
  const result=relaxEditingTopicTitle(label,s,sizes,original,'above');
  assert.ok(result===original||!s.lines.crosses(result.rect));
  s.occupied.add({x:relaxed.rect.x,y:relaxed.rect.y,width:relaxed.rect.width,height:relaxed.rect.height});
  const next=relaxEditingTopicTitle(label,s,sizes,original,'above');
  assert.ok(next===original||!s.occupied.collides(next.rect));
});

test('a clear topic near the left edge can expand below its marker',()=>{
  const s={width:878,height:500,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(500)};
  const label={anchorX:124,anchorY:200,gap:19,preferred:'left',important:true,active:false,width:96,height:55};
  const sizes=[{width:96,height:55,rows:3,truncated:false},{width:207,height:21,rows:1,truncated:false}];
  s.bodies.add({x:109,y:185,width:30,height:30});
  const original=placeEditingTopicTitle(label,s,sizes[0],sizes);
  assert.equal(original.rows,3);
  const relaxed=relaxEditingTopicTitle(label,s,sizes,original,'below');
  assert.equal(relaxed.rows,1);
  assert.ok(relaxed.rect.y>=label.anchorY+label.gap-1);
  assert.ok(relaxed.rect.x>=8&&!s.bodies.collides(relaxed.rect));
});

test('only visible plane names become obstacles after the title pass',()=>{
  const plane=(visibility,left)=>({style:{visibility},classList:{contains:name=>name==='reading-plane-title'},
    closest:()=>null,getBoundingClientRect:()=>({left,top:134,width:48,height:20})});
  const first=plane('visible',12),second=plane('hidden',45);
  const host={querySelectorAll:selector=>selector.includes('[data-reading-plane]')?[first,second]:[]};
  const root={closest:()=>host,getBoundingClientRect:()=>({left:0,top:44})};
  assert.deepEqual(controlRects(root,false),[]);
  assert.deepEqual(controlRects(root,true),[{x:12,y:90,width:48,height:20}]);
  first.style.visibility='hidden';second.style.visibility='visible';
  assert.deepEqual(controlRects(root,true),[{x:45,y:90,width:48,height:20}]);
});

test('narrow labels use full ideographs while leaving punctuation and mixed names intact',()=>{
  const options=text=>topicTitleSizes(77,10,13,160,0,undefined,text);
  const regular=options(undefined);
  // The comma belongs to the preceding ideograph. At two cells per
  // line this fits as 一、 / 三四 / 五 or 一 / 二、 / 四五. An extra
  // glyph after the second case requires a fourth row.
  for(const mark of '，、：。'){
    assert.ok(options('一'+mark+'三四五').some(s=>!s.truncated&&s.rows===3&&s.width===37));
    assert.ok(options('一二'+mark+'四五').some(s=>!s.truncated&&s.rows===3&&s.width===37));
    const longer=topicTitleSizes(89,10,13,160,0,undefined,'一二'+mark+'四五六');
    assert.ok(!longer.some(s=>!s.truncated&&s.rows===3&&s.width<49));
  }
  assert.deepEqual(options('一，“四”'),regular);
  assert.deepEqual(options('一二 A B'),regular);
  assert.ok(options('一二三四五').some(s=>!s.truncated&&s.rows===3&&s.width>=36&&s.width<=38));
  assert.ok(!options('一二三四五').some(s=>!s.truncated&&s.rows===2&&s.width<49));
  const note=topicTitleSizes(95,28,13,160,14,undefined,'一二三四五');
  assert.ok(note.some(s=>!s.truncated&&s.rows===3&&s.width>=54&&s.width<=56&&s.height>=69));
});

test('padded widths must not clip a short word when its punctuation wraps',()=>{
  for(const size of [13,17])for(const mark of '，、：。'){
    const text='一二'+mark+'四';
    const sizes=topicTitleSizes(size*4+11,10,size,160,0,undefined,text);
    const double=sizes.filter(s=>!s.truncated&&s.rows===2);
    assert.ok(double.length>0);
    assert.ok(double.every(s=>s.width>=10+size*3),JSON.stringify(double));
  }
});

test('only precision placement excludes non-text padding from a title hit',()=>{
  const box={x:230,y:160,width:72,height:24};
  for(const point of [{x:301.9,y:172},{x:232,y:172},{x:251,y:161},{x:251,y:183}]){
    assert.ok(titleContainsPoint(box,point));
    assert.ok(!titleContainsPoint(box,point,true));
  }
  for(const point of [{x:251,y:172},{x:235,y:162},{x:297,y:182}]){
    assert.ok(titleContainsPoint(box,point,true));
    assert.ok(titleContainsPoint(box,point));
  }
});

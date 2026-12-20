import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/spatial/interaction/label-collision.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {LabelCollisionIndex,labelOverlaps}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

test('screen cell index preserves the greedy overlap predicate across cell edges',()=>{
  const index=new LabelCollisionIndex(3),placed=[];
  let seed=8172;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
  const rectangles=[{x:125,y:-2,width:1,height:20},{x:129,y:-2,width:1,height:20},
    ...Array.from({length:5000},()=>({x:random()*2400-500,y:random()*1600-300,width:random()*280,height:random()*40}))];
  for(const rect of rectangles){
    const expected=placed.some(other=>labelOverlaps(rect,other,3));
    assert.equal(index.collides(rect),expected,JSON.stringify(rect));
    if(!expected){index.add(rect);placed.push(rect);}
  }
});

test('releasing a reserved rectangle keeps overlapping reservations indexed',()=>{
  const index=new LabelCollisionIndex(0,32);
  const first={x:25,y:25,width:50,height:20},second={x:65,y:25,width:30,height:20};
  index.add(first);index.add(second);index.remove(first);
  assert.equal(index.collides({x:30,y:30,width:2,height:2}),false);
  assert.equal(index.collides({x:70,y:30,width:2,height:2}),true);
  index.remove(second);
  assert.equal(index.collides({x:70,y:30,width:2,height:2}),false);
});

const placement=await build({entryPoints:['apps/web-react/src/spatial/interaction/label-placement.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {LabelLineIndex,draggedTitleRect,placeNodeTitle,placeParticipantRole,planeRuleWidth,stepDirection,titleAttention}=await import(`data:text/javascript;base64,${Buffer.from(placement.outputFiles[0].text).toString('base64')}`);
const room=()=>({width:530,height:370,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(370)});
const subject={anchorX:240,anchorY:150,width:162,height:24,gap:14,active:true,important:true};

test('a crowded four-way relation keeps the book role next to its own marker in a narrow canvas',()=>{
  // The 1024 px Newton view with directory and inspector open. Coordinates
  // are relative to the canvas and include the earlier two role buttons.
  const space={...room(),width:564,height:694,occupied:new LabelCollisionIndex(2)};
  const book={anchorX:459.66,anchorY:318,markerRadius:7};
  const role={anchorX:419.69,anchorY:314.74,width:41,height:20,important:true,active:false,gap:7};
  for(const [x,y,width,height] of [[132,256,300,43],[311,303,41,20],[373,307,41,20],
    [314,351,132,21],[450.16,308.5,19,19],[450.16,265.06,19,19],[450.16,351.94,19,19]]){
    space.occupied.add({x,y,width,height});
  }
  space.lines.add({x:326.415,y:307.14},{x:book.anchorX,y:book.anchorY});
  assert.equal(placeNodeTitle(role,space),undefined);
  const box=placeParticipantRole(role,book,space);
  assert.ok(box&&!space.occupied.collides(box)&&!space.lines.crosses(box));
  assert.ok(box.x>book.anchorX&&box.x-book.anchorX<role.height);
  assert.equal(box.y+box.height/2,book.anchorY);
  assert.equal(placeParticipantRole(role,{...book,anchorX:590},space),undefined);
  space.occupied.add({x:400,y:250,width:164,height:140});
  assert.equal(placeParticipantRole(role,book,space),undefined);
});

test('a measured title respects the authored side unless a live segment or a node covers it',()=>{
  const space=room();
  const intended=placeNodeTitle({...subject,preferred:'above'},space);
  assert.deepEqual(intended,{x:159,y:112,width:162,height:24});
  space.lines.add({x:240,y:150},{x:200,y:-10000});
  const alternative=placeNodeTitle(subject,space);
  assert.equal(alternative.y,164);
  assert.equal(space.lines.crosses(alternative),false);
  space.bodies.add({x:231,y:170,width:18,height:18});
  assert.equal(placeNodeTitle(subject,space).x,64);
});

test('a title near canvas edges stays near its own marker, away from the toolbar and neighbours',()=>{
  const space=room();
  const toolbar={x:0,y:0,width:530,height:65};
  space.occupied.add(toolbar);
  const right={...subject,anchorX:508,anchorY:90,preferred:'right'};
  const first=placeNodeTitle(right,space);
  assert.ok(first&&first.x+first.width<=522&&!labelOverlaps(toolbar,first,3));
  assert.ok(first.x<=right.anchorX&&first.x+first.width>=right.anchorX);
  space.occupied.add(first);
  const next=placeNodeTitle({...right,anchorX:385},space);
  assert.ok(next&&!labelOverlaps(first,next,3)&&!labelOverlaps(toolbar,next,3));
  assert.deepEqual(placeNodeTitle({...right,anchorX:385},space),next);
});

test('only a nearby second lane can be used and completely occupied space yields no overlap',()=>{
  const space=room();
  space.occupied.add({x:8,y:111,width:510,height:80});
  const next=placeNodeTitle(subject,space);
  assert.equal(next.y+next.height,subject.anchorY-subject.gap-subject.height-4);
  assert.equal(placeNodeTitle({...subject,important:false,active:false},space),undefined);
  space.occupied.add({x:0,y:0,width:530,height:370});
  assert.equal(placeNodeTitle(subject,space),undefined);
});

test('foreground titles may occlude a line when no other near direction is free',()=>{
  const space=room();
  space.lines.add({x:240,y:0},{x:240,y:370});
  space.lines.add({x:0,y:150},{x:530,y:150});
  const box=placeNodeTitle(subject,space);
  assert.ok(box&&space.lines.crosses(box));
  assert.equal(box.y+box.height,subject.anchorY-subject.gap);
});

test('a tight grid never loses the name of the hovered or selected marker',()=>{
  const space=room();
  space.bodies.add({x:0,y:0,width:530,height:370});
  assert.ok(placeNodeTitle(subject,space));
  assert.equal(placeNodeTitle({...subject,active:false},space),undefined);
});

test('full network title priority follows the selected display, not membership of its layer',()=>{
  const reading={scope:'all',subjectRenderId:'a',layerId:'home',targetRenderIds:new Set(['b']),localRenderIds:new Set(['c']),previousRenderId:'d'};
  assert.equal(titleAttention('a','home',reading),'subject');
  assert.equal(titleAttention('b','home',reading),'route');
  assert.equal(titleAttention('c','home',reading),'local');
  assert.equal(titleAttention('d','outside',reading),'route');
  assert.equal(titleAttention('e','home',reading),'context');
  assert.equal(titleAttention('e','outside',reading),'context');
  const opening={...reading,subjectRenderId:undefined,targetRenderIds:new Set(),localRenderIds:new Set(),previousRenderId:undefined};
  assert.equal(titleAttention('e','home',opening),undefined);
  assert.equal(titleAttention('e','outside',opening),'context');
  for(const role of ['subject','route','local','context'])assert.equal(titleAttention('e','home',undefined,role),role);
});

test('long, outward-facing reading titles fit the narrow view without truncation or subpixel blur',()=>{
  const space={...room(),width:564};
  for(const [anchorX,preferred] of [[217.3,'left'],[346.7,'right']]){
    const box=placeNodeTitle({...subject,anchorX,anchorY:199.6,width:216,preferred},space);
    assert.ok(box&&box.width===216&&box.x>=8&&box.x+box.width<=556);
    assert.ok(Number.isInteger(box.x)&&Number.isInteger(box.y));
    assert.ok(!space.occupied.collides(box));
    space.occupied.add(box);
  }
});

test('a narrow free row carries a long destination title without covering a marker or a control',()=>{
  const space=room();
  space.occupied.add({x:0,y:0,width:530,height:92});
  space.bodies.add({x:0,y:120,width:530,height:250});
  const destination={...subject,width:218,active:false};
  // Neither the standard nor the adjacent lane fits the 24 px channel.
  assert.equal(placeNodeTitle(destination,space),undefined);
  const box=placeNodeTitle({...destination,searchRows:true},space);
  assert.deepEqual(box,{x:131,y:95,width:218,height:24});
  assert.equal(space.occupied.collides(box)||space.bodies.collides(box),false);
  space.occupied.add(box);
  assert.equal(placeNodeTitle({...destination,searchRows:true},space),undefined);
});

test('hover keeps the existing hit area as priorities change, but yields to a marker or control',()=>{
  const space=room();
  const pinned={x:159,y:164,width:162,height:24};
  const hover={...subject,pinned};
  assert.deepEqual(placeNodeTitle(hover,space),pinned);
  assert.notDeepEqual(placeNodeTitle({...hover,width:180},space),pinned);
  space.bodies.add(pinned);
  assert.deepEqual(placeNodeTitle(hover,space),placeNodeTitle(subject,space));
  const other=room();
  other.occupied.add(pinned);
  assert.deepEqual(placeNodeTitle(hover,other),placeNodeTitle(subject,other));
});

test('a dense cluster of destination rings can use a free lane just beyond the last node row',()=>{
  const space=room();
  space.bodies.add({x:0,y:0,width:530,height:222});
  const letter={...subject,width:206,height:21,active:false,searchRows:true};
  const box=placeNodeTitle(letter,space);
  assert.ok(box&&box.y===223&&box.x<=letter.anchorX&&box.x+box.width>=letter.anchorX);
  assert.equal(space.bodies.collides(box),false);
  space.occupied.add({x:0,y:218,width:530,height:130});
  assert.equal(placeNodeTitle(letter,space),undefined);
});

test('stacked labels find room beside a dense cluster and leave the adjacent book clickable',()=>{
  const space=room();
  const cluster={x:191,y:109,width:99,height:82};
  space.bodies.add(cluster);
  const edition={...subject,stacked:true,searchRows:true};
  const comets={...edition,anchorX:259,width:114,height:20,active:false,searchRows:false};
  const selected=placeNodeTitle(edition,space);
  assert.ok(selected&&!space.bodies.collides(selected));
  space.occupied.add(selected);
  const neighbour=placeNodeTitle(comets,space);
  assert.ok(neighbour&&!space.bodies.collides(neighbour)&&!space.occupied.collides(neighbour));
  assert.deepEqual(placeNodeTitle({...comets,active:true,pinned:neighbour},space),neighbour);
  space.bodies.add({x:0,y:0,width:530,height:370});
  assert.equal(placeNodeTitle(edition,space),undefined);
});

test('detail yields to the title in a narrow opening and stays compact under the pointer',()=>{
  const space=room();
  space.bodies.add({x:0,y:0,width:530,height:121});
  space.bodies.add({x:0,y:151,width:530,height:219});
  const caption={...subject,anchorY:160,width:178,height:40,stacked:true};
  const compact={width:112,height:21};
  assert.equal(placeNodeTitle(caption,space),undefined);
  const name=placeNodeTitle(caption,space,compact);
  assert.ok(name&&name.height===compact.height&&!space.bodies.collides(name));
  assert.equal(placeNodeTitle(caption,room(),compact).height,40);
  assert.deepEqual(placeNodeTitle({...caption,pinned:name},room(),compact),name);
});

const semantics=await build({entryPoints:['apps/web-react/src/spatial/interaction/pyramid-labels.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {readingMagnification,titleAllowance,readingDate,peerDistance}=await import(`data:text/javascript;base64,${Buffer.from(semantics.outputFiles[0].text).toString('base64')}`);

test('free zoom reveals more titles on both a distant plane and the selected plane',()=>{
  const resting=readingMagnification(10,{distance:10});
  assert.equal(resting,readingMagnification(14,{distance:14}));
  const close=readingMagnification(10,{distance:7});
  const closer=readingMagnification(10,{distance:7,extraZoom:1.3});
  for(const peer of [true,false]){
    const count=zoom=>Math.ceil(titleAllowance(920,peer,zoom)/132);
    assert.ok(count(close)>count(resting));
    assert.ok(count(closer)>count(close));
  }
  assert.ok(titleAllowance(920,true,resting)>titleAllowance(920,false,resting));
  // Room created for the active outline must not flood the layers behind it.
  assert.ok(titleAllowance(920,true,resting,2100)>titleAllowance(920,true,resting));
  assert.equal(titleAllowance(920,false,resting,2100),titleAllowance(920,false,resting));
});

test('a close reading shows the original date of the subject first, then nearby materials, without duplicating years',()=>{
  const letter={label:'《光与颜色新理论书信》',dateLabel:'1671/2'};
  assert.equal(readingDate(letter,1,true,true),undefined);
  assert.equal(readingDate(letter,1.4,true,true),'1671/2');
  assert.equal(readingDate(letter,1.4,false,true),undefined);
  assert.equal(readingDate(letter,2,false,true),'1671/2');
  assert.equal(readingDate(letter,2,false,false),undefined);
  assert.equal(readingDate({label:'《原理》1687 初版',dateLabel:'1687'},2,true,true),undefined);
  assert.equal(readingDate({label:'汉弗莱·牛顿',dateLabel:'约 1680 年代侍从'},2,false,true),'约 1680 年代侍从');
  assert.equal(readingDate({label:'缺少记录'},2,true,true),undefined);
});

test('projected rows preserve both horizontal neighbours ahead of distant rows',()=>{
  for(const dx of [-160,160]){
    assert.ok(peerDistance(dx,0)<peerDistance(20,72));
    assert.ok(peerDistance(dx,0)>peerDistance(10,10));
  }
});

test('a plane guide stops before the first marker or newly placed title crossing its lane',()=>{
  const space=room();
  assert.equal(planeRuleWidth(62,110,430,space),426-62);
  space.occupied.add({x:300,y:99,width:115,height:24});
  space.occupied.add({x:210,y:141,width:100,height:22});
  const beforeTitle=planeRuleWidth(62,110,430,space);
  assert.ok(beforeTitle+62<300&&beforeTitle+62>280);
  space.bodies.add({x:110,y:103,width:15,height:15});
  assert.ok(planeRuleWidth(62,110,430,space)+62<110);
  assert.equal(planeRuleWidth(62,110,58,space),0);
});

test('a bright route wins over a background line when all near lanes are crossed',()=>{
  const space=room();
  space.foreground=new LabelLineIndex(space.height);
  space.foreground.add({x:240,y:0},{x:240,y:150});
  space.lines.add({x:240,y:150},{x:240,y:370});
  space.lines.add({x:0,y:150},{x:530,y:150});
  const title=placeNodeTitle({...subject,stacked:true},space);
  assert.ok(title&&space.lines.crosses(title)&&!space.foreground.crosses(title));
  assert.equal(title.y,164);
  const pinned={x:159,y:112,width:162,height:24};
  assert.deepEqual(placeNodeTitle({...subject,stacked:true,pinned},space),pinned);
});

test('a reading chevron follows the projected bend in travel order and yields to titles',()=>{
  const space=room(),path=[{x:100,y:100},{x:160,y:160},{x:100,y:220}];
  const along=stepDirection(path,space);
  assert.ok(along.x>140&&along.y>160,'the curve passes to the right of its straight chord');
  assert.ok(along.angle>Math.PI/2&&along.angle<Math.PI);
  const back=stepDirection([...path].reverse(),space);
  assert.ok(back.y<160&&back.angle<-Math.PI/2);
  space.occupied.add(along.box);
  const moved=stepDirection(path,space);
  assert.ok(moved&&!space.occupied.collides(moved.box));
  space.bodies.add({x:85,y:85,width:110,height:155});
  assert.equal(stepDirection(path,space),undefined);
  assert.equal(stepDirection([{x:20,y:20},{x:20,y:34}],room()),undefined);
});

test('a held title follows a dragged marker across a line but never covers another title or marker',()=>{
  const start={anchorX:200,anchorY:133,x:131,y:96,width:138,height:22};
  const end={...subject,anchorY:200,width:146,radius:9};
  const pinned=draggedTitleRect(start,end);
  assert.deepEqual(pinned,{x:167,y:161,width:146,height:24});
  const pointer={x:182+40,y:114+67};
  assert.ok(pointer.x>pinned.x&&pointer.x<pinned.x+pinned.width&&pointer.y>pinned.y&&pointer.y<pinned.y+pinned.height);
  const space=room();
  space.lines.add({x:12,y:171},{x:500,y:171});
  assert.ok(space.lines.crosses(pinned));
  assert.deepEqual(placeNodeTitle({...end,pinned},space),pinned);
  assert.notDeepEqual(placeNodeTitle(end,space),pinned);
  for(const list of ['bodies','occupied']){
    const blocked=room();
    blocked[list].add({x:pinned.x+1,y:pinned.y+1,width:16,height:16});
    const placed=placeNodeTitle({...end,pinned},blocked);
    assert.ok(placed&&!blocked[list].collides(placed));
  }
  const edge=placeNodeTitle({...end,pinned:{...pinned,x:-1}},room());
  assert.ok(edge&&edge.x>=0);
});

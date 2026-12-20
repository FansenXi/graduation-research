import test from 'node:test';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {planAuthoredSpatial,prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {collapsedTopicDisplays} from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/authored-view.js';
import {layoutTopicForest} from '../../dist/layout-engine/src/topic-layout.js';

const item=(id,parent,entityId=id)=>({id,entityId,layerId:'ride',...(parent?{mailuoParentDisplayId:parent}:{})});
const label=id=>JSON.stringify(['node-display','map',id]);
function plan(){
  const nodeDisplays=[item('ride'),item('prepare','ride'),item('rest','ride'),item('tires','prepare'),item('meet','prepare'),
    item('mile','rest'),item('water','rest')];
  const config={format:'mailuo-authored-display',version:1,layers:[{id:'ride',name:'骑行',visible:true}],nodeDisplays,relationDisplays:[]};
  const records=new Map(nodeDisplays.map(({entityId:id})=>[id,{id,typeId:'item',schemaVersion:1,fields:{name:id}}]));
  const snapshot={records,relations:new Map()};
  const view={id:'map',positions:{},authoredDisplay:config};
  return {config,view,snapshot};
}
function relation({snapshot,config},id,ids){
  snapshot.relations.set(id,{id,typeId:'event',schemaVersion:1,roles:{member:ids},fields:{}});
  config.relationDisplays.push({id,relationId:id,layerId:'ride',
    branches:ids.map(nodeDisplayId=>({id:nodeDisplayId,nodeDisplayId,role:'member',participantId:nodeDisplayId}))});
}

test('a seven-node tree has two arms, separated leaves, no invented graph relationships and a stable root',async()=>{
  const input=plan(),before=structuredClone(input);
  const result=composePreparedAuthoredSpatial(await prepareAuthoredSpatial(input));
  const at=id=>result.nodePositions.get(id);
  assert.equal(result.projection.nodes.length,7);
  assert.equal(result.projection.edges.length,0);
  assert.equal(result.graph.edges.length,0);
  assert.deepEqual(at('ride'),{x:0,y:0});
  assert.ok(at('prepare').x>0&&at('rest').x<0);
  assert.ok(at('meet').x>at('prepare').x&&at('water').x<at('rest').x);
  assert.ok(at('meet').y>at('tires').y&&at('water').y>at('mile').y);
  const topics=result.projection.nodes.filter(n=>n.topic?.parentRenderId);
  assert.equal(topics.length,6);
  assert.equal(topics.find(n=>n.nodeDisplayId==='mile').topic.parentRenderId,label('rest'));
  assert.deepEqual(input,before);

  // A real relation between siblings must not become a parent edge.
  relation(input,'neighbors',['rest','prepare']);
  const mixed=composePreparedAuthoredSpatial(await prepareAuthoredSpatial(input));
  assert.deepEqual(mixed.nodePositions,result.nodePositions);
  assert.deepEqual(mixed.projection.edges.map(e=>e.relationId),['neighbors','neighbors']);
});

test('folds leave full geometry intact, hide lone spokes, keep two visible parties and temporarily reveal a search path',async()=>{
  const input=plan();
  relation(input,'pair',['ride','tires']);
  relation(input,'three',['ride','tires','rest']);
  const base=await prepareAuthoredSpatial(input);
  const {config,view,snapshot}=input;
  config.nodeDisplays[1].mailuoCollapsed=true;
  const prepared=await prepareAuthoredSpatial({...input,reuseLayoutFrom:base});
  assert.equal(prepared.layout,base.layout);
  const folded=composePreparedAuthoredSpatial(prepared);
  const names=result=>result.projection.nodes.filter(n=>n.kind==='record').map(n=>n.nodeDisplayId);
  assert.deepEqual(names(folded),['ride','prepare','rest','mile','water']);
  assert.equal(folded.projection.nodes.find(n=>n.nodeDisplayId==='prepare').topic.collapsed,true);
  assert.deepEqual(folded.projection.edges.map(e=>e.relationId),['three','three']);
  assert.deepEqual(folded.graph.invalidatedTargets,[]);
  assert.deepEqual(folded.nodePositions,base.layout.nodePositions);
  const revealed=composePreparedAuthoredSpatial(prepared,{revealedNodeDisplayIds:new Set(['meet'])});
  assert.equal(names(revealed).length,7);
  assert.equal(revealed.projection.edges.length,5);
  assert.equal(revealed.projection.nodes.find(n=>n.nodeDisplayId==='prepare').topic.collapsed,false);
  assert.equal(config.nodeDisplays[1].mailuoCollapsed,true);
  assert.equal(projectAuthoredView(view,snapshot,{revealedNodeDisplayIds:new Set(['meet']),
    sessionHiddenLayerIds:new Set(['ride'])}).projection.nodes.length,0);
  config.nodeDisplays[0].mailuoCollapsed=true;
  assert.deepEqual(collapsedTopicDisplays(config.nodeDisplays,new Set(['prepare'])),new Set(['tires','meet']));
});

test('fold caption counts nested display occurrences like the branch inspector, including already folded descendants',async()=>{
  const input=plan();
  const nodes=input.config.nodeDisplays;
  nodes[0].mailuoCollapsed=nodes[1].mailuoCollapsed=true;
  // One direct child with three children, including two displays for one record.
  input.config.nodeDisplays=[nodes[0],nodes[1],nodes[3],nodes[4],item('second','prepare','tires')];
  const prepared=await prepareAuthoredSpatial(input);
  const folded=composePreparedAuthoredSpatial(prepared);
  assert.equal(folded.projection.nodes.length,1);
  assert.equal(folded.projection.nodes[0].topic.childCount,1);
  assert.equal(folded.projection.nodes[0].topic.foldedCount,4);
  const opened=composePreparedAuthoredSpatial(prepared,{revealedNodeDisplayIds:new Set(['prepare'])});
  assert.deepEqual(opened.projection.nodes.map(n=>[n.nodeDisplayId,n.topic.foldedCount]),[['ride',0],['prepare',3]]);
  const deep=composePreparedAuthoredSpatial(prepared,{revealedNodeDisplayIds:new Set(['tires'])});
  assert.ok(deep.projection.nodes.every(n=>n.topic.foldedCount===0));
});

test('different displays of the same record are independent and manual placements stay exact',async()=>{
  const input=plan();
  const nodes=input.config.nodeDisplays;
  nodes.push(item('second','rest','tires'));
  nodes[1].mailuoCollapsed=true;
  const base=await prepareAuthoredSpatial(input);
  const projected=composePreparedAuthoredSpatial(base);
  assert.deepEqual(projected.projection.nodes.filter(n=>n.entityId==='tires').map(n=>n.nodeDisplayId),['second']);
  nodes.at(-1).mailuoParentDisplayId='prepare';
  const moved=await prepareAuthoredSpatial({...input,reuseLayoutFrom:base});
  assert.notEqual(moved.layoutKey,base.layoutKey);
  assert.notDeepEqual(moved.layout.nodePositions.get('second'),base.layout.nodePositions.get('second'));
  input.config.layers[0].mailuoLayoutMode='manual';
  for(const [i,node] of nodes.entries())Object.assign(node,{position:{x:i*121,y:42+i},fixed:true});
  const placed=await prepareAuthoredSpatial(input);
  for(const node of nodes)assert.deepEqual(placed.layout.nodePositions.get(node.id),node.position);
});

test('a tall topic tree opens space at its own root without stretching every generation',()=>{
  const nodes=[item('a'),item('right','a'),item('left','a'),item('b'),item('single','b')];
  const small=layoutTopicForest(nodes);
  const column=small.get('right').x;
  assert.equal(column,150);
  for(const side of ['left','right']){
    for(let i=0;i<24;i++)nodes.push(item(side+i,side));
  }
  const before=layoutTopicForest(nodes);
  assert.deepEqual(before.get('a'),{x:0,y:0});
  assert.equal(before.get('single').x,column,'an independent small tree keeps its original width');
  for(const side of ['left','right']){
    const sign=side==='left'?-1:1;
    const arm=before.get(side);
    assert.equal(arm.y,0);
    assert.ok(arm.x*sign>column);
    assert.equal(before.get(side+0).x-arm.x,sign*column);
    for(let i=1;i<24;i++)assert.equal(before.get(side+i).y-before.get(side+(i-1)).y,78);
  }
  assert.equal(before.get('left').x,-before.get('right').x);
  assert.ok(before.get('b').y>before.get('right23').y);
  nodes[1].mailuoCollapsed=true;
  assert.deepEqual(layoutTopicForest(nodes),before);
  const extended=layoutTopicForest([...nodes,item('deep','left0')]);
  assert.equal(extended.get('deep').x-extended.get('left0').x,-column);
  assert.ok(Math.abs(extended.get('right').x-before.get('right').x)<column/10);
  assert.equal(extended.get('right').y,before.get('right').y);
});

test('deep hierarchy tolerates nested folds and preserves the order of ungrouped display identities',()=>{
  const nodes=Array.from({length:12000},(_,i)=>item(String(i),i?String(i-1):undefined));
  nodes[0].mailuoCollapsed=nodes[5500].mailuoCollapsed=true;
  assert.equal(collapsedTopicDisplays(nodes).size,11999);
  assert.equal(collapsedTopicDisplays(nodes,new Set(['11000'])).size,0);
  const positions=layoutTopicForest(nodes);
  assert.equal(positions.size,nodes.length);
  assert.ok(positions.get('11999').x>positions.get('11998').x);
  assert.equal(layoutTopicForest([item('topic'),item('plain')]).size,0);
});

test('preview follows one visible parent hop, all view preserves both arms',async()=>{
  async function bundle(module){
    const compiled=await build({entryPoints:['apps/web-react/src/'+module+'.ts'],bundle:true,platform:'node',format:'esm',write:false});
    return import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
  }
  const {planPreviewReading}=await bundle('preview-reading');
  const {overviewSlots}=await bundle('spatial/reading-layout');
  const input=plan();
  const reading=planPreviewReading({viewId:'map',config:input.config,selectedDisplayId:'prepare',scope:'focus'});
  assert.deepEqual(reading.displaysByLayer.get('ride'),new Set(['ride','prepare','tires','meet']));
  assert.equal(reading.targetRenderIds.size,0);
  assert.equal(reading.relationDisplayIds.size,0);
  const {projection}=composePreparedAuthoredSpatial(await prepareAuthoredSpatial(input));
  const slots=overviewSlots(projection.nodes,projection.layers,1.2);
  assert.ok(slots.get(label('rest')).x<slots.get(label('ride')).x);
  assert.ok(slots.get(label('prepare')).x>slots.get(label('ride')).x);
  assert.ok(slots.get(label('mile')).y>slots.get(label('water')).y);
});

test('growing a tree reuses its independent automatic component before applying the new vertical offset',async()=>{
  const input=plan();
  const {config}=input;
  const original=layeredLayout.layout;let calls=0;
  layeredLayout.layout=async problem=>{calls++;return original(problem);};
  try{
    const first=structuredClone(input.view);
    first.authoredDisplay.nodeDisplays.length=1;
    const root=await prepareAuthoredSpatial({...input,view:first});
    const reference=await original({nodes:['ride'],edges:[],constraints:[],allowOverlappingFixed:true});
    assert.deepEqual(root.layout.nodePositions.get('ride'),reference.positions.ride);
    const tree=await prepareAuthoredSpatial(input);
    assert.equal(calls,0);
    // Keep an actual solver problem below the tree. Unlinked notes alone
    // now use exact grid placement and have no solver result to reuse.
    for(const id of ['note','note2']){
      config.nodeDisplays.push(item(id));
      input.snapshot.records.set(id,{id,typeId:'item',schemaVersion:1,fields:{name:id}});
    }
    relation(input,'annotation',['note','note2']);
    const base=await prepareAuthoredSpatial({...input,reuseLayoutFrom:tree});
    assert.equal(calls,1);
    const originalY=base.layout.nodePositions.get('note').y;
    // Corrupt the exposed map to detect accidentally reusing refined geometry.
    base.layout.nodePositions.get('note').x=123456;
    config.nodeDisplays.push(item('late','prepare','tires'));
    const grown=await prepareAuthoredSpatial({...input,reuseLayoutFrom:base});
    assert.equal(calls,1);
    assert.ok(grown.layout.nodePositions.get('note').y>originalY);
    assert.deepEqual(grown.layout,(await prepareAuthoredSpatial(input)).layout);
    assert.equal(calls,2);
    // Switching to another view or losing the private in-memory result must
    // still give an independently computed layout, not a global ID lookup.
    const changed=await prepareAuthoredSpatial({...input,view:{...input.view,id:'map2'},reuseLayoutFrom:grown});
    assert.equal(calls,3);
    assert.deepEqual(changed.layout.nodePositions,grown.layout.nodePositions);
  }finally{layeredLayout.layout=original;}
});

test('local tree placement matches the complete layout and never evaluates a solver during render',async()=>{
  const input=plan(),planned=planAuthoredSpatial(input);
  const direct=planned.layoutNow();
  assert.ok(direct);
  assert.deepEqual(direct,await planned.layout());
  const initial=plan();
  initial.config.nodeDisplays.splice(1);
  const first=planAuthoredSpatial(initial);
  assert.deepEqual(first.layoutNow(),await first.layout());
  const mixed=plan();
  for(const id of ['free1','free2']){
    mixed.config.nodeDisplays.push(item(id));
    mixed.snapshot.records.set(id,{id,typeId:'item',schemaVersion:1,fields:{name:id}});
  }
  const grid=planAuthoredSpatial(mixed);
  assert.deepEqual(grid.layoutNow(),await grid.layout());
  relation(mixed,'annotation',['free1','free2']);
  assert.equal(planAuthoredSpatial(mixed).layoutNow(),undefined);
  relation(input,'wire',['tires','meet']);
  assert.equal(planAuthoredSpatial(input).layoutNow(),undefined);
});

test('fully placed layers publish a complete layout without a second render, even with hidden records and a hub',async()=>{
  const input=plan();
  input.config.layers.push({id:'stops',name:'停靠',visible:false,mailuoLayoutMode:'manual'},
    {id:'empty',name:'计划',visible:false,mailuoLayoutMode:'auto'});
  for(const [index,node] of input.config.nodeDisplays.entries()){
    node.position={x:(index-2)*114,y:index%3*81};
    if(['rest','mile','water'].includes(node.id))node.layerId='stops';
    if(node.id==='rest')delete node.mailuoParentDisplayId;
  }
  relation(input,'briefing',['ride','tires','meet']);
  const plans=[];
  for(const x of [32,109,-117]){
    input.config.nodeDisplays[2].position.x=x;
    const next=planAuthoredSpatial(input);
    const now=next.layoutNow();
    assert.ok(now);
    assert.equal(now.nodePositions.size,7);
    assert.equal(now.nodePositions.get('rest').x,x);
    assert.equal(now.hubMembers.size,1);
    assert.deepEqual(now,await next.layout());
    plans.push(now);
  }
  assert.equal(plans[0].nodePositions.get('rest').x,32,'a later move mutated an earlier layout');
  input.config.layers[1].mailuoLayoutMode='auto';
  assert.equal(planAuthoredSpatial(input).layoutNow(),undefined,'explicit auto takes precedence over saved coordinates');
  input.config.layers[1].mailuoLayoutMode='manual';
  delete input.config.nodeDisplays.at(-1).position;
  assert.equal(planAuthoredSpatial(input).layoutNow(),undefined,'a hidden layer still needs complete placement');
});

test('structural edits preserve first-level sides and sibling order across reopening',async()=>{
  const {preserveTopicSides}=await import('../../dist/view-engine/src/topic-sides.js');
  const old=[item('root'),item('wet','root'),item('woods','root'),item('hill','root'),item('leaf','wet')];
  const before=layoutTopicForest(old);
  const inserted=preserveTopicSides(old,[old[0],old[1],item('lake','root'),...old.slice(2)]);
  const after=layoutTopicForest(inserted);
  for(const node of old.slice(1))assert.equal(Math.sign(after.get(node.id).x),Math.sign(before.get(node.id).x));
  assert.ok(after.get('wet').y<after.get('hill').y);
  assert.deepEqual([...layoutTopicForest(JSON.parse(JSON.stringify(inserted)))],[...after]);
  const removed=preserveTopicSides(inserted,inserted.filter(n=>n.id!=='wet'&&n.id!=='leaf'));
  const deleted=layoutTopicForest(removed);
  for(const id of ['woods','hill','lake'])assert.equal(Math.sign(deleted.get(id).x),Math.sign(after.get(id).x));
  const children=preserveTopicSides(inserted,[...inserted,item('leaf2','wet')]);
  assert.equal(Math.sign(layoutTopicForest(children).get('woods').x),Math.sign(after.get('woods').x));
  const sameSide=inserted.filter(n=>n.mailuoParentDisplayId==='root'&&n.mailuoTopicSide==='right').map(n=>after.get(n.id).y);
  for(let i=1;i<sameSide.length;i++)assert.ok(sameSide[i]>sameSide[i-1]);
});

test('a wide tree spreads leaf rows in proportion to the two arms independently of another tree',()=>{
  const nodes=[item('root')];
  for(const arm of ['r','l']){
    nodes.push(item(arm,'root'),item(arm+'group',arm));
    for(let i=0;i<9;i++)nodes.push(item(arm+i,arm+'group'));
  }
  const first=layoutTopicForest(nodes);
  const span=first.get('r8').y-first.get('r0').y;
  const width=first.get('r0').x-first.get('l0').x;
  assert.ok(span>8*78&&span<=8*150);
  assert.ok(Math.abs(width-span)<=8,'allow a rounded row height');
  assert.equal(first.get('r0').y,first.get('l0').y);
  assert.equal(first.get('root').y,0);
  nodes[1].mailuoCollapsed=true;
  const both=layoutTopicForest([...nodes,item('other'),item('child','other')]);
  for(const [id,position] of first)assert.deepEqual(both.get(id),position);
  assert.ok(both.get('other').y>first.get('r8').y);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';
import {layoutAuthoredDisplays} from '../../dist/layout-engine/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {refineAuthoredLayout} from '../../dist/spatial-engine/src/authored-layout-refinement.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/authored-view.js';

const base=JSON.parse(await fs.readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone;
const snapshot=()=>importPack(base).editor.snapshot;
const prepare=(view=base.views[0],graph=snapshot())=>prepareAuthoredSpatial({view,snapshot:graph});
const asEntries=map=>[...map].sort(([a],[b])=>a<b?-1:a>b?1:0);
const notOverlapping=(a,b)=>Math.abs(a.x-b.x)>=72||Math.abs(a.y-b.y)>=44;

test('layout edge-label placement follows renderId through composition and edge order',async()=>{
  const prepared=await prepare(),graph=projectAuthoredView(prepared.view,prepared.snapshot,{sessionRevealedLayerIds:new Set(prepared.config.layers.map(layer=>layer.id))}),renderId=graph.projection.edges[0].renderId;
  const placement={t:.25,side:'below'};
  const withPlacement={...prepared,layout:{...prepared.layout,edgeLabelPlacements:new Map([[renderId,placement]])}};
  const composed=composePreparedAuthoredSpatial(withPlacement);
  assert.deepEqual(composed.projection.edges.find(edge=>edge.renderId===renderId).edgeLabelPlacement,placement);
  const [first,second]=prepared.layout.edgeLabelPlacements?.keys?.()??[];
  const firstId=first??renderId,secondId=second??graph.projection.edges[1].renderId;
  const placements=new Map([[secondId,{t:.8,side:'above'}],[firstId,{t:.2,side:'below'}]]);
  const composedBranches=composePreparedAuthoredSpatial({...prepared,layout:{...prepared.layout,edgeLabelPlacements:placements}});
  assert.deepEqual(composedBranches.projection.edges.find(edge=>edge.renderId===firstId).edgeLabelPlacement,{t:.2,side:'below'});
  assert.deepEqual(composedBranches.projection.edges.find(edge=>edge.renderId===secondId).edgeLabelPlacement,{t:.8,side:'above'});
  const reversed=new Map([...placements].reverse());
  assert.deepEqual(
    composePreparedAuthoredSpatial({...prepared,layout:{...prepared.layout,edgeLabelPlacements:reversed}}).projection.edges.map(edge=>edge.edgeLabelPlacement),
    composedBranches.projection.edges.map(edge=>edge.edgeLabelPlacement),
  );
  const missing=composePreparedAuthoredSpatial({...prepared,layout:{...prepared.layout,edgeLabelPlacements:new Map()}});
  assert.equal('edgeLabelPlacement' in missing.projection.edges.find(edge=>edge.renderId===renderId),false);
  const invalid={...withPlacement,layout:{...withPlacement.layout,edgeLabelPlacements:new Map([[renderId,{t:1.2,side:'above'}]])}};
  assert.throws(()=>composePreparedAuthoredSpatial(invalid),/invalid edge label placement/);
});

test('refinement edge placement is independent of graph.edges input order',async()=>{
  const prepared=await prepare();
  assert.equal(prepared.status,'authored');
  const authored=projectAuthoredView(prepared.view,prepared.snapshot,{sessionRevealedLayerIds:new Set(prepared.config.layers.map(layer=>layer.id))});
  assert.equal(authored.status,'authored');
  const graph=authored.projection;
  // The fixture has relation lines but no authored captions; give every edge a deterministic
  // footprint so the edge placement pass itself is exercised.
  const labels={nodes:new Map(),edges:new Map(graph.edges.map((edge,index)=>[edge.renderId,{text:`关系${index}`,width:72,height:16}]))};
  const original=await layoutAuthoredDisplays(prepared.view.id,prepared.config,graph);
  const deterministicShuffle=edges=>{
    const copy=[...edges];
    for(let i=1;i<copy.length;i++){
      const j=(i*7+3)%(i+1);
      [copy[i],copy[j]]=[copy[j],copy[i]];
    }
    return copy;
  };
  const normalize=layout=>[...(layout.edgeLabelPlacements??new Map())]
    .sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([renderId,placement])=>[renderId,placement.t,placement.side]);
  const variants=[
    graph.edges.slice().sort((a,b)=>a.renderId.localeCompare(b.renderId)),
    [...graph.edges].reverse(),
    deterministicShuffle(graph.edges),
  ];
  const placements=variants.map(edges=>refineAuthoredLayout(prepared.config,{...graph,edges},original,prepared.unitScale,labels));
  const expected=normalize(placements[0]);
  assert.ok(expected.length>0,'fixture must produce edge labels');
  assert.deepEqual(normalize(placements[1]),expected);
  assert.deepEqual(normalize(placements[2]),expected);
});

test('two layers use separate fixed positions and retain relation and branch identity in 2D and 3D',async()=>{
  const input=clone(base),graph=importPack(input).editor.snapshot,before=clone(input);
  const prepared=await prepare(input.views[0],graph),result=composePreparedAuthoredSpatial(prepared);
  assert.equal(result.status,'authored');assert.deepEqual(input,before);assert.deepEqual(result.issues,[]);
  assert.deepEqual(result.nodePositions.get('node:a:letters'),{x:10,y:20});
  assert.deepEqual(result.nodePositions.get('node:a:people'),{x:15,y:120});
  assert.deepEqual(result.projection.layers.map(layer=>[layer.id,layer.label,layer.weightTarget,layer.depth]),[
    ['layer:letters','通信',1,0],['layer:people','人物',1,-5.5],
  ]);
  assert.equal(result.projection.edges.length,6);
  for(const node of result.projection.nodes){
    const point=result.positions.get(node.renderId);
    const layer=result.projection.layers.find(candidate=>candidate.id===node.layerId);
    assert.ok(point);assert.ok(layer);
    assert.equal(node.position[0],(layer.origin?.x??0)+point.x*(layer.localScale??result.unitScale));
    assert.equal(node.position[1],(layer.origin?.y??0)-point.y*(layer.localScale??result.unitScale));
    assert.equal(node.position[2],layer.depth);
    assert.deepEqual(node.anchorPosition,node.position);
  }
  for(const edge of result.projection.edges){
    const projected=result.graph.edges.find(item=>item.renderId===edge.renderId);
    for(const key of ['viewId','layerId','displayId','branchId','relationId','role','participantId','nodeDisplayId'])
      assert.equal(edge[key],projected[key]);
    assert.ok(edge.endpointRenderIds.every(id=>result.positions.has(id)));
  }
  for(const hub of result.projection.nodes.filter(node=>node.kind==='aggregate')){
    const points=hub.memberRenderIds.map(id=>result.positions.get(id));
    const avg={x:points.reduce((sum,point)=>sum+point.x,0)/points.length,
      y:points.reduce((sum,point)=>sum+point.y,0)/points.length};
    assert.deepEqual(result.positions.get(hub.renderId),avg);
    assert.equal(hub.relationId,'relation:letter');assert.equal(hub.memberRenderIds.length,2);
  }
  assert.equal(graph.relations.get('relation:letter').fields.alias,'通信别名');
});

test('each layer retains its own nodes and relation branches when hidden and shown again',async()=>{
  const view=clone(base.views[0]),before=clone(view),prepared=await prepare(view);
  const showOnly=hidden=>composePreparedAuthoredSpatial(prepared,{sessionHiddenLayerIds:new Set([hidden])});
  const visible=(result,kind)=>result.graph.nodes.filter(node=>node.kind===kind);
  const letters=showOnly('layer:people');
  assert.deepEqual(visible(letters,'record').map(node=>node.nodeDisplayId).sort(),['node:a:letters','node:b:letters']);
  assert.deepEqual(letters.graph.edges.map(edge=>[edge.displayId,edge.branchId]).sort(),[
    ['display:letter:letters','author'],['display:letter:letters','recipient'],['display:letter:letters','sender'],
  ]);
  assert.ok(letters.projection.edges.every(edge=>edge.layerId==='layer:letters'));
  const people=showOnly('layer:letters');
  assert.deepEqual(visible(people,'record').map(node=>node.nodeDisplayId).sort(),['node:a:people','node:b:people']);
  assert.deepEqual(people.graph.edges.map(edge=>[edge.displayId,edge.branchId]).sort(),[
    ['display:letter:people','author'],['display:letter:people','recipient'],['display:letter:people','sender'],
  ]);
  assert.ok(people.projection.edges.every(edge=>edge.layerId==='layer:people'));
  const restored=composePreparedAuthoredSpatial(prepared);
  assert.equal(visible(restored,'record').length,4);
  assert.equal(restored.projection.edges.length,6);
  assert.deepEqual(view,before,'temporary visibility must not modify the saved layer contents');
});

test('automatic positions are deterministic and selection or filtering reuses one ELK layout',async()=>{
  const original=layeredLayout.layout;let calls=0;
  layeredLayout.layout=async input=>{calls++;return original(input);};
  try{
    const view=clone(base.views[0]);
    for(const node of view.authoredDisplay.nodeDisplays){delete node.position;delete node.fixed;}
    const prepared=await prepare(view),initial=composePreparedAuthoredSpatial(prepared);
    assert.equal(calls,2);
    for(const layer of view.authoredDisplay.layers){const positions=view.authoredDisplay.nodeDisplays.filter(node=>node.layerId===layer.id).map(node=>initial.nodePositions.get(node.id));
      for(let i=0;i<positions.length;i++)for(let j=i+1;j<positions.length;j++)assert.ok(notOverlapping(positions[i],positions[j]));}
    const selected=composePreparedAuthoredSpatial(prepared,{selectedNodeDisplayId:'node:a:letters'});
    const hidden=composePreparedAuthoredSpatial(prepared,{sessionHiddenLayerIds:new Set(['layer:people'])});
    assert.equal(calls,2);
    assert.equal(selected.projection.nodes.filter(node=>node.state==='selected').length,1);
    assert.ok(selected.projection.edges.filter(edge=>edge.state==='active').every(edge=>edge.nodeDisplayId==='node:a:letters'));
    assert.equal(selected.projection.edges.filter(edge=>edge.state==='active').length,2);
    assert.deepEqual(asEntries(hidden.nodePositions),asEntries(initial.nodePositions));
    const firstA=initial.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId==='node:a:letters');
    const hiddenA=hidden.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId==='node:a:letters');
    assert.deepEqual(hiddenA.position,firstA.position);
    const hiddenView=clone(view);hiddenView.authoredDisplay.layers[1].visible=false;
    const reloaded=await prepare(hiddenView);
    assert.deepEqual(asEntries(composePreparedAuthoredSpatial(reloaded).nodePositions),asEntries(initial.nodePositions));
    const reordered=clone(view);reordered.authoredDisplay.layers.reverse();reordered.authoredDisplay.nodeDisplays.reverse();
    reordered.authoredDisplay.relationDisplays.reverse();
    for(const display of reordered.authoredDisplay.relationDisplays)display.branches.reverse();
    const again=composePreparedAuthoredSpatial(await prepare(reordered));
    assert.deepEqual(asEntries(again.nodePositions),asEntries(initial.nodePositions));
    assert.deepEqual(asEntries(again.positions),asEntries(initial.positions));
    assert.equal(calls,6);
  }finally{layeredLayout.layout=original;}
});

test('physical changes rerun refinement but ELK only sees changes to its own layer problem',async()=>{
  const original=layeredLayout.layout;let calls=0;
  layeredLayout.layout=async input=>{calls++;return original(input);};
  try{
    const view=clone(base.views[0]);for(const node of view.authoredDisplay.nodeDisplays){delete node.position;delete node.fixed;}
    const graph=snapshot(),first=await prepareAuthoredSpatial({view,snapshot:graph});assert.equal(calls,2);
    const renamed=clone(graph),record=renamed.records.values().next().value;record.fields.name='丙';
    const second=await prepareAuthoredSpatial({view,snapshot:renamed,reuseLayoutFrom:first});
    assert.equal(calls,2,'text with the same footprint does not run layout');assert.equal(second.snapshot.records.get(record.id).fields.name,'丙');
    const hidden=clone(view);hidden.authoredDisplay.layers[0].visible=false;
    const third=await prepareAuthoredSpatial({view:hidden,snapshot:renamed,reuseLayoutFrom:second});assert.equal(calls,2,'visibility does not run layout');
    const longer=clone(renamed);longer.records.get(record.id).fields.name='更长的名称';
    const fourth=await prepareAuthoredSpatial({view:hidden,snapshot:longer,reuseLayoutFrom:third});assert.equal(calls,2,'a changed title footprint cannot change ELK inputs');
    assert.notEqual(fourth.layout,third.layout,'caption placement must still be refined');
    const moved=clone(hidden);moved.authoredDisplay.nodeDisplays[0].position={x:233,y:117};
    const fifth=await prepareAuthoredSpatial({view:moved,snapshot:longer,reuseLayoutFrom:fourth});assert.equal(calls,3,'fixed coordinate change invalidates one automatic placement');
    assert.deepEqual(fifth.layout.nodePositions.get(moved.authoredDisplay.nodeDisplays[0].id),{x:233,y:117});
    const relinked=clone(moved);relinked.authoredDisplay.relationDisplays[0].branches.pop();
    const sixth=await prepareAuthoredSpatial({view:relinked,snapshot:longer,reuseLayoutFrom:fifth});
    assert.equal(calls,3,'removing a duplicate arm does not remove the ELK edge');
    assert.notEqual(sixth.layout,fifth.layout);
    assert.equal(composePreparedAuthoredSpatial(sixth,{sessionRevealedLayerIds:new Set(['layer:letters'])}).projection.edges.length,5);
    relinked.authoredDisplay.relationDisplays[0].branches.pop();
    const seventh=await prepareAuthoredSpatial({view:relinked,snapshot:longer,reuseLayoutFrom:sixth});
    assert.equal(calls,4,'removing the last arm at a participant changes only its layer');
    for(const warm of [fourth,fifth,sixth,seventh]){
      const cold=await prepareAuthoredSpatial({view:warm.view,snapshot:longer});
      assert.deepEqual(warm.layout,cold.layout);
      assert.deepEqual(composePreparedAuthoredSpatial(warm),composePreparedAuthoredSpatial(cold));
    }
  }finally{layeredLayout.layout=original;}
});

test('explicit overlaps remain exact while automatic nodes avoid the fixed nodes on their own layer',async()=>{
  const problem={nodes:['a','b'],edges:[],constraints:[{kind:'fixed',id:'a',position:{x:10,y:20}},
    {kind:'fixed',id:'b',position:{x:10,y:20}}]};
  assert.ok((await layeredLayout.layout(problem)).conflicts.some(issue=>issue.includes('重叠')));
  const view=clone(base.views[0]);
  for(const node of view.authoredDisplay.nodeDisplays){delete node.position;delete node.fixed;}
  view.authoredDisplay.nodeDisplays[0].position={x:10,y:20};view.authoredDisplay.nodeDisplays[0].fixed=true;
  view.authoredDisplay.nodeDisplays[2].position={x:10,y:20};
  const result=composePreparedAuthoredSpatial(await prepare(view));
  assert.deepEqual(result.nodePositions.get('node:a:letters'),{x:10,y:20});
  assert.deepEqual(result.nodePositions.get('node:a:people'),{x:10,y:20});
  for(const id of ['node:b:letters','node:b:people'])assert.ok(notOverlapping(result.nodePositions.get(id),{x:10,y:20}));
  // Separate layers may share local XY; authored depth separates their planes.
});

test('hidden cross-layer participants retain their identities without shifting the local hub',async()=>{
  const view=clone(base.views[0]);
  const display=view.authoredDisplay.relationDisplays[0];
  display.branches.find(branch=>branch.role==='recipient').nodeDisplayId='node:b:people';
  const prepared=await prepare(view),shown=composePreparedAuthoredSpatial(prepared);
  const hidden=composePreparedAuthoredSpatial(prepared,{sessionHiddenLayerIds:new Set(['layer:people'])});
  const findHub=result=>result.projection.nodes.find(node=>node.kind==='aggregate'&&node.displayId===display.id);
  const shownHub=findHub(shown),hiddenHub=findHub(hidden);
  assert.deepEqual(hiddenHub.position,shownHub.position);
  assert.deepEqual(hiddenHub.memberRenderIds,shownHub.memberRenderIds);
  assert.equal(hiddenHub.memberRenderIds.length,2);assert.equal(hiddenHub.visibleMemberRenderIds.length,1);
  assert.ok(hiddenHub.memberRenderIds.every(id=>hidden.positions.has(id)));
  // This fixture used to require the mean of letters-local and people-local coordinates.
  // A hidden layer may have an unrelated origin; moving its record must not move this hub.
  const moved=clone(view);
  moved.authoredDisplay.nodeDisplays.find(node=>node.id==='node:b:people').position.x+=10000;
  const displaced=composePreparedAuthoredSpatial(await prepare(moved));
  assert.deepEqual(displaced.positions.get(hiddenHub.renderId),hidden.positions.get(hiddenHub.renderId));
  const local=hidden.positions.get(hiddenHub.visibleMemberRenderIds[0]);
  const point=hidden.positions.get(hiddenHub.renderId);
  assert.ok(Math.hypot(point.x-local.x,point.y-local.y)<=60.001);
  assert.deepEqual(hidden.projection.layers.map(layer=>layer.weightTarget),[1,0]);
  const savedHidden=clone(view);savedHidden.authoredDisplay.layers[1].visible=false;
  const afterReload=composePreparedAuthoredSpatial(await prepare(savedHidden));
  assert.deepEqual(findHub(afterReload).position,shownHub.position);
  const revealed=composePreparedAuthoredSpatial(await prepare(savedHidden),{sessionRevealedLayerIds:new Set(['layer:people'])});
  assert.equal(revealed.projection.edges.length,6);
});

test('roles attached to the same display still have a separate visible hub',async()=>{
  const view=clone(base.views[0]);
  const display=view.authoredDisplay.relationDisplays[0];
  display.branches=display.branches.filter(branch=>branch.role!=='recipient');
  const result=composePreparedAuthoredSpatial(await prepare(view));
  const hub=result.projection.nodes.find(node=>node.kind==='aggregate'&&node.displayId===display.id);
  const endpoint=result.projection.nodes.find(node=>node.nodeDisplayId==='node:a:letters');
  const points=[hub,endpoint].map(node=>result.positions.get(node.renderId));
  assert.ok(Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y)>=44);
  assert.equal(result.graph.edges.filter(edge=>edge.displayId===display.id).length,2);
  assert.deepEqual(points[1],view.authoredDisplay.nodeDisplays[0].position);
});

test('graph and view inputs are snapshots; selection and caller edits do not mutate prepared coordinates',async()=>{
  const view=clone(base.views[0]),graph=snapshot(),before=clone(view);
  const prepared=await prepare(view,graph);
  view.authoredDisplay.nodeDisplays[0].position.x=9999;graph.records.get('person:a').fields.name='其他';
  const result=composePreparedAuthoredSpatial(prepared,{selectedId:'person:a'});
  assert.equal(result.nodePositions.get('node:a:letters').x,before.authoredDisplay.nodeDisplays[0].position.x);
  assert.equal(result.projection.nodes.filter(node=>node.kind==='record'&&node.state==='selected').length,2);
  const first=result.projection.nodes.find(node=>node.kind==='record');
  result.positions.get(first.renderId).x=7777;
  assert.notEqual(composePreparedAuthoredSpatial(prepared).positions.get(first.renderId).x,7777);
});

test('opaque or absent author fields retain the legacy fallback and do not invoke ELK',async()=>{
  const original=layeredLayout.layout;let calls=0;
  layeredLayout.layout=async input=>{calls++;return original(input);};
  try{
    const absent=await prepare({id:'plain',positions:{}});
    const occupied=await prepare(base.views[1]);
    assert.deepEqual(composePreparedAuthoredSpatial(absent),{status:'absent'});
    assert.deepEqual(composePreparedAuthoredSpatial(occupied),{status:'occupied',value:base.views[1].authoredDisplay});
    assert.equal(calls,0);
  }finally{layeredLayout.layout=original;}
});

test('deleted relations remain diagnosed and author displays and source records stay unchanged',async()=>{
  const graph=snapshot(),view=clone(base.views[0]),before=clone(view);
  graph.relations.delete('relation:letter');
  const result=composePreparedAuthoredSpatial(await prepare(view,graph));
  assert.equal(result.projection.edges.length,0);
  assert.equal(result.issues.filter(issue=>issue.kind==='relation-display'&&issue.reason==='relation-missing').length,2);
  assert.deepEqual(view,before);assert.equal(result.projection.nodes.filter(node=>node.kind==='record').length,4);
});

test('arbitrary display IDs and empty author views have safe deterministic layout keys',async()=>{
  const view=clone(base.views[0]);
  for(const node of view.authoredDisplay.nodeDisplays){delete node.position;delete node.fixed;}
  view.authoredDisplay.nodeDisplays.push({id:'__proto__',entityId:'person:a',layerId:'layer:letters'},
    {id:'constructor',entityId:'person:a',layerId:'layer:letters'});
  const result=composePreparedAuthoredSpatial(await prepare(view));
  assert.ok(notOverlapping(result.nodePositions.get('__proto__'),result.nodePositions.get('constructor')));
  assert.notDeepEqual(result.nodePositions.get('__proto__'),result.nodePositions.get('node:a:letters'));
  const empty={id:'empty',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]}};
  const blank=composePreparedAuthoredSpatial(await prepare(empty));
  assert.equal(blank.status,'authored');assert.deepEqual(blank.projection.nodes,[]);assert.deepEqual(blank.projection.layers,[]);
  assert.deepEqual(blank.projection.researchCenter,[0,0,0]);
});

test('Newton 分类阅读 reveals 人物 without distant ELK spikes or foreign-coordinate drift',async()=>{
  const {decodeProject}=await import('../../dist/project-files/src/project-codec.js');
  const {decodeWorkspaceV3}=await import('../../dist/package-io/src/index.js');
  const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const project=await decodeProject(await fs.readFile(file));
  const decoded=await decodeWorkspaceV3(JSON.stringify(project.workspace));
  const view=clone(decoded.views[0]),layer='four-layer:people';
  const compose=async()=>composePreparedAuthoredSpatial(await prepare(view,decoded.editor.snapshot),
    {sessionRevealedLayerIds:new Set([layer])});
  const original=await compose();
  for(const node of view.authoredDisplay.nodeDisplays){
    assert.deepEqual(original.nodePositions.get(node.id),node.position);
    if(node.layerId==='four-layer:works')node.position.x+=10000;
  }
  const moved=await compose();
  const records=new Set(original.projection.nodes.filter(n=>n.kind==='record'&&n.layerId===layer).map(n=>n.renderId));
  const hubs=original.projection.nodes.filter(n=>n.kind==='aggregate'&&n.layerId===layer);
  assert.ok(hubs.some(h=>h.relationId==='rel:optical-critique'));
  for(const hub of hubs){
    const members=hub.memberRenderIds.filter(id=>records.has(id)).map(id=>original.positions.get(id));
    assert.ok(members.length);
    const point=original.positions.get(hub.renderId);
    const localX=members.reduce((sum,p)=>sum+p.x,0)/members.length,localY=members.reduce((sum,p)=>sum+p.y,0)/members.length;
    // With all layers pooled the optical-critique hub was 827 layout units from its local midpoint.
    assert.ok(Math.hypot(point.x-localX,point.y-localY)<=60.001,hub.relationId);
    assert.deepEqual(moved.positions.get(hub.renderId),point,hub.relationId);
  }
});

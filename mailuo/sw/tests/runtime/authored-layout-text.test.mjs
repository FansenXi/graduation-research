import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {layoutAuthoredDisplays} from '../../dist/layout-engine/src/index.js';
import {placeAuthoredHubs} from '../../dist/layout-engine/src/authored-hubs.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/authored-view.js';
import {resolvePresentation} from '../../dist/presentation-engine/src/index.js';
import {parseSpatialConfig} from '../../dist/spatial-engine/src/config.js';
import {authoredLayoutLabels} from '../../dist/spatial-engine/src/authored-layout-labels.js';
import {refineAuthoredLayout} from '../../dist/spatial-engine/src/authored-layout-refinement.js';

const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
const sorted=(map)=>[...map].sort(([a],[b])=>a<b?-1:a>b?1:0);

test('scoring one layer keeps hidden neighbours, remote participants and other trials independent',()=>{
  const layers=['A','B','C'].map(id=>({id,visible:id!=='B',mailuoLayoutMode:'auto'}));
  const config={layers,nodeDisplays:[]},graph={nodes:[],edges:[]};
  const labels={nodes:new Map(),edges:new Map()};
  const raw={nodePositions:new Map(),positionsByRenderId:new Map(),hubMembers:new Map()};
  for(const [i,{id:layerId}] of layers.entries()){
    for(let j=0;j<5;j++){
      const id=layerId+j,renderId='record:'+id,point={x:j%3*98,y:Math.floor(j/3)*104+i*11};
      config.nodeDisplays.push({id,layerId});
      graph.nodes.push({kind:'record',renderId,nodeDisplayId:id,layerId});
      raw.nodePositions.set(id,point);raw.positionsByRenderId.set(renderId,point);
      labels.nodes.set(renderId,{width:33+j*21,height:21});
    }
    const hub='hub:'+layerId,displayId='display:'+layerId;
    const members=[layerId+'0',layerId+'2',layers[(i+1)%layers.length].id+'4'].map(id=>'record:'+id);
    graph.nodes.push({kind:'aggregate',renderId:hub,displayId,layerId,memberRenderIds:members});
    raw.hubMembers.set(hub,members);
    for(const source of members){
      const renderId=hub+'/'+source;
      graph.edges.push({renderId,displayId,relationId:'shared',source,target:hub});
      labels.edges.set(renderId,{width:50,height:14,scope:'branch'});
    }
  }
  placeAuthoredHubs(graph,raw.positionsByRenderId);
  const saved=structuredClone({graph,config,raw,labels});
  for(const unit of [.012,.025])for(const geometryOnly of [false,true]){
    const args=[config,graph,raw,unit,labels],report={attempts:0,acceptedLayers:[],decisions:[]};
    const full=refineAuthoredLayout(...args,{geometryOnly,report});
    assert.equal(new Set(report.decisions.map(d=>d.layerId)).size,layers.length);
    for(const d of report.decisions){
      assert.equal(d.baseline.length,d.candidate.length);
      const neighbour=d.layerId==='A'?4:0;
      assert.deepEqual(d.baseline[neighbour],d.candidate[neighbour],'moving another layer cannot shift a local hub');
    }
    assert.deepEqual(refineAuthoredLayout(...args,{geometryOnly}),full);
    assert.deepEqual({graph,config,raw,labels},saved);
  }
});

test('the same bounded candidate set rejects a geometric improvement that obscures text',async()=>{
  const project=await decodeProject(await readFile(file));
  const decoded=await decodeWorkspaceV3(JSON.stringify(project.workspace));
  const view=structuredClone(decoded.views[0]),config=view.authoredDisplay;
  for(const n of config.nodeDisplays)if(n.layerId==='four-layer:events'){delete n.position;delete n.fixed;}
  assert.equal(config.nodeDisplays.filter(n=>!n.position).length,11);
  assert.equal(config.nodeDisplays.filter(n=>n.position).length,41);
  const graph=projectAuthoredView(view,decoded.editor.snapshot,{sessionRevealedLayerIds:new Set(config.layers.map(l=>l.id))}).projection;
  const original=await layoutAuthoredDisplays(view.id,config,graph),schema=decoded.editor.schema.toJSON();
  const labels=authoredLayoutLabels(view,graph,decoded.editor.snapshot,resolvePresentation(schema,view),schema);
  const unitScale=parseSpatialConfig(view).unitScale,text={attempts:0,acceptedLayers:[],decisions:[]},geometry={attempts:0,acceptedLayers:[],decisions:[]};
  const chosen=refineAuthoredLayout(config,graph,original,unitScale,labels,{report:text});
  refineAuthoredLayout(config,graph,original,unitScale,labels,{geometryOnly:true,report:geometry});
  assert.equal(text.attempts,geometry.attempts);
  assert.deepEqual(text.decisions.map(d=>d.changes),geometry.decisions.map(d=>d.changes));
  const expanded=text.decisions.filter(d=>d.changes.length===11);
  assert.equal(expanded.length,3,'the same layer is considered for horizontal, vertical and proportional expansion');
  assert.ok(expanded.every(d=>d.changes.every(([id])=>!config.nodeDisplays.find(n=>n.id===id).position)),'expansion changes only the free displays');
  const rejection=(text,geometry)=>text.decisions.find((d,i)=>!d.eligible&&geometry.decisions[i].eligible&&d.candidate.some((s,j)=>
    s.lineNodeTextHits>d.baseline[j].lineNodeTextHits||s.nodeEdgeOverlaps>d.baseline[j].nodeEdgeOverlaps||s.ambiguous>d.baseline[j].ambiguous));
  // With hubs placed in their own layer, the default camera may have no candidate that
  // improves geometry. Also test a 10% denser projection with identical candidates.
  const denseText={attempts:0,acceptedLayers:[],decisions:[]},denseGeometry={attempts:0,acceptedLayers:[],decisions:[]};
  refineAuthoredLayout(config,graph,original,unitScale*.9,labels,{report:denseText});
  refineAuthoredLayout(config,graph,original,unitScale*.9,labels,{geometryOnly:true,report:denseGeometry});
  assert.deepEqual(denseText.decisions.map(d=>d.changes),denseGeometry.decisions.map(d=>d.changes));
  assert.ok(rejection(text,geometry)||rejection(denseText,denseGeometry),
    'text protects a candidate with a real text collision or ambiguous attribution');
  for(const n of config.nodeDisplays.filter(n=>n.position))assert.deepEqual(chosen.nodePositions.get(n.id),n.position);

  assert.equal(chosen.labelPlacements.size,config.nodeDisplays.length);
  assert.equal(chosen.edgeLabelPlacements.size,labels.edges.size);
  for(const placement of chosen.labelPlacements.values())assert.ok(['above','below','left','right'].includes(placement.side));
  for(const placement of chosen.edgeLabelPlacements.values())assert.ok(placement.t>=0&&placement.t<=1);

  const reversed=structuredClone(config);
  reversed.nodeDisplays.reverse();reversed.layers.reverse();reversed.relationDisplays.reverse();
  const reversedOriginal=await layoutAuthoredDisplays(view.id,reversed,graph);
  const reversedLabels=authoredLayoutLabels(view,graph,decoded.editor.snapshot,resolvePresentation(schema,view),schema);
  const reversedChosen=refineAuthoredLayout(reversed,graph,reversedOriginal,unitScale,reversedLabels);
  assert.deepEqual(sorted(reversedChosen.nodePositions),sorted(chosen.nodePositions));
  assert.deepEqual(sorted(reversedChosen.labelPlacements),sorted(chosen.labelPlacements));
  assert.deepEqual(sorted(reversedChosen.edgeLabelPlacements),sorted(chosen.edgeLabelPlacements));

  const again=refineAuthoredLayout(config,graph,original,unitScale,labels);
  assert.deepEqual(again,chosen,'early rejection must match scoring every reference for every move');
  assert.deepEqual(refineAuthoredLayout(config,graph,original,unitScale*.9,labels),
    refineAuthoredLayout(config,graph,original,unitScale*.9,labels,{report:{attempts:0,acceptedLayers:[],decisions:[]}}));
});

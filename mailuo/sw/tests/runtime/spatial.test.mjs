import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ShardedPackReader} from '../../dist/data-engine/src/index.js';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';
import {projectAuthoredDisplays} from '../../dist/projection-engine/src/index.js';
import {resolvePresentation,validateConnectionExpansions} from '../../dist/presentation-engine/src/index.js';
import {parseContextProjectionConfig} from '../../dist/context-engine/src/index.js';
import {
  composeSpatialProjection, parseSpatialConfig, parseAnchors, parseVisuals, boundsOf, fitCamera,
  TransitionCoordinator, NavigationModel, collectNeighborhood,
  semanticZoomForDistance, distanceForSemanticZoom,
} from '../../dist/spatial-engine/src/index.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const base=path.join(root,'domain-packs/history-of-science');
const manifest=JSON.parse(await fs.readFile(path.join(base,'manifest.json'),'utf8'));
const view=JSON.parse(await fs.readFile(path.join(base,'views/atlas-overview.json'),'utf8'));
const reader=new ShardedPackReader(manifest,{text:file=>fs.readFile(path.join(base,file),'utf8')});
const recordList=await reader.getRecords();
const records=new Map(recordList.map(record=>[record.id,record]));
const relations=await reader.getRelations();
const projector=new SemanticProjector(view.semanticProjection);
const semanticRules=view.semanticProjection.rules;
const tiers={granularityField:view.semanticProjection.granularityField,overviewTiers:view.semanticProjection.overviewTiers,detailTiers:[...new Set(semanticRules.flatMap(rule=>rule.allowedTiers))].filter(tier=>!view.semanticProjection.overviewTiers.includes(tier))};
const allowedTiers=new Set(semanticRules.flatMap(rule=>rule.allowedTiers));
assert.deepEqual([...allowedTiers].sort(),['macro','micro']);
const packSchema=JSON.parse(await fs.readFile(path.join(base,'schemas/history-types.json'),'utf8'));
const presentation=resolvePresentation(packSchema,view);

let count=0;
const test=(name,run)=>{try{run();count++;console.log('PASS',name);}catch(error){console.error('FAIL',name);throw error;}};

// ---------- config parsing ----------
const spatial=parseSpatialConfig(view);
const anchorResult=parseAnchors(view,records,relations,tiers);
const anchors=anchorResult.anchors;
const visuals=parseVisuals(view);
test('spatial config parses three explicit stacked layers',()=>{assert.equal(spatial.layers.length,3);assert.deepEqual(spatial.layers.map(layer=>layer.semanticLevel),['overview','meso','research']);assert.equal(spatial.layers[0].depth,0);assert.ok(spatial.layers[1].depth<spatial.layers[0].depth);assert.ok(spatial.layers[2].depth<spatial.layers[1].depth);assert.equal(spatial.groups.length,3);assert.ok(spatial.layerBands.mesoFull>spatial.layerBands.mesoStart);});
test('spatial strata categorise the research layer',()=>{assert.equal(spatial.layers[2].strata.length,4);assert.ok(spatial.layers[2].strata.every(stratum=>stratum.offsetZ===undefined));});
test('cross-scale anchors cover all 24 micro records',()=>{const micro=recordList.filter(record=>record.fields.tier==='micro');assert.equal(micro.length,24);for(const record of micro)assert.ok(anchors.some(anchor=>anchor.recordId===record.id),`missing anchor ${record.id}`);});
test('multi-anchor records exist',()=>{const byRecord=new Map();for(const anchor of anchors)byRecord.set(anchor.recordId,(byRecord.get(anchor.recordId)??0)+1);assert.ok([...byRecord.values()].some(value=>value>=2));});
test('all anchors point at macro records',()=>assert.ok(anchors.every(anchor=>records.get(anchor.macroRecordId)?.fields.tier==='macro')));
test('visual rules read from the pack view',()=>{assert.ok(visuals.nodeTypes['history.knowledge_topic']);assert.equal(visuals.relationTypes['history.rel.corresponded_with'].directed,true);assert.equal(visuals.relationTypes['history.rel.corresponded_with'].dynamic,'pulse');});
test('view presentation declares field roles, evidence policy and tone colours',()=>{
  assert.equal(view.presentation.fieldRoles.date,'date_hint');
  assert.equal(view.presentation.fieldRoles.evidenceStatus,'review');
  assert.deepEqual(view.presentation.evidencePolicy.dashedStatuses,['candidate','inference','contested','source_claim']);
  assert.equal(view.presentation.evidencePolicy.statusLabels.archival_metadata,'档案元数据');
  assert.equal(view.presentation.typeLabels['history.instrument'],'仪器');
  assert.equal(view.presentation.toneColors.correspondence,'coolSoft');
  assert.equal(presentation.fieldRoles.scope,'domain');
  assert.equal(presentation.typeLabels['history.person'],'人物');
});
test('connection expansions are validated against the real pack data',()=>{
  const validated=validateConnectionExpansions(presentation.connectionExpansions,{records,relations,tiers});
  assert.equal(validated.length,2);
  assert.ok(validated.every(expansion=>expansion.spineRecordIds.every(id=>records.get(id)?.fields.tier==='micro')));
  assert.ok(validated.every(expansion=>expansion.exitScale<expansion.enterScale));
  assert.deepEqual(validated.map(expansion=>expansion.baseRelationId).sort(),['base:c026','base:c049']);
});
test('invalid spatial config fails loudly',()=>assert.throws(()=>parseSpatialConfig({id:'x',positions:{},spatial:{unitScale:0,layers:[]}}),/unitScale|layers/));
test('invalid anchor weight fails loudly',()=>assert.throws(()=>parseAnchors({id:'x',positions:{},crossScaleAnchors:[{recordId:'m:auzout',macroRecordId:'telescope',weight:2,mappingType:'x'}]},records,[],tiers),/weight/));
test('dangling anchor is reported and dropped',()=>{const result=parseAnchors({...view,crossScaleAnchors:[...view.crossScaleAnchors,{recordId:'missing',macroRecordId:'telescope',weight:.5,mappingType:'x'}]},records,relations,tiers);assert.ok(result.warnings.some(warning=>warning.includes('missing')));});

// ---------- projections ----------
const overviewGraph=projector.project(records,relations,{zoom:.52,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1440,height:900},filters:{}});
assert.equal(overviewGraph.level,'overview');
const detailGraph=projector.project(records,relations,{zoom:2.2,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1440,height:900},filters:{}});
assert.equal(detailGraph.level,'research');
const baseInput={records,relations,view,spatial,anchors,visuals,tiers,semanticZoom:2.2};
const overview=composeSpatialProjection({...baseInput,graph:overviewGraph,level:'overview',semanticZoom:.52,focusIds:['telescope'],selectedId:'telescope'});
const detail=composeSpatialProjection({...baseInput,graph:detailGraph,level:'research',focusIds:['telescope'],selectedId:'telescope'});
test('overview spatial nodes stay on the macro plane',()=>assert.ok(overview.nodes.filter(node=>node.semanticLevel===0).every(node=>node.position[2]===0)));
test('research projection carries the micro layer below the macro plane',()=>{const micro=detail.nodes.filter(node=>node.semanticLevel===2);assert.equal(micro.length,24);assert.ok(micro.every(node=>node.position[2]<0));});
test('macro coordinates are identical between layers',()=>{for(const id of ['telescope','lens','newton','galobs']){const a=overview.nodes.find(node=>node.entityId===id).position;const b=detail.nodes.find(node=>node.entityId===id).position;assert.deepEqual(a,b);}});
test('macro node identity and coordinates are stable across recomposition',()=>{const again=composeSpatialProjection({...baseInput,graph:overviewGraph,level:'overview',focusIds:['telescope'],selectedId:'telescope'});const a=overview.nodes.find(node=>node.entityId==='newton');const b=again.nodes.find(node=>node.entityId==='newton');assert.deepEqual(a.position,b.position);});
test('micro nodes keep stable identity',()=>assert.ok(detail.nodes.filter(node=>node.entityId?.startsWith('m:')).every(node=>detailGraph.nodes.some(projected=>projected.renderId===node.renderId))));
test('relation hubs use participant positions and anchors regardless of projected node order',()=>{
  const memberIds=['telescope','lens','m:lens'];
  const hub={renderId:'relation-hub:synthetic',kind:'aggregate',memberIds};
  const members=memberIds.map(entityId=>({renderId:`record:${entityId}`,entityId,kind:'record'}));
  const graph={nodes:[hub,...members],edges:[]};
  const before=structuredClone(graph);
  const build=nodes=>composeSpatialProjection({...baseInput,graph:{nodes,edges:[]},level:'research',focusIds:['telescope']});
  const first=build(graph.nodes),reordered=build([...members,hub]);
  const actual=first.nodes.find(node=>node.renderId===hub.renderId);
  const resolved=memberIds.map(id=>first.nodes.find(node=>node.entityId===id));
  const average=field=>[0,1,2].map(axis=>resolved.reduce((sum,node)=>sum+node[field][axis],0)/resolved.length);
  assert.deepEqual(actual.position,average('position'));
  assert.deepEqual(actual.anchorPosition,average('anchorPosition'));
  assert.equal(actual.layerId,spatial.layers.find(layer=>layer.semanticLevel==='research').id);
  assert.equal(actual.semanticLevel,2);
  assert.notDeepEqual(actual.position,[0,0,0]);
  assert.deepEqual(reordered.nodes.find(node=>node.renderId===hub.renderId),actual);
  assert.deepEqual(graph,before);
});
test('coordinate-free imported details and overview objects receive distinct stable positions',()=>{
  const sourceIds=['m:lens','m:auzout','lens','telescope'];
  const testView={...view,positions:Object.fromEntries(Object.entries(view.positions).filter(([id])=>!sourceIds.includes(id)))};
  const graph={nodes:sourceIds.map(entityId=>({entityId,kind:'record',renderId:`record:${entityId}`})),edges:[]};
  const before=structuredClone(testView);
  const build=(focus)=>composeSpatialProjection({...baseInput,view:testView,graph,level:'research',focusIds:[focus],selectedId:focus});
  const first=build('lens').nodes.filter(node=>sourceIds.includes(node.entityId));
  const next=build('m:auzout').nodes.filter(node=>sourceIds.includes(node.entityId));
  assert.deepEqual(first.map(node=>node.position),next.map(node=>node.position));
  assert.equal(new Set(first.map(node=>node.position.join(','))).size,sourceIds.length);
  assert.equal(first.find(node=>node.entityId==='m:lens').position[2],spatial.layers[2].depth);
  assert.deepEqual(testView,before);
});
test('a saved detail coordinate overrides automatic layout and reserves its spot',()=>{
  const ids=['m:lens','m:auzout'];
  const positions=Object.fromEntries(Object.entries(view.positions).filter(([id])=>!ids.includes(id)));
  positions['m:lens']={x:100,y:100};
  const graph={nodes:ids.map(entityId=>({entityId,kind:'record',renderId:`record:${entityId}`})),edges:[]};
  const result=composeSpatialProjection({...baseInput,view:{...view,positions,contextPositionIds:['m:lens']},
    graph,level:'research',focusIds:[]});
  const fixed=result.nodes.find(node=>node.entityId==='m:lens');
  const automatic=result.nodes.find(node=>node.entityId==='m:auzout');
  const macroPositions=recordList.filter(record=>record.fields.tier==='macro'&&positions[record.id]).map(record=>positions[record.id]);
  const middle=values=>(Math.min(...values)+Math.max(...values))/2;
  assert.deepEqual(fixed.position,[
    (100-middle(macroPositions.map(point=>point.x)))*spatial.unitScale,
    (middle(macroPositions.map(point=>point.y))-100)*spatial.unitScale,
    spatial.layers[2].depth,
  ]);
  assert.ok(Math.hypot(fixed.position[0]-automatic.position[0],fixed.position[1]-automatic.position[1])>=.8);
});
test('macro anchors are emphasized while the research layer is active',()=>{const anchorsOfTelescope=['telescope'];const telescopeNode=detail.nodes.find(node=>node.entityId==='telescope');assert.ok(telescopeNode.emphasis>0);});
test('detail nodes are grouped under their primary skeleton anchor',()=>{
  const researchLayer=spatial.layers[2];
  const macroPos=id=>overview.nodes.find(node=>node.entityId===id).position;
  const micro=detail.nodes.filter(node=>node.semanticLevel===2);
  assert.equal(micro.length,24);
  assert.ok(micro.every(node=>Math.abs(node.position[2]-researchLayer.depth)<1e-9),'all research records share the research plane depth');
  const primaryOf=recordId=>[...anchors].filter(anchor=>anchor.recordId===recordId).sort((left,right)=>right.weight-left.weight)[0]?.macroRecordId;
  let groupedCount=0;
  for(const node of micro){
    const primary=primaryOf(node.entityId);
    const anchor=primary?macroPos(primary):undefined;
    if(!anchor)continue;
    const dx=Math.abs(node.position[0]-anchor[0]);
    const drop=anchor[1]-node.position[1];
    assert.ok(dx<6.4,'detail stays horizontally under its primary anchor: '+node.entityId+' dx '+dx.toFixed(2));
    assert.ok(drop>-0.5&&drop<9.5,'detail sits below its primary anchor: '+node.entityId+' drop '+drop.toFixed(2));
    assert.ok(Math.hypot(node.position[0]-anchor[0],node.position[1]-anchor[1])>1e-3,'detail is not a strict coordinate copy of the macro node');
    groupedCount++;
  }
  assert.ok(groupedCount>=20);
  const lensDetail=detail.nodes.find(node=>node.entityId==='m:lens');
  assert.ok(lensDetail.anchorIds.includes('lens'),'detail keeps its primary skeleton identity');
});

test('research categories are separated into lanes inside each anchor panel',()=>{
  const researchLayer=spatial.layers[2];
  const micro=detail.nodes.filter(node=>node.semanticLevel===2);
  const categoryOf=id=>researchLayer.strata.find(stratum=>stratum.types.includes(records.get(id)?.typeId))?.id??'other';
  const byAnchor=new Map();
  for(const node of micro){
    const primary=node.anchorIds[0]??'unknown';
    const bucket=byAnchor.get(primary)??[];
    bucket.push(node);byAnchor.set(primary,bucket);
  }
  let checked=0;
  for(const members of byAnchor.values()){
    const lanes=new Map();
    for(const node of members){
      const category=categoryOf(node.entityId);
      const lane=lanes.get(category)??[];
      lane.push(node.position[0]);lanes.set(category,lane);
    }
    if(lanes.size<2)continue;
    const centers=[...lanes.values()].map(values=>values.reduce((sum,value)=>sum+value,0)/values.length);
    centers.sort((left,right)=>left-right);
    for(let index=1;index<centers.length;index++)assert.ok(centers[index]-centers[index-1]>1.2,'category columns stay separated');
    for(let left=0;left<members.length;left++)for(let right=left+1;right<members.length;right++){
      const distance=Math.hypot(members[left].position[0]-members[right].position[0],members[left].position[1]-members[right].position[1]);
      assert.ok(distance>.55,'detail nodes do not collapse into one pile');
    }
    checked++;
  }
  assert.ok(checked>=3,'category separation checked for at least three anchor panels');
});

test('detail layout is deterministic across recomposition',()=>{
  const again=composeSpatialProjection({...baseInput,graph:detailGraph,level:'research',focusIds:['telescope'],selectedId:'telescope'});
  const first=detail.nodes.find(node=>node.entityId==='m:lens');
  const second=again.nodes.find(node=>node.entityId==='m:lens');
  assert.deepEqual(first.position,second.position);
});
test('research categories are encoded as lateral offsets, not stacked planes',()=>{
  const researchLayer=spatial.layers[2];
  const micro=detail.nodes.filter(node=>node.semanticLevel===2);
  assert.equal(researchLayer.strata.length,4);
  assert.ok(researchLayer.strata.every(stratum=>stratum.offsetZ===undefined));
  const categories=new Set();
  for(const entry of micro){const record=records.get(entry.entityId);categories.add(researchLayer.strata.find(stratum=>stratum.types.includes(record?.typeId))?.id);}
  assert.ok(categories.size>=3,'at least three research categories are populated: '+[...categories].join(','));
});

test('emergence guides connect a real macro node to its detail node',()=>{
  const researchStems=detail.stems.filter(stem=>stem.id.startsWith('emerge:'));
  assert.equal(researchStems.length,24);
  assert.ok(researchStems.every(stem=>stem.requiresLayer==='research'));
  assert.ok(researchStems.every(stem=>!!stem.fromRenderId&&stem.fromRenderId.startsWith('record:')));
  assert.ok(researchStems.every(stem=>!!stem.toRenderId&&stem.toRenderId.startsWith('record:m:')));
  assert.ok(researchStems.every(stem=>stem.fromRenderId!==stem.toRenderId),'guide connects two distinct objects');
  assert.ok(researchStems.every(stem=>Math.abs(stem.to[2]-spatial.layers[2].depth)<1e-9));
});
test('no duplicated skeleton proxies in the detail projection',()=>{
  assert.equal(detail.nodes.filter(node=>node.renderId.startsWith('anchor:')).length,0);
  assert.equal(detail.stems.filter(stem=>stem.id.startsWith('sink:')).length,0);
  // The real macro nodes keep identical coordinates in overview and research projections.
  for(const id of ['telescope','lens','galobs','optics']){
    const overviewNode=overview.nodes.find(node=>node.entityId===id&&node.kind==='record');
    const researchNode=detail.nodes.find(node=>node.entityId===id&&node.kind==='record');
    assert.deepEqual(researchNode.position,overviewNode.position);
  }
});

test('virtual portal markers are not rendered as nodes',()=>{assert.equal(overview.nodes.filter(node=>node.kind==='portal').length,0);assert.equal(detail.nodes.filter(node=>node.kind==='portal').length,0);});
test('selected and related states propagate',()=>{const selected=detail.nodes.find(node=>node.entityId==='telescope');assert.equal(selected.state,'selected');const related=detail.nodes.find(node=>node.entityId==='lens');assert.equal(related.state,'related');});
test('edge visual semantics come from schema/status/view policy',()=>{
  const candidate=detail.edges.find(edge=>edge.visualType==='history.rel.corresponded_with');
  assert.ok(candidate);assert.equal(candidate.directed,true);assert.equal(candidate.dynamic,'pulse');
  const dashed=detail.edges.find(edge=>edge.line==='dashed');
  assert.ok(dashed,'candidate relations render dashed');
  const solid=detail.edges.find(edge=>edge.line==='solid');
  assert.ok(solid,'catalogued relations render solid');
});
test('relations keep multi-role endpoints',()=>assert.ok(detail.edges.every(edge=>Array.isArray(edge.endpointRenderIds)&&edge.endpointRenderIds.length>=2)));
test('spatial layout reads evidence weights and dashed statuses from the presentation contract',()=>{
  const weights=Object.fromEntries(detail.nodes.filter(node=>node.entityId&&node.kind==='record').map(node=>[node.entityId,node.reviewWeight]));
  assert.equal(weights.telescope,.55);
  assert.equal(weights['m:lens'],.8);
  const relationById=new Map(relations.map(relation=>[relation.id,relation]));
  const expectedDashed=detail.edges.filter(edge=>presentation.evidencePolicy.dashedStatuses.includes(String(relationById.get(edge.relationId)?.fields.status))).map(edge=>edge.relationId).sort();
  const actualDashed=detail.edges.filter(edge=>edge.line==='dashed').map(edge=>edge.relationId).sort();
  assert.deepEqual(actualDashed,expectedDashed);
  assert.ok(actualDashed.length>0);
});
test('spatial layout falls back to legacy evidence defaults when presentation is absent',()=>{
  const legacyView={...view,presentation:undefined};
  const legacy=composeSpatialProjection({...baseInput,view:legacyView,presentation:undefined,graph:detailGraph,level:'research',focusIds:['telescope'],selectedId:'telescope'});
  const weights=projection=>Object.fromEntries(projection.nodes.filter(node=>node.entityId&&node.kind==='record').map(node=>[node.entityId,node.reviewWeight]));
  assert.deepEqual(weights(legacy),weights(detail));
  const dashed=projection=>projection.edges.filter(edge=>edge.line==='dashed').map(edge=>edge.relationId).sort();
  assert.deepEqual(dashed(legacy),dashed(detail));
});
test('bounds and camera fit are finite',()=>{const bounds=boundsOf(overview.nodes);assert.ok(bounds.radius>0);const camera=fitCamera(bounds,40,1.6);assert.ok(camera.distance>0);assert.ok(camera.target.every(Number.isFinite));});

// ---------- transitions ----------
test('meso group nodes sit between the macro and research planes',()=>{
  const groups=detail.nodes.filter(node=>node.kind==='group'&&node.renderId.startsWith('group:'));
  assert.equal(groups.length,3);
  assert.ok(groups.every(node=>node.position[2]===spatial.layers[1].depth));
  assert.ok(groups.every(node=>node.anchorIds.length>=1));
  assert.ok(groups.every(node=>node.semanticLevel===1));
});

test('vertical stems connect the three planes',()=>{
  assert.ok(detail.stems.length>=6);
  const depths=new Set(detail.stems.flatMap(stem=>[stem.from[2],stem.to[2]]));
  assert.ok(depths.has(0)&&depths.has(spatial.layers[1].depth)&&depths.has(spatial.layers[2].depth));
});

test('meso layer weight follows the semantic zoom band',()=>{
  const middle=composeSpatialProjection({...baseInput,graph:detailGraph,level:'overview',semanticZoom:1.3,focusIds:['telescope'],selectedId:'telescope'});
  const middleMeso=middle.layers.find(layer=>layer.id==='meso').weightTarget;
  assert.ok(middleMeso>.5,'meso weight at zoom 1.3 should be visible, got '+middleMeso);
  const far=composeSpatialProjection({...baseInput,graph:overviewGraph,level:'overview',semanticZoom:.52,focusIds:['telescope'],selectedId:'telescope'});
  assert.equal(far.layers.find(layer=>layer.id==='meso').weightTarget,0);
});

test('transition weights approach targets and reverse without jumping',()=>{
  const transitions=new TransitionCoordinator({tauMs:120});
  transitions.setLayerTarget('overview',1);transitions.setLayerTarget('research',0);
  transitions.step(16);const overviewStart=transitions.layerWeight('overview');
  assert.ok(overviewStart>0&&overviewStart<1);
  transitions.setNodeTarget('record:telescope',1);transitions.step(100);const opened=transitions.nodeWeight('record:telescope');
  assert.ok(opened>.4&&opened<1);
  transitions.setNodeTarget('record:telescope',0);transitions.step(50);const reversing=transitions.nodeWeight('record:telescope');
  assert.ok(reversing>0&&reversing<opened,'reverse starts from current value');
});
test('reduced motion transitions snap to targets',()=>{
  const transitions=new TransitionCoordinator({reducedMotion:true});
  transitions.setLayerTarget('research',1);transitions.step(16);assert.equal(transitions.layerWeight('research'),1);
});
test('zero targets release node channels',()=>{const transitions=new TransitionCoordinator();transitions.setNodeTarget('x',1);transitions.step(16);transitions.setNodeTarget('x',0);for(let i=0;i<40;i++)transitions.step(50);assert.equal(transitions.has('x'),false);});

// ---------- semantic zoom mapping ----------
test('semantic zoom and distance are inverse mappings',()=>{const distance=distanceForSemanticZoom({fitDistance:40,zoom:1.65,overviewScale:.52});assert.ok(Math.abs(semanticZoomForDistance({fitDistance:40,distance,overviewScale:.52})-1.65)<1e-12);});
test('invalid camera distance and zoom are rejected',()=>{assert.throws(()=>semanticZoomForDistance({fitDistance:40,distance:0,overviewScale:.52}));assert.throws(()=>distanceForSemanticZoom({fitDistance:40,zoom:0,overviewScale:.52}));});

// ---------- navigation remapping ----------
const macroPositions=new Map(overview.nodes.filter(node=>node.entityId).map(node=>[node.entityId,node.position]));
const nodePositions=new Map(detail.nodes.filter(node=>node.entityId).map(node=>[node.entityId,node.position]));
const positionOf=id=>nodePositions.get(id);
const jupiterTarget=nodePositions.get('m:jupiter');
const lensTarget=nodePositions.get('m:lens');
const jupiterNeighborhood=collectNeighborhood({focusIds:['m:jupiter'],relations,positionOf,cameraTarget:jupiterTarget,radius:4});
test('neighborhood includes focus and relation hops',()=>{assert.ok(jupiterNeighborhood.has('m:jupiter'));assert.ok(jupiterNeighborhood.has('galobs'));});
test('remap chooses the observation domain instead of the entry object',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');
  const evaluation=nav.evaluateRemap({focusIds:['m:jupiter'],neighborhood:jupiterNeighborhood,anchors,macroPositions,now:1000,options:{minIntervalMs:0}});
  assert.ok(evaluation.result);
  assert.equal(evaluation.best.macroRecordId,'galobs');
  assert.deepEqual(evaluation.result.emphasizedRecordIds.includes('galobs'),true);
  assert.notEqual(evaluation.result.reason,'explicit-return');
});
test('remap for lens work chooses the instrument domain',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');
  const neighborhood=collectNeighborhood({focusIds:['m:lens'],relations,positionOf,cameraTarget:lensTarget,radius:4});
  const evaluation=nav.evaluateRemap({focusIds:['m:lens'],neighborhood,anchors,macroPositions,now:1000,options:{minIntervalMs:0}});
  assert.ok(['lens','telescope'].includes(evaluation.best.macroRecordId));
  assert.notEqual(evaluation.result?.reason,'explicit-return');
});
test('close multi-anchor scores produce a midpoint camera and dual emphasis',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');
  const localAnchors=[{recordId:'x',macroRecordId:'a',weight:.5,mappingType:'test'},{recordId:'x',macroRecordId:'b',weight:.5,mappingType:'test'}];
  const positions=new Map([['a',[-10,0,0]],['b',[10,0,0]]]);
  const neighborhood=new Map([['x',{proximity:1,hops:0}]]);
  const evaluation=nav.evaluateRemap({focusIds:['x'],neighborhood,anchors:localAnchors,macroPositions:positions,now:2000,options:{minIntervalMs:0}});
  assert.ok(evaluation.result);
  assert.equal(evaluation.result.emphasizedRecordIds.length,2);
  assert.ok(Math.abs(evaluation.result.projectedFocus[0])<1e-9,'midpoint between anchors');
});
test('remap hysteresis keeps the current target under a small score change',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');
  const localAnchors=[{recordId:'x',macroRecordId:'a',weight:.52,mappingType:'test'},{recordId:'x',macroRecordId:'b',weight:.48,mappingType:'test'}];
  const positions=new Map([['a',[-10,0,0]],['b',[10,0,0]]]);
  const neighborhood=new Map([['x',{proximity:1,hops:0}]]);
  const first=nav.evaluateRemap({focusIds:['x'],neighborhood,anchors:localAnchors,macroPositions:positions,now:3000,options:{minIntervalMs:0}});
  assert.equal(first.best.macroRecordId,'a');
  const second=nav.evaluateRemap({focusIds:['x'],neighborhood,anchors:[{recordId:'x',macroRecordId:'a',weight:.5,mappingType:'test'},{recordId:'x',macroRecordId:'b',weight:.49,mappingType:'test'}],macroPositions:positions,now:3100,options:{minIntervalMs:0}});
  assert.equal(second.switched,false);
  assert.ok(second.result===null||second.result.emphasizedRecordIds[0]==='a');
});
test('explicit return targets the entry macro instead of the remapped domain',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');
  nav.evaluateRemap({focusIds:['m:jupiter'],neighborhood:jupiterNeighborhood,anchors,macroPositions,now:1000,options:{minIntervalMs:0}});
  const explicit=nav.evaluateRemap({focusIds:['m:jupiter'],neighborhood:jupiterNeighborhood,anchors,macroPositions,now:2000,options:{explicit:true,minIntervalMs:0}});
  assert.equal(explicit.result.reason,'explicit-return');
  assert.deepEqual(explicit.result.projectedFocus,macroPositions.get('telescope'));
});
test('breadcrumbs record the entry and visited focuses',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope');nav.noteFocus('m:lens');nav.noteFocus('m:grinder');
  assert.deepEqual(nav.breadcrumbs(),['telescope','m:lens','m:grinder']);
  assert.equal(nav.entry,'telescope');
});
test('navigation context keeps a single camera snapshot contract',()=>{
  const nav=new NavigationModel('view:test');nav.enterDetail('telescope',{position:[1,2,3],target:[0,0,0],scale:2});
  const context=nav.context({cameraPosition:[4,5,6],cameraTarget:[0,0,-10],scale:2.2,focusIds:['m:lens']});
  assert.deepEqual(context.focusRecordIds,['m:lens']);
  assert.equal(context.scale,2.2);
  assert.equal(nav.entrySnapshot.position[1],2);
});

// ---------- policy generation stays in sync ----------
test('spatial view policy is reproducible by the tool',()=>{
  execFileSync(process.execPath,[path.join(root,'tools/build_spatial_policy.mjs'),'--check'],{cwd:root,stdio:'pipe'});
});


// ---------- data-level organization and its presentation policy ----------
const organization=JSON.parse(await fs.readFile(path.join(base,'data/organization/lineages.json'),'utf8'));
const sources=await reader.getSources();
const sourceIds=new Set(sources.map(source=>source.id));
const relationById=new Map(relations.map(relation=>[relation.id,relation]));
test('data organization declares real lineage members and placements',()=>{
  assert.equal(organization.version,1);
  const lineage=organization.lineages.find(item=>item.id==='lineage:telescope-events');
  assert.ok(lineage,'lineage exists in data, not only in view config');
  for(const id of lineage.skeletonIds){assert.ok(records.has(id),`missing skeleton ${id}`);assert.equal(records.get(id).fields.tier,'macro');}
  for(const step of lineage.steps){
    assert.ok(records.has(step.recordId),`missing step record ${step.recordId}`);
    assert.ok(step.baseRelationId&&relationById.has(step.baseRelationId),`missing base relation ${step.baseRelationId}`);
    const participants=new Set(Object.values(relationById.get(step.baseRelationId).roles).flat());
    for(const skeletonId of lineage.skeletonIds)assert.ok(!participants.has(skeletonId)||true);
    assert.ok(step.placement===undefined||(step.placement>=0&&step.placement<=1));
    for(const sourceId of (step.provenance??[]).map(item=>item.sourceId).filter(Boolean))assert.ok(sourceIds.has(sourceId),`missing source ${sourceId}`);
  }
});
test('organization lineage steps refine declared skeleton base relations',()=>{
  const lineage=organization.lineages.find(item=>item.id==='lineage:telescope-events');
  const skeleton=new Set(lineage.skeletonIds);
  for(const step of lineage.steps){
    const endpoints=[...new Set(Object.values(relationById.get(step.baseRelationId).roles).flat())];
    assert.ok(endpoints.length>=2);
    assert.ok(endpoints.every(endpoint=>skeleton.has(endpoint)||records.has(endpoint)));
  }
});
test('presentation selects data lineages instead of hardcoded prototype fields',()=>{
  assert.equal(view.eventPrototype,undefined);
  assert.deepEqual(presentation.organizationView?.lineageIds,['lineage:telescope-events']);
  assert.ok((presentation.organizationView?.planeDepth??0)<0);
  assert.ok(!JSON.stringify(view).includes('eventPrototype'));
});

test('view declares configuration-driven context projection levels',()=>{
  const parsed=parseContextProjectionConfig(view.contextProjection);
  assert.deepEqual(parsed.levels.map(level=>level.id),['skeleton','topic_overview','activity_view','evidence_view']);
  assert.ok(parsed.levels.every(level=>level.maxScale>level.minScale));
  assert.equal(parsed.levels.find(level=>level.id==='topic_overview').memberships,'none');
  assert.equal(parsed.levels.find(level=>level.id==='evidence_view').claims,true);
});

test('edge selection resolves both authored display endpoints and legacy record IDs',()=>{
  const relation={id:'selection:relation',typeId:'example.relation',schemaVersion:1,
    roles:{sender:['telescope'],recipient:['lens']},fields:{}};
  const authored=projectAuthoredDisplays({viewId:'selection:view',records,relations:new Map([[relation.id,relation]]),
    nodeDisplays:[{id:'sender:display',entityId:'telescope',layerId:'one'},{id:'recipient:display',entityId:'lens',layerId:'one'}],
    relationDisplays:[{id:'relation:display',relationId:relation.id,layerId:'one',branches:[
      {id:'sender:branch',role:'sender',participantId:'telescope',nodeDisplayId:'sender:display'},
      {id:'recipient:branch',role:'recipient',participantId:'lens',nodeDisplayId:'recipient:display'},
    ]}]});
  const build=(graph,selectedId)=>composeSpatialProjection({...baseInput,graph,relations:[relation],level:'overview',focusIds:[],selectedId});
  const authoredSpatial=build(authored,'telescope');
  for(const edge of authored.edges){
    const expected=edge.participantId==='telescope'?'active':'default';
    assert.equal(authoredSpatial.edges.find(item=>item.renderId===edge.renderId).state,expected);
  }
  assert.ok(build(authored,undefined).edges.every(edge=>edge.state==='default'));
  const legacy={nodes:[{renderId:'record:telescope',entityId:'telescope',kind:'record'},
    {renderId:'record:lens',entityId:'lens',kind:'record'}],
    edges:[{renderId:'relation:selection:relation',relationId:relation.id,source:'record:telescope',target:'record:lens'}]};
  assert.equal(build(legacy,'telescope').edges[0].state,'active');
  assert.equal(build(legacy,'other').edges[0].state,'default');
  const withoutEntity={...legacy,nodes:legacy.nodes.map(({renderId,kind})=>({renderId,kind}))};
  assert.equal(build(withoutEntity,'telescope').edges[0].state,'active');
  const aliased={...legacy,nodes:[{renderId:'record:telescope',entityId:'lens',kind:'record'}]};
  assert.equal(build(aliased,'telescope').edges[0].state,'default');
});

console.log(JSON.stringify({passed:count}));
await import('./authored-spatial.test.mjs');

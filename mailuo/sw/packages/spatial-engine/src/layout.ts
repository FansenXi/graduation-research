import type {GraphProjection, ID, ProjectedEdge, RecordEntity, RelationEntity, ViewDefinition} from '../../core-model/src/index.js';
import {isDashedRelationStatus, presentationForView, resolveDateNumber, resolveReviewWeight} from '../../presentation-engine/src/index.js';
import {IncrementalLayout} from '../../layout-engine/src/index.js';
import type {Bounds3, CrossScaleAnchor, EdgeDynamic, EdgeLine, NodeState, SemanticTiers, SpatialBuildInput, SpatialConfig, SpatialEdge, SpatialLayer, SpatialNode, SpatialProjection, SpatialStem, SpatialStrata, SpatialVisuals, Vec3} from './types.js';

interface TwoD {x:number;y:number;}
const centerOf=(points:TwoD[]):TwoD=>{
  if(!points.length)return {x:0,y:0};
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const point of points){minX=Math.min(minX,point.x);minY=Math.min(minY,point.y);maxX=Math.max(maxX,point.x);maxY=Math.max(maxY,point.y);}
  return {x:(minX+maxX)/2,y:(minY+maxY)/2};
};
const centroidOf=(points:Vec3[]):Vec3=>{
  if(!points.length)return [0,0,0];
  let x=0,y=0,z=0;
  for(const point of points){x+=point[0];y+=point[1];z+=point[2];}
  return [x/points.length,y/points.length,z/points.length];
};
const round=(value:number)=>Number.isFinite(value)?value:0;

/** Compose the renderer-facing SpatialProjection from the existing GraphProjection and view policy. */
export function composeSpatialProjection(input:SpatialBuildInput):SpatialProjection {
  const {graph,records,view,spatial,tiers,anchors,visuals,level,focusIds,selectedId}=input;
  // Presentation semantics come from the resolved contract (schema + view), or from the view
  // presentation alone, or from the legacy defaults. Historical data is never consulted beyond field roles.
  const presentation=input.presentation??presentationForView(view);
  const positions=view.positions;
  const authoredDetailIds=new Set(Array.isArray(view.contextPositionIds)?view.contextPositionIds:[]);
  const contextMemberIds=Array.isArray(view.contextMemberIds)?new Set(view.contextMemberIds):undefined;
  const unit=spatial.unitScale;
  const macroTier=new Set(tiers.overviewTiers),detailTier=new Set(tiers.detailTiers);
  const tierOf=(record:RecordEntity|undefined)=>record?record.fields[tiers.granularityField]:undefined;
  const isMacro=(id:ID)=>macroTier.has(String(tierOf(records.get(id))));
  const isDetail=(id:ID)=>detailTier.has(String(tierOf(records.get(id))));

  const overviewLayer=spatial.layers.find(layer=>layer.semanticLevel==='overview')??spatial.layers[0]!;
  const mesoLayer=spatial.layers.find(layer=>layer.semanticLevel==='meso');
  const detailLayer=spatial.layers.find(layer=>layer.semanticLevel==='research')??spatial.layers[spatial.layers.length-1]!;
  const depthOf=(layer:SpatialLayer)=>layer.depth;

  // Stable macro frame: view coordinates, centered, y flipped for a y-up 3D world.
  const macroIds=[...records.keys()].filter(id=>isMacro(id));
  const positionedMacroIds=macroIds.filter(id=>!!positions[id]);
  const frame=centerOf(positionedMacroIds.map(id=>positions[id]!));
  const toWorld=(point:TwoD,z:number):Vec3=>[(point.x-frame.x)*unit,(frame.y-point.y)*unit,z];

  const outlineIds=new Set(macroIds);
  for(const node of graph.nodes){
    if(node.kind==='record'&&node.entityId&&!isDetail(node.entityId))outlineIds.add(node.entityId);
  }
  const outline={nodes:[...outlineIds].map(entityId=>({entityId,renderId:`record:${entityId}`,kind:'record' as const})),edges:[]};
  const overviewPositions=new IncrementalLayout().compute(outline,{id:view.id,positions}, {anchorId:positionedMacroIds[0]}).positions;
  const macroWorld=new Map<ID,Vec3>();
  for(const id of outlineIds){const point=overviewPositions[id];if(point)macroWorld.set(id,toWorld(point,depthOf(overviewLayer)));}

  // Detail layer: independent local layout around the weighted cross-scale anchors.
  const detailIds=[...records.keys()].filter(id=>isDetail(id)&&(!contextMemberIds||contextMemberIds.has(id)));
  const detailIdSet=new Set(detailIds);
  for(const node of graph.nodes){
    if(node.kind==='record'&&node.entityId&&isDetail(node.entityId)&&!detailIdSet.has(node.entityId)){
      detailIds.push(node.entityId);
      detailIdSet.add(node.entityId);
    }
  }
  const anchorsByRecord=new Map<ID,CrossScaleAnchor[]>();
  for(const anchor of anchors){const list=anchorsByRecord.get(anchor.recordId);if(list)list.push(anchor);else anchorsByRecord.set(anchor.recordId,[anchor]);}
  const anchorCenterOf=(recordId:ID):Vec3=>{
    const list=anchorsByRecord.get(recordId)??[];
    let total=0,x=0,y=0;
    for(const anchor of list){const target=macroWorld.get(anchor.macroRecordId);if(!target)continue;x+=target[0]*anchor.weight;y+=target[1]*anchor.weight;total+=anchor.weight;}
    return total>0?[x/total,y/total,depthOf(overviewLayer)]:[0,0,depthOf(overviewLayer)];
  };
  const stratumFor=(record:RecordEntity|undefined):SpatialStrata|undefined=>{
    const typeId=record?.typeId;
    if(!typeId)return undefined;
    return detailLayer.strata?.find(stratum=>stratum.types.includes(typeId));
  };
  // Detail records are grouped under their PRIMARY skeleton anchor: every group sits below the macro node
  // it belongs to, ordered by research category and date. This gives the research layer a readable order
  // (the 脉络), and entering from a skeleton node frames exactly that node's context.
  const detailStrata=detailLayer.strata??[];
  const detailAnchorCentroid=centroidOf(detailIds.map(id=>anchorCenterOf(id)));
  const categoryIndexOf=(stratum:SpatialStrata|undefined):number=>{
    const index=detailStrata.findIndex(item=>item.id===stratum?.id);
    return index<0?detailStrata.length/2:index;
  };
  const yearOf=(record:RecordEntity|undefined):number=>{
    const year=resolveDateNumber(record,presentation);
    return year===undefined?99999:year;
  };
  const detailFinal=new Map<ID,{position:Vec3;anchor:Vec3;anchorIds:ID[]}>();
  const anchorLists=new Map<ID,ID[]>();
  const groupsByPrimary=new Map<string,ID[]>();
  for(const id of detailIds){
    const anchorList=[...(anchorsByRecord.get(id)??[])].sort((left,right)=>right.weight-left.weight);
    anchorLists.set(id,anchorList.map(item=>item.macroRecordId));
    const primaryId=anchorList[0]?.macroRecordId??'__unanchored__';
    const bucket=groupsByPrimary.get(primaryId)??[];
    bucket.push(id);groupsByPrimary.set(primaryId,bucket);
  }
  // Each skeleton anchor owns a small ordered panel: one column per research category (instrument/event/
  // document/people), items ordered by date. This keeps letters, people, works and experiments visually
  // separated instead of crowding the same rows.
  const categoryLaneWidth=2.0;
  const rowHeight=1.05;
  const groupDescriptors=[...groupsByPrimary.entries()].map(([primaryId,ids])=>{
    const base=macroWorld.get(primaryId)??[detailAnchorCentroid[0],detailAnchorCentroid[1],overviewLayer.depth];
    const categories=detailStrata.map(stratum=>({
      id:stratum.id,label:stratum.label??stratum.id,
      items:ids.filter(id=>stratumFor(records.get(id))?.id===stratum.id)
        .map(id=>({id,year:yearOf(records.get(id))}))
        .sort((left,right)=>left.year-right.year||left.id.localeCompare(right.id)),
    })).filter(category=>category.items.length>0);
    const other=ids.filter(id=>!detailStrata.some(stratum=>stratumFor(records.get(id))?.id===stratum.id));
    if(other.length)categories.push({id:'other',label:'其他',items:other.map(id=>({id,year:yearOf(records.get(id))})).sort((left,right)=>left.year-right.year||left.id.localeCompare(right.id))});
    const width=Math.max(0,(categories.length-1)*categoryLaneWidth);
    const height=Math.max(0,(Math.max(...categories.map(category=>category.items.length))-1)*rowHeight);
    return {primaryId,base,categories,width,height};
  }).sort((left,right)=>left.base[0]-right.base[0]||left.primaryId.localeCompare(right.primaryId));
  const placedBoxes:{left:number;right:number;top:number;bottom:number}[]=[];
  for(let index=0;index<groupDescriptors.length;index++){
    const descriptor=groupDescriptors[index]!;
    const band=index%3;
    let centerX=descriptor.base[0];
    const centerY=descriptor.base[1]-2.2-band*2.1;
    for(let attempt=0;attempt<4;attempt++){
      const left=centerX-descriptor.width/2-.7,right=centerX+descriptor.width/2+.7;
      const top=centerY+descriptor.height/2+.6,bottom=centerY-descriptor.height/2-.6;
      const conflict=placedBoxes.some(box=>left<box.right&&right>box.left&&bottom<box.top&&top>box.bottom);
      if(!conflict){placedBoxes.push({left,right,top,bottom});break;}
      centerX+=1.8;
    }
    for(let categoryIndex=0;categoryIndex<descriptor.categories.length;categoryIndex++){
      const category=descriptor.categories[categoryIndex]!;
      const laneX=centerX+(categoryIndex-(descriptor.categories.length-1)/2)*categoryLaneWidth;
      for(let itemIndex=0;itemIndex<category.items.length;itemIndex++){
        const item=category.items[itemIndex]!;
        const macroIds=anchorLists.get(item.id)??[];
        let nudgeX=0,nudgeY=0;
        const secondary=macroWorld.get(macroIds[1]??'');
        if(secondary){
          const dx=secondary[0]-descriptor.base[0],dy=secondary[1]-descriptor.base[1];
          const length=Math.hypot(dx,dy)||1;
          nudgeX=(dx/length)*Math.min(.8,length*.16);
          nudgeY=(dy/length)*Math.min(.8,length*.16);
        }
        const laneCenterY=centerY+(category.items.length-1)*rowHeight/2;
        detailFinal.set(item.id,{
          position:[laneX+nudgeX,laneCenterY-itemIndex*rowHeight+nudgeY,depthOf(detailLayer)],
          anchor:[descriptor.base[0],descriptor.base[1],depthOf(detailLayer)],
          anchorIds:macroIds,
        });
      }
    }
  }
  // Explicit view positions win. Keep automatic positions clear of them without moving a pin.
  const occupied:Vec3[]=[];
  for(const [id,entry] of detailFinal){
    const point=positions[id];
    if(authoredDetailIds.has(id)&&point){
      entry.position=toWorld(point,depthOf(detailLayer));
      occupied.push(entry.position);
    }
  }
  for(const [id,entry] of detailFinal){
    if(authoredDetailIds.has(id)&&positions[id])continue;
    while(occupied.some(point=>Math.hypot(point[0]-entry.position[0],point[1]-entry.position[1])<.8)){
      entry.position[1]-=rowHeight;
    }
    occupied.push(entry.position);
  }
  // Sunk skeleton anchors: in the detail layer every detail cluster keeps its skeleton node visible as a
  // view-only proxy above the cluster, so users can tell which macro node the reading context belongs to.
  const clusterCenters=new Map<string,Vec3>();
  const clusterMembers=new Map<string,ID[]>();
  for(const [recordId,entry] of detailFinal){
    const primary=entry.anchorIds[0];
    if(!primary)continue;
    const centers=clusterCenters.get(primary)??([0,0,0] as Vec3);
    centers[0]+=entry.position[0];centers[1]+=entry.position[1];centers[2]+=entry.position[2];
    clusterCenters.set(primary,centers);
    const members=clusterMembers.get(primary)??[];
    members.push(recordId);clusterMembers.set(primary,members);
  }
  // No sunk-anchor proxies: the real macro nodes keep their coordinates in every projection.

  // Synthetic mid-scale groups (专题与技术层): view-only aggregation nodes anchored between macro objects.
  const mesoWorld=new Map<string,Vec3>();
  const groupNodes:SpatialNode[]=[];
  const stems:SpatialStem[]=[];
  const mesoDepth=mesoLayer?depthOf(mesoLayer):overviewLayer.depth-4;
  // Total anchor weight per macro object decides the primary "stem root" so guides start at a real node.
  const macroWeight=new Map<ID,number>();
  const membersByMacro=new Map<ID,Set<ID>>();
  for(const anchor of anchors){
    macroWeight.set(anchor.macroRecordId,(macroWeight.get(anchor.macroRecordId)??0)+anchor.weight);
    const list=membersByMacro.get(anchor.macroRecordId)??new Set<ID>();
    list.add(anchor.recordId);membersByMacro.set(anchor.macroRecordId,list);
  }
  for(const group of spatial.groups??[]){
    const targetPoints=group.macroIds.map(id=>macroWorld.get(id)).filter((point):point is Vec3=>!!point);
    const anchor=targetPoints.length?centroidOf(targetPoints):[0,0,overviewLayer.depth] as Vec3;
    const position:Vec3=[anchor[0]+(group.offsetX??0),anchor[1]+(group.offsetY??0),mesoDepth];
    mesoWorld.set(group.id,position);
    const renderId=`group:${group.id}`;
    groupNodes.push({
      renderId,entityId:renderId,kind:'group',position,anchorPosition:[anchor[0],anchor[1],overviewLayer.depth],
      layerId:mesoLayer?.id??overviewLayer.id,semanticLevel:1,visualType:'group',
      state:selectedId===renderId?'selected':(level!=='overview'?'related':'default'),priority:70,
      anchorIds:[...group.macroIds],emphasis:level!=='overview'?.4:0,reviewWeight:1,
    });
    // Upper guide: a real macro node (highest total anchor weight in this group) -> the topic node.
    const primaryMacro=[...group.macroIds].sort((left,right)=>(macroWeight.get(right)??0)-(macroWeight.get(left)??0))[0];
    const primaryPosition=(primaryMacro&&macroWorld.get(primaryMacro))||anchor;
    stems.push({id:`stem:${group.id}:upper`,from:[primaryPosition[0],primaryPosition[1],overviewLayer.depth],to:position,tone:'anchor',opacity:.5,requiresLayer:'meso',fromRenderId:`record:${primaryMacro}`,toRenderId:`group:${group.id}`});
    // Lower guide ends at the actual centroid of this group's rendered micro nodes.
    const memberPositions=(group.memberIds??[]).map(id=>detailFinal.get(id)?.position).filter((point):point is Vec3=>!!point);
    if(memberPositions.length){
      const lowerCenter=centroidOf(memberPositions);
      const nearestMember=(group.memberIds??[]).map(id=>({id,position:detailFinal.get(id)?.position})).filter((entry):entry is {id:ID;position:Vec3}=>!!entry.position).sort((left,right)=>Math.hypot(left.position[0]-lowerCenter[0],left.position[1]-lowerCenter[1])-Math.hypot(right.position[0]-lowerCenter[0],right.position[1]-lowerCenter[1]))[0];
      stems.push({id:`stem:${group.id}:lower`,from:position,to:lowerCenter,tone:'layer',opacity:.42,requiresLayer:'research',fromRenderId:`group:${group.id}`,toRenderId:nearestMember?`record:${nearestMember.id}`:undefined});
    }
  }
  // Emergence guides: a short vertical link from the skeleton connection down to each detail node. These
  // start directly above the node on its macro edge, so they never point into empty space; their opacity is
  // bound to the research layer and they disappear together with it.
  for(const [id,entry] of detailFinal){
    const primaryMacro=entry.anchorIds[0];
    stems.push({id:`emerge:${id}`,from:entry.position,to:entry.position,tone:'layer',opacity:.38,requiresLayer:'research',fromRenderId:primaryMacro?`record:${primaryMacro}`:undefined,toRenderId:`record:${id}`});
  }

  // Macro navigation references: anchors of the focused/selected detail record, or the focused macro object itself.
  const anchorMacroIds=new Set<ID>();
  const addMacroAnchors=(recordId:ID)=>{for(const anchor of anchorsByRecord.get(recordId)??[])anchorMacroIds.add(anchor.macroRecordId);};
  for(const focusId of focusIds){addMacroAnchors(focusId);if(macroTier.has(String(tierOf(records.get(focusId)))))anchorMacroIds.add(focusId);}
  if(selectedId){addMacroAnchors(selectedId);if(macroTier.has(String(tierOf(records.get(selectedId)))))anchorMacroIds.add(selectedId);}
  const anchorEmphasis=spatial.anchorEmphasis??.85;
  const connectedToSelected=(id:ID):boolean=>{
    if(!selectedId)return false;
    return input.relations.some(relation=>{
      const participants=Object.values(relation.roles).flat();
      if(!participants.includes(selectedId)||!participants.includes(id))return false;
      return true;
    });
  };
  const priorityOf=(id:ID,kind:SpatialNode['kind']):number=>{
    if(id===selectedId)return 120;
    if(connectedToSelected(id))return 80;
    if(kind==='record'&&isDetail(id))return 50;
    if(kind==='record')return 30;
    if(kind==='aggregate')return 20;
    return 10;
  };
  const recordsById=new Map<ID,SpatialNode>();
  const aggregates:{node:SpatialNode;memberIds:ID[]}[]=[];
  const nodes:SpatialNode[]=[];
  nodes.push(...groupNodes);
  for(const projected of graph.nodes){
    if(projected.kind==='record'&&projected.entityId){
      const id=projected.entityId,record=records.get(id);
      const detail=isDetail(id),layout=detail?detailFinal.get(id):undefined;
      const position=layout?.position??macroWorld.get(id)??[0,0,0];
      const anchor=layout?.anchor??position;
      const selected=id===selectedId;
      const near=selected?false:connectedToSelected(id);
      const state:NodeState=selected?'selected':near?'related':selectedId&&level!=='overview'?'dimmed':'default';
      const emphasis=detail?0:level!=='overview'&&anchorMacroIds.has(id)?anchorEmphasis:0;
      const node:SpatialNode={
        renderId:projected.renderId,entityId:id,kind:'record',position,anchorPosition:anchor,
        layerId:detail?detailLayer.id:overviewLayer.id,semanticLevel:detail?2:0,
        visualType:record?.typeId??'unknown',state,priority:priorityOf(id,'record'),
        anchorIds:layout?.anchorIds??[],emphasis,reviewWeight:resolveReviewWeight(record,presentation),
      };
      nodes.push(node);recordsById.set(id,node);
      continue;
    }
    if(projected.kind==='aggregate'){
      const node:SpatialNode={renderId:projected.renderId,kind:'aggregate',position:[0,0,0],anchorPosition:[0,0,0],
        layerId:overviewLayer.id,semanticLevel:0,visualType:'aggregate',state:'aggregate',
        priority:20,anchorIds:[],emphasis:0,reviewWeight:1};
      nodes.push(node);aggregates.push({node,memberIds:projected.memberIds??[]});continue;
    }
    // Virtual drill-down portal markers are view metadata, not objects: never render them as nodes.
    if(projected.kind==='portal')continue;
    const id=projected.entityId;
    if(id){const position=macroWorld.get(id)??[0,0,0];const node:SpatialNode={renderId:projected.renderId,entityId:id,kind:'record',position,anchorPosition:position,layerId:overviewLayer.id,semanticLevel:0,visualType:'unknown',state:'default',priority:10,anchorIds:[],emphasis:0,reviewWeight:1};nodes.push(node);recordsById.set(id,node);}
  }
  // Resolve aggregates after all records, even when a projection returns the hub first.
  for(const {node,memberIds} of aggregates){
    const members=memberIds.flatMap(id=>{const member=recordsById.get(id);return member?[member]:[];});
    node.position=centroidOf(members.map(member=>member.position));
    node.anchorPosition=centroidOf(members.map(member=>member.anchorPosition));
    const detail=members.some(member=>member.semanticLevel>=2);
    node.layerId=detail?detailLayer.id:overviewLayer.id;
    node.semanticLevel=detail?2:0;
  }
  const relationById=new Map(input.relations.map(relation=>[relation.id,relation]));
  const entityByRenderId=new Map(graph.nodes.map(node=>[node.renderId,node.entityId]));
  const edges:SpatialEdge[]=[];
  for(const projected of graph.edges){
    const relation=relationById.get(projected.relationId);
    const rule=relation?visuals.relationTypes?.[relation.typeId]:undefined;
    const fallback=visuals.defaultEdge??{};
    // Evidence dashed/solid policy comes from the presentation contract; relation-type rules still win.
    const line:EdgeLine=rule?.line??fallback.line??(isDashedRelationStatus(relation,presentation)?'dashed':'solid');
    const directed=rule?.directed??fallback.directed??false;
    const dynamic:EdgeDynamic=rule?.dynamic??fallback.dynamic??'none';
    const endpoints=edgeEndpoints(projected);
    const active=!!selectedId&&endpoints.some(renderId=>{
      const entityId=entityByRenderId.get(renderId);
      return entityId===selectedId||(entityId===undefined&&renderId===`record:${selectedId}`);
    });
    edges.push({renderId:projected.renderId,relationId:projected.relationId,endpointRenderIds:endpoints,
      visualType:relation?.typeId??'unknown',state:active?'active':'default',directed,line,dynamic,
      priority:active?100:line==='dashed'?40:25});
  }
  const bands=spatial.layerBands??{mesoStart:1.05,mesoFull:1.35};
  const zoom=input.semanticZoom??(level==='overview'?.52:1.85);
  const zoomBand=Math.max(0,Math.min(1,(zoom-bands.mesoStart)/Math.max(.001,bands.mesoFull-bands.mesoStart)));
  const layers=spatial.layers.map(layer=>{
    let weightTarget:number;
    if(layer.semanticLevel==='overview')weightTarget=level==='overview'?1:(spatial.contextOpacity??.3);
    else if(layer.semanticLevel==='meso')weightTarget=level==='research'?.22:zoomBand;
    else weightTarget=level===layer.semanticLevel?1:0;
    return {id:layer.id,label:layer.label,depth:layer.depth,weightTarget,semanticLevel:layer.semanticLevel};
  });
  const transitionMap:Record<string,string>={};
  for(const node of nodes)transitionMap[node.renderId]=node.renderId;
  const researchCenter:Vec3=detailFinal.size?centroidOf([...detailFinal.values()].map(entry=>entry.position)):[0,0,depthOf(detailLayer)];
  const detailCenters:Record<string,Vec3>={};
  const centersByAnchor=new Map<string,Vec3[]>();
  for(const [recordId,entry] of detailFinal){
    const primary=entry.anchorIds[0];
    if(!primary)continue;
    const list=centersByAnchor.get(primary)??[];
    list.push(entry.position);centersByAnchor.set(primary,list);
  }
  for(const [anchorId,points] of centersByAnchor)detailCenters[anchorId]=centroidOf(points);
  return {nodes,edges,focusIds:[...focusIds],transitionMap,level,layers,stems,researchCenter,detailCenters,overviewOrigin:frame};
}

function edgeEndpoints(edge:ProjectedEdge):string[]{
  const endpoints=[edge.source,edge.target];
  return [...new Set(endpoints)];
}

export function boundsOf(nodes:readonly SpatialNode[],layerId?:string):Bounds3|null {
  const points=nodes.filter(node=>!layerId||node.layerId===layerId);
  if(!points.length)return null;
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  for(const node of points){const [x,y,z]=node.position;minX=Math.min(minX,x);minY=Math.min(minY,y);minZ=Math.min(minZ,z);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);maxZ=Math.max(maxZ,z);}
  const center:Vec3=[(minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2];
  const radius=Math.hypot(maxX-minX,maxY-minY,maxZ-minZ)/2;
  return {min:[minX,minY,minZ],max:[maxX,maxY,maxZ],center,radius};
}

/** Camera distance that fits the bounds for a vertical field of view and viewport aspect. */
export function fitCamera(bounds:Bounds3,fovDegrees:number,aspect:number,padding=1.12):{target:Vec3;distance:number}{
  const fov=Math.max(.1,fovDegrees)*Math.PI/180;
  // Fit the actual extents of the bounding box, not its diagonal: using the radius for both
  // axes leaves roughly twice the necessary camera distance and makes the atlas look tiny.
  const halfHeight=Math.max(.001,(bounds.max[1]-bounds.min[1])/2);
  const halfWidth=Math.max(.001,(bounds.max[0]-bounds.min[0])/2);
  const byHeight=halfHeight/Math.tan(fov/2);
  const horizontalFov=2*Math.atan(Math.tan(fov/2)*Math.max(.2,aspect));
  const byWidth=halfWidth/Math.tan(horizontalFov/2);
  return {target:[...bounds.center],distance:Math.max(byHeight,byWidth,1)*padding};
}

export function findLayer(config:SpatialConfig,semanticLevel:string):SpatialLayer|undefined{
  return config.layers.find(layer=>layer.semanticLevel===semanticLevel);
}

export function layerOfNode(projection:SpatialProjection,node:SpatialNode){
  return projection.layers.find(layer=>layer.id===node.layerId);
}

/** Helper for tests and debug tools: world position without a live renderer. */
export function worldPositionOf(projection:SpatialProjection,renderId:string):Vec3|undefined{
  return projection.nodes.find(node=>node.renderId===renderId)?.position;
}

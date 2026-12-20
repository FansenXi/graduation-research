import type {DataOrganization, GraphProjection, ID, RecordEntity, RelationEntity, ViewDefinition} from '../../../../packages/core-model/src/index.js';
import {
  boundsOf, composeSpatialProjection, parseAnchors, parseSpatialConfig, parseVisuals,
  type Bounds3, type CrossScaleAnchor, type SemanticTiers, type SpatialConfig, type SpatialProjection, type SpatialVisuals, type Vec3,
} from '../../../../packages/spatial-engine/src/index.js';
import {
  presentationForView, resolveDateNumber, resolveRecordLabel, resolveTypeLabelWithLegacy, validateConnectionExpansions,
  type ConnectionExpansionConfig, type PresentationConfig,
} from '../../../../packages/presentation-engine/src/index.js';
import type {LabelRecord, SpatialAdapterResult} from './contracts.js';
import {focusedLayerWeight} from './focus-layer.js';
import {formatYearLabel} from '../presentation.js';

interface ParsedView {
  spatial:SpatialConfig;
  anchors:CrossScaleAnchor[];
  visuals:SpatialVisuals;
  warnings:string[];
  semantic:SpatialAdapterResult['semantic'];
  tiers:SemanticTiers;
  researchLayerId:string;
}

const parsedCache=new WeakMap<ViewDefinition,ParsedView>();

function parseView(view:ViewDefinition,records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[]):ParsedView{
  const cached=parsedCache.get(view);
  if(cached)return cached;
  const config=view.semanticProjection as {
    granularityField?:string;overviewTiers?:string[];rules?:{id:string;enterZoom:number;exitZoom:number;allowedTiers:string[]}[];
  }|undefined;
  if(view.semanticProjection!==undefined&&(!config?.granularityField||!config.overviewTiers?.length||!config.rules?.length)){
    throw Error('semanticProjection 需要尺度字段、骨架范围和规则');
  }
  const semanticRules=config?.rules??[];
  const overviewTiers=config?.overviewTiers??[];
  const tiers:SemanticTiers={
    granularityField:config?.granularityField??'',
    overviewTiers:[...overviewTiers],
    detailTiers:[...new Set(semanticRules.flatMap(rule=>rule.allowedTiers))].filter(tier=>!overviewTiers.includes(tier)),
  };
  const configSpatial=parseSpatialConfig(view);
  const spatial=!config&&view.spatial===undefined
    ?{...configSpatial,layers:[{...configSpatial.layers[0]!,label:'默认图层'}]}
    :configSpatial;
  const anchorResult=parseAnchors(view,records,relations,tiers);
  const visuals=parseVisuals(view);
  const researchLayer=spatial.layers.find(layer=>layer.semanticLevel!=='overview');
  const firstDetailRule=semanticRules.find(rule=>!overviewTiers.every(tier=>rule.allowedTiers.includes(tier))&&rule.allowedTiers.length>overviewTiers.length)??semanticRules[1];
  const parsed:ParsedView={
    spatial,
    anchors:anchorResult.anchors,
    visuals,
    warnings:anchorResult.warnings,
    tiers,
    researchLayerId:researchLayer?.id??spatial.layers[spatial.layers.length-1]!.id,
    semantic:{
      enterZoom:firstDetailRule?.enterZoom??1.65,
      exitZoom:firstDetailRule?.exitZoom??1.42,
      overviewScale:.52,
      granularityField:tiers.granularityField,
      overviewTiers:[...overviewTiers],
      detailTiers:tiers.detailTiers,
    },
  };
  parsedCache.set(view,parsed);
  return parsed;
}

export interface AdapterInput {
  view:ViewDefinition;
  graph:GraphProjection;
  authoredProjection?:SpatialProjection;
  records:ReadonlyMap<ID,RecordEntity>;
  relations:readonly RelationEntity[];
  selectedId?:string|null;
  /** Restricts the visual main layer; authored layers otherwise all keep weight 1. */
  focusLayerId?:string|null;
  level:string;
  semanticZoom:number;
  /** Resolved presentation contract; absent means resolve from the view presentation / legacy defaults. */
  presentation?:PresentationConfig;
  /** Data-level organization artifact from the pack; membership lives here, not in the renderer. */
  organization?:DataOrganization;
}

export function buildSpatialAdapter(input:AdapterInput):SpatialAdapterResult{
  const parsed=parseView(input.view,input.records,input.relations);
  const presentation=input.presentation??presentationForView(input.view);
  let projection=input.authoredProjection??composeSpatialProjection({
    graph:input.graph,
    records:input.records,
    relations:input.relations,
    view:input.view,
    spatial:parsed.spatial,
    anchors:parsed.anchors,
    visuals:parsed.visuals,
    tiers:parsed.tiers,
    presentation,
    level:input.level,
    focusIds:input.selectedId?[input.selectedId]:[],
    selectedId:input.selectedId??undefined,
    semanticZoom:input.semanticZoom,
  });
  // Data-level organization: the pack organization artifact decides which records belong to which
  // skeleton edge and their order. Presentation only supplies geometry/visibility policy.
  let lineageMacroBounds:Bounds3|null=null;
  const organizationView=presentation.organizationView;
  const requestedLineage=typeof window!=='undefined'?new URLSearchParams(window.location.search).get('lineage'):null;
  const lineageId=requestedLineage&&requestedLineage!=='none'?requestedLineage:organizationView?.defaultLineageId;
  const lineage=input.authoredProjection?null:(input.organization?.lineages??[]).find(candidate=>candidate.id===lineageId)??null;
  const lineageState:{active:boolean;keep:Set<string>} = {active:!!lineage,keep:new Set()};
  if(lineage){
    if(organizationView?.lineageIds?.length&&lineageId&&!organizationView.lineageIds.includes(lineageId))throw Error(`organization lineage ${lineageId} is not allowed by view.presentation.organizationView.lineageIds`);
    const relationsByIdForValidation=new Map(input.relations.map(relation=>[relation.id,relation]));
    for(const skeletonId of lineage.skeletonIds)if(!input.records.has(skeletonId))throw Error(`organization lineage ${lineage.id} skeleton ${skeletonId} does not exist`);
    for(const step of lineage.steps){
      if(!input.records.has(step.recordId))throw Error(`organization lineage ${lineage.id} step ${step.recordId} does not exist`);
      if(step.placement!==undefined&&(step.placement<0||step.placement>1))throw Error(`organization lineage ${lineage.id} step ${step.recordId} placement must be within 0..1`);
      if(step.baseRelationId&&!relationsByIdForValidation.has(step.baseRelationId))throw Error(`organization lineage ${lineage.id} step ${step.recordId} base relation ${step.baseRelationId} does not exist`);
    }
    const planeDepth=organizationView?.planeDepth??-.2;
    const skeleton=new Set(lineage.skeletonIds);
    lineageMacroBounds=boundsOf(projection.nodes.filter(node=>node.semanticLevel===0));
    const macroPositions=new Map<ID,Vec3>();
    for(const node of projection.nodes)if(node.semanticLevel===0&&node.entityId&&skeleton.has(node.entityId))macroPositions.set(node.entityId,node.position);
    const relationsById=new Map(input.relations.map(relation=>[relation.id,relation]));
    const endpointsOf=(relationId:string|undefined):{from:ID;to:ID}|null=>{
      if(!relationId)return null;
      const relation=relationsById.get(relationId);
      if(!relation)return null;
      const source=relation.roles.source?.[0];
      const target=relation.roles.target?.[0];
      if(source&&target)return {from:source,to:target};
      const participants=[...new Set(Object.values(relation.roles).flat())];
      return participants.length>=2?{from:participants[0]!,to:participants[1]!}:null;
    };
    const stepIds=new Set(lineage.steps.map(step=>step.recordId));
    const keptNodes=projection.nodes.filter(node=>{
      if(node.semanticLevel===0)return !!node.entityId&&skeleton.has(node.entityId);
      return !!node.entityId&&stepIds.has(node.entityId);
    });
    const byEntity=new Map(keptNodes.filter(node=>node.entityId).map(node=>[node.entityId!,node]));
    const stepCenters=new Map<ID,Vec3>();
    for(const step of lineage.steps){
      const node=byEntity.get(step.recordId);
      const endpoints=endpointsOf(step.baseRelationId);
      if(!node||!endpoints)continue;
      const from=macroPositions.get(endpoints.from),to=macroPositions.get(endpoints.to);
      if(!from||!to)continue;
      const fallbackT=lineage.steps.length>1?(step.order??1)/lineage.steps.length:.5;
      const t=Math.max(0,Math.min(1,step.placement??fallbackT));
      const position:Vec3=[from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t,planeDepth];
      node.position=position;node.anchorPosition=position;node.emphasis=Math.max(.4,node.emphasis);node.layerId='research';
      stepCenters.set(step.recordId,position);
    }
    const skeletonEmphasis=organizationView?.skeletonEmphasis??.55;
    for(const node of keptNodes)if(node.semanticLevel===0)node.emphasis=Math.max(node.emphasis,skeletonEmphasis);
    const keptIds=new Set(keptNodes.map(node=>node.renderId));
    lineageState.active=true;lineageState.keep=keptIds;
    const edges=projection.edges.filter(edge=>edge.endpointRenderIds.every(renderId=>keptIds.has(renderId)));
    const anchorLineOpacity=organizationView?.anchorLineOpacity??.4;
    const stems=lineage.steps.flatMap(step=>{
      const node=byEntity.get(step.recordId);
      const endpoints=endpointsOf(step.baseRelationId);
      if(!node||!endpoints)return [];
      const result:typeof projection.stems=[];
      const from=macroPositions.get(endpoints.from),to=macroPositions.get(endpoints.to);
      if(from)result.push({id:`lineage:${lineage.id}:${step.recordId}:${endpoints.from}`,from,to:node.position,tone:'anchor',opacity:anchorLineOpacity*.85,requiresLayer:'research',fromRenderId:`record:${endpoints.from}`,toRenderId:`record:${step.recordId}`});
      if(to)result.push({id:`lineage:${lineage.id}:${step.recordId}:${endpoints.to}`,from:node.position,to,tone:'layer',opacity:anchorLineOpacity*.7,requiresLayer:'research',fromRenderId:`record:${step.recordId}`,toRenderId:`record:${endpoints.to}`});
      return result;
    });
    const centers:Record<string,Vec3>={};
    for(const skeletonId of skeleton){
      const related=lineage.steps.filter(step=>{const endpoints=endpointsOf(step.baseRelationId);return endpoints?.from===skeletonId||endpoints?.to===skeletonId;});
      const positions=related.map(step=>stepCenters.get(step.recordId)).filter((position):position is Vec3=>!!position);
      const fallback=macroPositions.get(skeletonId);
      const point=positions.length?positions[0]!:fallback;
      if(point)centers[skeletonId]=[point[0],point[1],planeDepth];
    }
    const eventPositions=[...stepCenters.values()];
    const center:Vec3=eventPositions.length?[eventPositions.reduce((sum,position)=>sum+position[0],0)/eventPositions.length,eventPositions.reduce((sum,position)=>sum+position[1],0)/eventPositions.length,planeDepth]:[0,0,planeDepth];
    projection={...projection,nodes:keptNodes,edges,stems,researchCenter:center,detailCenters:centers,lineageId:lineage.id,focusDepth:planeDepth,layers:projection.layers.map(layer=>layer.semanticLevel==='overview'?{...layer,weightTarget:input.level==='research'?(organizationView?.skeletonLayerWeight??.55):1}:layer)};
  }

  // Visual emphasis follows the editing layer while it is visible. If it is
  // hidden, keep the editing and picking target unchanged but give the first
  // visible projection layer full weight. Projection visibility also includes
  // temporary reveals; reader projections have no editing focus here.
  if(input.authoredProjection&&input.focusLayerId){
    const visibleLayers=projection.layers.filter(layer=>layer.weightTarget>0);
    const visualFocus=visibleLayers.find(layer=>layer.id===input.focusLayerId)?.id??visibleLayers[0]?.id;
    projection={...projection,layers:projection.layers.map(layer=>({
      ...layer,
      weightTarget:focusedLayerWeight(layer.id,visualFocus,layer.weightTarget),
    }))};
  }

  const connectionExpansions=input.authoredProjection?[]:validateConnectionExpansions(presentation.connectionExpansions,{
    records:input.records,relations:input.relations,tiers:parsed.tiers,
  });
  const labels=new Map<string,LabelRecord>();
  // Layer suffixes disambiguate locations. Repeating the same layer name
  // beside every copy on a single canvas gives no location information.
  const firstLayer=new Map<ID,ID>(),multipleLayers=new Set<ID>();
  if(input.authoredProjection)for(const node of projection.nodes)if(node.entityId){
    const first=firstLayer.get(node.entityId);
    if(first===undefined)firstLayer.set(node.entityId,node.layerId);
    else if(first!==node.layerId)multipleLayers.add(node.entityId);
  }
  for(const node of projection.nodes){
    if(node.kind==='record'&&node.entityId){
      const record=input.records.get(node.entityId);
      const layerName=input.authoredProjection?.layers.find(layer=>layer.id===node.layerId)?.label;
      const onSeveralLayers=multipleLayers.has(node.entityId);
      const recordLabel=resolveRecordLabel(record,presentation);
      const title=typeof record?.fields.title==='string'?record.fields.title.trim():'';
      const name=recordLabel&&recordLabel!==node.entityId?recordLabel:title||'未命名记录';
      const subParts=[onSeveralLayers?undefined:layerName,formatYearLabel(resolveDateNumber(record,presentation)),resolveTypeLabelWithLegacy(record,presentation)].filter(Boolean);
      const rawDate=record?.fields[presentation.fieldRoles.date];
      const dateLabel=typeof rawDate==='string'?rawDate.trim():
        typeof rawDate==='number'&&Number.isFinite(rawDate)?String(rawDate):'';
      labels.set(node.renderId,{
        renderId:node.renderId,
        entityId:node.entityId,
        label:onSeveralLayers&&layerName?`${name} · ${layerName}`:name,
        subLabel:subParts.join(' · '),
        ...(dateLabel&&{dateLabel}),
        priority:node.priority,
        layerId:node.layerId,
        kind:'record',
      });
      continue;
    }
    if(node.kind==='portal'){
      const graphNode=input.graph.nodes.find(candidate=>candidate.renderId===node.renderId);
      labels.set(node.renderId,{renderId:node.renderId,label:`微观入口 ${graphNode?.memberIds?.length??''}`.trim(),priority:node.priority,layerId:node.layerId,kind:'portal'});
    }
    if(node.kind==='group'&&node.renderId.startsWith('anchor:')){
      const macro=node.entityId?input.records.get(node.entityId):undefined;
      labels.set(node.renderId,{renderId:node.renderId,entityId:node.entityId,label:resolveRecordLabel(macro,presentation)||(node.entityId??''),subLabel:'骨架锚点 · 直接相关',priority:node.priority,layerId:node.layerId,kind:'group'});
      continue;
    }
    if(node.kind==='group'){
      const config=parsed.spatial.groups?.find(group=>`group:${group.id}`===node.renderId);
      const memberCount=config?.memberIds?.length??0;
      labels.set(node.renderId,{renderId:node.renderId,entityId:node.entityId,label:config?.label??node.renderId,subLabel:memberCount?`${memberCount} 项微观记录`:'',priority:node.priority,layerId:node.layerId,kind:'group'});
    }
  }
  if(lineageState.active){
    for(const renderId of [...labels.keys()])if(!lineageState.keep.has(renderId))labels.delete(renderId);
  }

  const macroPositions=new Map<ID,Vec3>();
  const nodePositions=new Map<ID,Vec3>();
  for(const node of projection.nodes){
    if(!node.entityId)continue;
    // View-only sunk-anchor proxies must not replace the real macro coordinates.
    if(node.renderId.startsWith('anchor:'))continue;
    if(!input.authoredProjection||!nodePositions.has(node.entityId))nodePositions.set(node.entityId,node.position);
    if(node.semanticLevel===0&&(!input.authoredProjection||!macroPositions.has(node.entityId)))macroPositions.set(node.entityId,node.position);
  }
  const macroBounds:Bounds3|null=input.authoredProjection?boundsOf(projection.nodes):
    lineageMacroBounds??boundsOf(projection.nodes.filter(node=>node.semanticLevel===0));
  const researchBounds:Bounds3|null=input.authoredProjection?null:boundsOf(projection.nodes.filter(node=>node.layerId===parsed.researchLayerId));
  const authoredLayers=input.authoredProjection?.layers.map(layer=>({
    id:layer.id,label:layer.label,depth:layer.depth,semanticLevel:layer.semanticLevel,
    localScale:layer.localScale??1,origin:layer.origin?{x:layer.origin.x,y:layer.origin.y}:undefined,
  }));
  return {
    authoredLayers:!!input.authoredProjection,
    projection,
    labels,
    recordLabel:id=>{
      const record=input.records.get(id);
      return record?resolveRecordLabel(record,presentation):undefined;
    },
    macroPositions,
    nodePositions,
    macroBounds,
    researchBounds,
    anchors:input.authoredProjection?[]:parsed.anchors,
    groups:(input.authoredProjection?[]:parsed.spatial.groups??[]).map(group=>{
      const node=projection.nodes.find(candidate=>candidate.renderId===`group:${group.id}`);
      return {id:group.id,renderId:`group:${group.id}`,label:group.label,position:node?.position??([0,0,0] as Vec3),macroIds:[...group.macroIds],memberIds:[...(group.memberIds??[])]};
    }),
    layers:projection.layers,
    semantic:input.authoredProjection?{...parsed.semantic,granularityField:'',detailTiers:[],overviewTiers:[]}:parsed.semantic,
    spatialConfig:authoredLayers?{...parsed.spatial,layers:authoredLayers,groups:[]}:parsed.spatial,
    visuals:parsed.visuals,
    presentation,
    connectionExpansions:<ConnectionExpansionConfig[]>connectionExpansions,
    warnings:input.authoredProjection?[]:parsed.warnings,
  };
}

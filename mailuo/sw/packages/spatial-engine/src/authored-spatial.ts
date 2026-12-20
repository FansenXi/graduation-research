import type {AuthoredDisplayConfig,AuthoredGraphProjection,DomainSchema,GraphSnapshot,ID,ViewDefinition} from '../../core-model/src/index.js';
import {layoutWithoutSolver,type AuthoredDisplayLayout,type Position} from '../../layout-engine/src/index.js';
import {isDashedRelationStatus,prepareAuthoredStyles,resolvePresentation,resolveReviewWeight,type PreparedAuthoredStyles,type PresentationConfig} from '../../presentation-engine/src/index.js';
import {projectAuthoredView,projectCheckedDisplays,type AuthoredViewProjectionOptions} from '../../projection-engine/src/authored-view.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,topicChildren,
  checkAuthoredDisplay,checkAuthoredStyles,inspectAuthoredLayerDepths,inspectAuthoredLayerSpaces,type AuthoredDisplayGraph,type AuthoredDisplayIssue} from '../../view-engine/src/index.js';
import {deriveAuthoredLayerPlan,type AuthoredLayerSpace} from './authored-scale.js';
import {parseSpatialConfig,parseVisuals} from './config.js';
import {readArrangement} from './authored-arrangement.js';
import {allDisplaysPositioned,bindAuthoredLayout} from './authored-layout-task.js';
import {resolveAuthoredLayoutLabels,type LayoutLabels} from './authored-layout-labels.js';
import type {AuthoredSpatialEdge,AuthoredSpatialHub,AuthoredSpatialProjection,AuthoredSpatialRecord,SpatialConfig,SpatialVisuals,Vec3} from './types.js';

export interface PrepareAuthoredSpatialInput {
  view:ViewDefinition;
  snapshot:AuthoredDisplayGraph;
  spatial?:SpatialConfig;
  visuals?:SpatialVisuals;
  presentation?:PresentationConfig;
  schema?:DomainSchema;
  /**
   * Renderer-measured label footprints for the same view/graph. The browser passes real canvas text
   * metrics; headless callers may omit them and get the deterministic reference estimate. The layout
   * key includes the footprints, so swapping estimates for measurements invalidates cached layout.
   */
  labelMetrics?:LayoutLabels;
  /**
   * Renderer hook: receives the content-resolved footprints and returns measured ones. Browser
   * callers measure actual fonts; the callback must remain independent of camera, selection and
   * window size so the layout key stays stable.
   */
  measureLabels?:(labels:LayoutLabels)=>LayoutLabels;
  /** Reuse only derived layout when the current geometry and topology match. */
  reuseLayoutFrom?:PreparedAuthoredSpatial;
}
export type PreparedAuthoredSpatial=
  |{status:'absent'}
  |{status:'occupied';value:unknown}
  |{status:'authored';view:ViewDefinition;snapshot:AuthoredDisplayGraph;config:AuthoredDisplayConfig;
    layout:AuthoredDisplayLayout;layoutKey:string;unitScale:number;visuals:SpatialVisuals;presentation:PresentationConfig};
export interface AuthoredSpatialOptions extends AuthoredViewProjectionOptions {
  selectedId?:ID;
  /** When supplied, select only this appearance of a shared record. */
  selectedNodeDisplayId?:string;
  focusIds?:readonly ID[];
  semanticZoom?:number;
  /** Honor the authored V3 layer depth field; layers without it fall back to depth 0. */
  useAuthoredLayerDepth?:boolean;
  /** Explicit per-layer world depth override; layers not listed fall back to 0. */
  layerDepths?:ReadonlyMap<string,number>;
  /** Honor the persisted per-layer scale/origin (mailuoLayerSpace); layers without it derive adaptively. */
  useAuthoredLayerSpace?:boolean;
  /** Explicit per-layer scale/origin override; layers not listed derive adaptively. */
  layerSpaces?:ReadonlyMap<string,AuthoredLayerSpace>;
}
export type AuthoredSpatialResult=
  |{status:'absent'}
  |{status:'occupied';value:unknown}
  |{status:'authored';config:AuthoredDisplayConfig;graph:AuthoredGraphProjection;projection:AuthoredSpatialProjection;
    positions:ReadonlyMap<string,Position>;nodePositions:ReadonlyMap<string,Position>;unitScale:number;issues:AuthoredDisplayIssue[]};

type Scene=Extract<AuthoredSpatialResult,{status:'authored'}>;
export type AuthoredCanvasFrame=Omit<Scene,'config'>;
type AuthoredSelection=Pick<AuthoredSpatialOptions,'selectedId'|'selectedNodeDisplayId'>;
const isSelected=(selection:AuthoredSelection,nodeDisplayId:string,entityId:string)=>selection.selectedNodeDisplayId!==undefined
  ?selection.selectedNodeDisplayId===nodeDisplayId:!!selection.selectedId&&selection.selectedId===entityId;
const recordPriority=(topic:AuthoredSpatialRecord['topic'])=>topic?.childCount?topic.parentRenderId?35:70:10;
const edgePriority=(line:AuthoredSpatialEdge['line'])=>line==='dashed'?40:25;

/** Update selection on a composed scene. Geometry and the validated graph are shared and must be
 * treated as read-only; the state-bearing node and edge objects are fresh on every call. */
export function selectAuthoredSpatial(scene:Scene,selection:AuthoredSelection):Scene;
export function selectAuthoredSpatial(scene:AuthoredCanvasFrame,selection:AuthoredSelection):AuthoredCanvasFrame;
export function selectAuthoredSpatial(scene:AuthoredCanvasFrame,selection:AuthoredSelection):AuthoredCanvasFrame{
  const nodes=scene.projection.nodes.map(node=>{
    if(node.kind!=='record')return {...node};
    const active=isSelected(selection,node.nodeDisplayId,node.entityId);
    return {...node,state:active?'selected' as const:'default' as const,priority:active?100:recordPriority(node.topic)};
  });
  const edges=scene.projection.edges.map(edge=>{
    const active=isSelected(selection,edge.nodeDisplayId,edge.participantId);
    return {...edge,state:active?'active' as const:'default' as const,priority:active?100:edgePriority(edge.line)};
  });
  return {...scene,projection:{...scene.projection,nodes,edges}};
}

/** Full layer projection and style resolver for one snapshot. Neither depends
 * on selection, zoom, visibility overrides or an in-progress style edit. */
export interface AuthoredRenderRegistry {
  readonly projection:AuthoredGraphProjection;
  readonly styles:PreparedAuthoredStyles;
}
type SpatialBase=Omit<Extract<PreparedAuthoredSpatial,{status:'authored'}>,'layout'>;
export type ReusableAuthoredLayout=Pick<Extract<PreparedAuthoredSpatial,{status:'authored'}>,'status'|'layoutKey'|'layout'>;
export type AuthoredLayoutPlan=
  |Exclude<PreparedAuthoredSpatial,{status:'authored'}>
  |{status:'authored';base:SpatialBase;registry:AuthoredRenderRegistry;
    layoutNow:()=>AuthoredDisplayLayout|undefined;
    layout:(previous?:ReusableAuthoredLayout)=>Promise<AuthoredDisplayLayout>};

/** Build the immutable inputs before scheduling layout. A render that already
 * has a matching layout can consume the new data without a pending frame. */
export function planAuthoredSpatial(input:PrepareAuthoredSpatialInput):AuthoredLayoutPlan{
  const view=structuredClone(input.view);
  const sourceMap=(input.snapshot as Partial<GraphSnapshot>).sources;
  const snapshot:AuthoredDisplayGraph&{sources?:GraphSnapshot['sources']}={records:structuredClone(input.snapshot.records),relations:structuredClone(input.snapshot.relations),
    ...(sourceMap?{sources:structuredClone(sourceMap)}:{})};
  const full=projectAuthoredView(view,snapshot,{includeHiddenLayers:true,includeCollapsedTopics:true});
  if(full.status!=='authored')return full;
  const spatial=structuredClone(input.spatial??parseSpatialConfig(view));
  if(!Number.isFinite(spatial.unitScale)||spatial.unitScale<=0)throw Error('spatial unitScale must be positive');
  const visuals=structuredClone(input.visuals??parseVisuals(view));
  const presentation=structuredClone(input.presentation??resolvePresentation(input.schema,view));
  const styles=prepareAuthoredStyles(view,snapshot,{schema:input.schema});
  const resolvedLabels=resolveAuthoredLayoutLabels(full.config.layers,full.projection,snapshot,presentation,styles,input.schema);
  const labelMetrics=input.labelMetrics??(input.measureLabels?input.measureLabels(resolvedLabels):resolvedLabels);
  const task={viewId:view.id,config:full.config,graph:full.projection,unitScale:spatial.unitScale,labels:labelMetrics};
  const {layoutKey,layoutNow,layout}=bindAuthoredLayout(task);
  const base:SpatialBase={status:'authored',view,snapshot,config:full.config,layoutKey,unitScale:spatial.unitScale,visuals,presentation};
  return {status:'authored',base,registry:{projection:full.projection,styles},layoutNow,layout};
}

type LayerPlacement=Exclude<PreparedAuthoredSpatial,{status:'authored'}>|
  {status:'authored';unitScale:number;layout:Pick<AuthoredDisplayLayout,'nodePositions'>};

type LayerGeometryInput=Pick<PrepareAuthoredSpatialInput,'view'|'snapshot'|'schema'>;

/** Synchronous validation for a stored coordinate read. Project the complete
 * view including hidden layers and partial relations. The returned geometry
 * owns its display data and never retains the workspace graph or a solver. */
export function inspectAuthoredLayerGeometry({view,snapshot,schema}:LayerGeometryInput){
  const full=projectAuthoredView(view,snapshot,{includeHiddenLayers:true,includeCollapsedTopics:true});
  if(full.status!=='authored')return full;
  const {unitScale}=parseSpatialConfig(view);
  parseVisuals(view);
  resolvePresentation(schema,view);
  if(Object.hasOwn(view,AUTHORED_STYLES_KEY))checkAuthoredStyles(view[AUTHORED_STYLES_KEY]);
  return {...full,unitScale};
}

/** A project transaction needs the pre-edit node coordinates to pin the layer
 * transforms. With every displayed record already positioned on a manual
 * layer, neither hub placement nor label refinement can change those points.
 * Preserve the complete solver and refinement for any unconstrained layer. */
export async function prepareAuthoredLayerPositions(input:LayerGeometryInput,arrangement?:unknown):Promise<LayerPlacement>{
  if(arrangement!==undefined){
    const full=inspectAuthoredLayerGeometry(input);
    if(full.status!=='authored')return full;
    const nodePositions=readArrangement(arrangement,input.view.id,full.unitScale,full.config);
    if(!nodePositions)throw Error('节点的当前排布已变化，请重新移动');
    return {status:'authored',unitScale:full.unitScale,layout:{nodePositions}};
  }
  const {view}=input;
  const config=view[AUTHORED_DISPLAY_KEY];
  if(Object.hasOwn(view,AUTHORED_DISPLAY_KEY)&&checkAuthoredDisplay(config)&&allDisplaysPositioned(config)){
    const full=inspectAuthoredLayerGeometry(input);
    if(full.status!=='authored')return full;
    const raw=layoutWithoutSolver(view.id,full.config,full.projection);
    if(raw)return {status:'authored',unitScale:full.unitScale,layout:{nodePositions:raw.nodePositions}};
  }
  const prepared=await prepareAuthoredSpatial(input);
  if(prepared.status!=='authored')return prepared;
  return {status:'authored',unitScale:prepared.unitScale,layout:{nodePositions:prepared.layout.nodePositions}};
}

/** Prepare a frozen view/graph snapshot and run ELK once for all author layers, including hidden ones. */
export async function prepareAuthoredSpatial(input:PrepareAuthoredSpatialInput):Promise<PreparedAuthoredSpatial>{
  const plan=planAuthoredSpatial(input);
  if(plan.status!=='authored')return plan;
  const previous=input.reuseLayoutFrom;
  return {...plan.base,layout:await plan.layout(previous?.status==='authored'?previous:undefined)};
}

/** Apply session filters and selection to an existing prepared layout without running ELK again. */
export function composePreparedAuthoredSpatial(prepared:PreparedAuthoredSpatial,
  options:AuthoredSpatialOptions={}):AuthoredSpatialResult {
  if(prepared.status!=='authored')return prepared;
  const authored=projectAuthoredView(prepared.view,prepared.snapshot,options);
  if(authored.status!=='authored')throw Error('prepared authored view is no longer available');
  return composeFrame(prepared,authored,options);
}

/** Only for a completed layout and the exact display snapshot it was
 * prepared with. A frame owns its projection but carries no editable config. */
export function composeAuthoredCanvasFrame(prepared:Extract<PreparedAuthoredSpatial,{status:'authored'}>,
  options:AuthoredSpatialOptions={}):AuthoredCanvasFrame{
  const authored=projectCheckedDisplays(prepared.view.id,prepared.config,prepared.snapshot,options);
  const {config,...frame}=composeFrame(prepared,authored,options);
  return frame;
}

function composeFrame(prepared:Extract<PreparedAuthoredSpatial,{status:'authored'}>,
  authored:ReturnType<typeof projectCheckedDisplays>,options:AuthoredSpatialOptions):Scene{
  const {config,projection:graph,issues}=authored;
  // Explicit depth signals are honored first; only when neither is present does the plan fall back
  // to the deterministic author-order depth. This keeps the authored V3 layer depth field and the
  // runtime `layerDepths` override working while an un-configured view still derives layer distance.
  const savedDepths=options.useAuthoredLayerDepth?inspectAuthoredLayerDepths(config):undefined;
  if(savedDepths?.issues.length)throw Error(`invalid authored layer depth: ${JSON.stringify(savedDepths.issues)}`);
  const layerIds=new Set(config.layers.map(layer=>layer.id));
  if(options.layerDepths!==undefined){
    if(!options.layerDepths||typeof options.layerDepths.entries!=='function')throw Error('layer depths must be a map');
    for(const [id,depth] of options.layerDepths){
      if(!layerIds.has(id))throw Error(`layer depth references unknown layer ${id}`);
      if(typeof depth!=='number'||!Number.isFinite(depth))throw Error(`layer depth for ${id} must be finite`);
    }
  }
  const savedSpaces=options.useAuthoredLayerSpace?inspectAuthoredLayerSpaces(config):undefined;
  if(savedSpaces?.issues.length)throw Error(`invalid authored layer space: ${JSON.stringify(savedSpaces.issues)}`);
  if(options.layerSpaces!==undefined){
    if(!options.layerSpaces||typeof options.layerSpaces.entries!=='function')throw Error('layer spaces must be a map');
    for(const [id,space] of options.layerSpaces){
      if(!layerIds.has(id))throw Error(`layer space references unknown layer ${id}`);
      if(typeof space.scale!=='number'||!Number.isFinite(space.scale)||space.scale<=0)throw Error(`layer scale for ${id} must be positive`);
      if(typeof space.originX!=='number'||!Number.isFinite(space.originX))throw Error(`layer origin x for ${id} must be finite`);
      if(typeof space.originY!=='number'||!Number.isFinite(space.originY))throw Error(`layer origin y for ${id} must be finite`);
    }
  }
  const depthOf=(layerId:string):number|undefined=>{
    if(options.layerDepths!==undefined)return options.layerDepths.get(layerId)??0;
    if(savedDepths!==undefined)return savedDepths.depths.get(layerId)??0;
    return undefined;
  };
  const spaceOf=(layerId:string):AuthoredLayerSpace|undefined=>{
    if(options.layerSpaces!==undefined)return options.layerSpaces.get(layerId);
    if(savedSpaces!==undefined)return savedSpaces.spaces.get(layerId);
    return undefined;
  };
  const positions=new Map([...prepared.layout.positionsByRenderId].map(([id,point])=>[id,{...point}]));
  const nodePositions=new Map([...prepared.layout.nodePositions].map(([id,point])=>[id,{...point}]));
  // Stable per-layer mapping: a layer's scale/origin come from its persisted space when present,
  // otherwise from an adaptive, deterministic normalization of its content extent. Once persisted
  // (on the first layout edit) they never change, so moving one display never rescales or recentres
  // its layer; an un-configured view still reproduces the same world on every read and reopen.
  const plan=deriveAuthoredLayerPlan(prepared.config,prepared.layout,prepared.unitScale,depthOf,spaceOf);
  const transformOf=(layerId:string)=>{
    const transform=plan.transforms.get(layerId);
    return transform??{scale:prepared.unitScale,originX:0,originY:0,depth:0,worldExtent:0};
  };
  const world=(point:Position,layerId:string):Vec3=>{
    const t=transformOf(layerId);
    return [t.originX+point.x*t.scale,t.originY-point.y*t.scale,t.depth];
  };
  const positionOf=(id:string,layerId:string):Vec3=>{
    const point=positions.get(id);
    if(!point)throw Error(`missing prepared position ${id}`);
    return world(point,layerId);
  };
  const children=topicChildren(config.nodeDisplays);
  const topics=children.size?new Map(config.nodeDisplays.map(n=>[n.id,n])):undefined;
  const visible=topics?new Set(graph.nodes.flatMap(n=>n.kind==='record'?[n.nodeDisplayId]:[])):undefined;
  // Visible collapsed branches are disjoint. Visit their hidden displays
  // once, counting through any nested folds just like the branch inspector.
  const countFolded=(group:readonly string[])=>{
    const queue=[...group];
    for(let i=0;i<queue.length;i++){
      const nested=children.get(queue[i]!);
      if(nested)for(const id of nested)queue.push(id);
    }
    return queue.length;
  };
  const nodes:(AuthoredSpatialRecord|AuthoredSpatialHub)[]=graph.nodes.map(node=>{
    const position=positionOf(node.renderId,node.layerId);
    if(node.kind==='record'){
      const record=prepared.snapshot.records.get(node.entityId),active=isSelected(options,node.nodeDisplayId,node.entityId);
      const display=topics?.get(node.nodeDisplayId),parent=display?.mailuoParentDisplayId;
      const group=children.get(node.nodeDisplayId);
      const foldedCount=group&&display?.mailuoCollapsed&&!group.some(id=>visible?.has(id))?countFolded(group):0;
      const topic=parent||group?{
        ...(parent&&{parentRenderId:JSON.stringify(['node-display',node.viewId,parent])}),
        childCount:group?.length??0,
        collapsed:foldedCount>0,foldedCount,
      }:undefined;
      return {...(topic&&{topic}),renderId:node.renderId,entityId:node.entityId,kind:'record',viewId:node.viewId,nodeDisplayId:node.nodeDisplayId,
        position,anchorPosition:[...position],layerId:node.layerId,semanticLevel:0,visualType:record?.typeId??'unknown',
        state:active?'selected':'default',priority:active?100:recordPriority(topic),anchorIds:[],emphasis:0,
        reviewWeight:resolveReviewWeight(record,prepared.presentation),
    ...(prepared.layout.labelPlacements?.get(node.renderId)?{labelPlacement:prepared.layout.labelPlacements.get(node.renderId)!.side}:{})};
    }
    const members=prepared.layout.hubMembers.get(node.renderId);
    if(!members)throw Error(`missing prepared hub members ${node.renderId}`);
    return {renderId:node.renderId,kind:'aggregate',viewId:node.viewId,displayId:node.displayId,relationId:node.relationId,
      memberRenderIds:[...members],visibleMemberRenderIds:[...node.memberRenderIds],position,anchorPosition:[...position],layerId:node.layerId,semanticLevel:0,
      visualType:'aggregate',state:'aggregate',priority:20,anchorIds:[],emphasis:0,reviewWeight:1};
  });
  const edges:AuthoredSpatialEdge[]=graph.edges.map(edge=>{
    const entity=prepared.snapshot.relations.get(edge.relationId);
    const semantic=edge.semanticId?entity?.mailuoSemantics?.items.find(item=>item.id===edge.semanticId):undefined;
    const relation=semantic?{id:edge.relationId,typeId:semantic.relationTypeId,schemaVersion:semantic.schemaVersion,
      fields:semantic.fields,roles:semantic.roles}:entity;
    const rule=relation?prepared.visuals.relationTypes?.[relation.typeId]:undefined;
    const fallback=prepared.visuals.defaultEdge??{},active=isSelected(options,edge.nodeDisplayId,edge.participantId);
    const line=rule?.line??fallback.line??(isDashedRelationStatus(relation,prepared.presentation)?'dashed':'solid');
    const edgeLabelPlacement=prepared.layout.edgeLabelPlacements?.get(edge.renderId);
    if(edgeLabelPlacement&&(!Number.isFinite(edgeLabelPlacement.t)||edgeLabelPlacement.t<0||edgeLabelPlacement.t>1||
      (edgeLabelPlacement.side!=='above'&&edgeLabelPlacement.side!=='below')))throw Error(`invalid edge label placement for ${edge.renderId}`);
    return {renderId:edge.renderId,relationId:edge.relationId,endpointRenderIds:[edge.source,edge.target],
      viewId:edge.viewId,layerId:edge.layerId,displayId:edge.displayId,branchId:edge.branchId,role:edge.role,
      participantId:edge.participantId,nodeDisplayId:edge.nodeDisplayId,visualType:relation?.typeId??'unknown',
      ...(edge.semanticId?{semanticId:edge.semanticId}:{}),
      ...(edge.visibleSemanticIds?{visibleSemanticIds:edge.visibleSemanticIds}:{}),
      ...(edge.partial?{partial:structuredClone(edge.partial)}:{}),
      ...(edgeLabelPlacement?{edgeLabelPlacement:structuredClone(edgeLabelPlacement)}:{}),
      state:active?'active':'default',directed:rule?.directed??fallback.directed??false,line,
      dynamic:rule?.dynamic??fallback.dynamic??'none',priority:active?100:edgePriority(line)};
  });
  const layerVisible=(id:string,visible:boolean)=>(visible||(options.sessionRevealedLayerIds?.has(id)??false))&&
    !(options.sessionHiddenLayerIds?.has(id)??false);
  const projection:AuthoredSpatialProjection={nodes,edges,focusIds:[...(options.focusIds??[])],
    transitionMap:Object.fromEntries(nodes.map(node=>[node.renderId,node.renderId])),level:'overview',semanticZoom:options.semanticZoom,
    layers:config.layers.map(layer=>{
      const transform=transformOf(layer.id);
      return {id:layer.id,label:layer.name,depth:transform.depth,weightTarget:layerVisible(layer.id,layer.visible)?1:0,
        semanticLevel:'overview',localScale:transform.scale,origin:{x:transform.originX,y:transform.originY},worldExtent:transform.worldExtent};
    }),
    stems:[],researchCenter:plan.center,detailCenters:{}};
  return {status:'authored',config,graph,projection,positions,nodePositions,unitScale:prepared.unitScale,issues};
}

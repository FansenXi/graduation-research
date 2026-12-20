import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {DomainSchema,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {composeAuthoredCanvasFrame,composePreparedAuthoredSpatial,prepareAuthoredSpatial,selectAuthoredSpatial,
  type AuthoredSpatialResult,type PreparedAuthoredSpatial,type ReusableAuthoredLayout} from '../../../packages/spatial-engine/src/index.js';
import {layoutWithoutSolver,type Position} from '../../../packages/layout-engine/src/index.js';
import {allDisplaysPositioned} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import {explicitAuthoredLayerLayoutMode} from '../../../packages/view-engine/src/authored-layer-layout.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import {measureAuthoredLayoutLabels} from './authored-layout-measurement';
import type {PresentationConfig} from './presentation';
import {readExchange,type Workspace} from './workspace.js';
import {CanvasLayoutChannel,canvasLayoutTask,type PreparedLayout} from './canvas-layout-channel.js';
import {retainArrangement,rememberArrangement,placedArrangement,type PlacedCanvas} from './canvas-arrangement.js';
import {planCanvas,type CanvasPlan} from './visibility-plan.js';
import type {EditorPanelData} from './editor-panel-data.js';

export type DisplayScope=ReadonlyMap<string,ReadonlySet<string>>;

// A normal selection creates fresh empty sets. They impose no visibility
// changes. A layer mapped to an empty set, or an explicit empty relation
// filter within that layer, still suppresses its displays.
function projectionScope(layers?:ReadonlySet<string>,nodes?:DisplayScope,relations?:ReadonlySet<string>,revealed?:ReadonlySet<string>){
  return {
    selectedLayerIds:layers?.size?layers:undefined,
    sessionNodeDisplayIdsByLayer:nodes?.size?nodes:undefined,
    relationIds:nodes?.size?relations:undefined,
    revealedNodeDisplayIds:revealed?.size?revealed:undefined,
  };
}

/** Resolve the mask against the same immutable view that is going to be projected.
 * Unlisted layers keep the regular visibility policy. A missing participant is
 * filtered here, never removed from the prepared registry or its diagnostic data. */
function displayFilters(prepared:PreparedAuthoredSpatial,byLayer?:DisplayScope,relations?:ReadonlySet<string>){
  if(prepared.status!=='authored'||!byLayer?.size)return {};
  const visibleNodeDisplayIds=new Set(prepared.config.nodeDisplays
    .filter(node=>byLayer.get(node.layerId)?.has(node.id)??true).map(node=>node.id));
  // A single search hit must not create a fan of dangling partial branches.
  // Keep ordinary layer projection unchanged, including genuinely partial relations.
  const visibleRelationDisplayIds=relations??new Set(prepared.config.relationDisplays.filter(display=>
    !byLayer.has(display.layerId)||display.branches.every(branch=>visibleNodeDisplayIds.has(branch.nodeDisplayId))
  ).map(display=>display.id));
  return {visibleNodeDisplayIds,visibleRelationDisplayIds};
}

type LayoutState={scope:string;prepared?:PreparedAuthoredSpatial;error?:string};
/** The `authored` variant of a composed scene (the only variant these hooks surface). */
export type AuthoredScene=Extract<AuthoredSpatialResult,{status:'authored'}>;

// The per-layer world transform is stable by construction: a layer's scale/origin come from its
// persisted `mailuoLayerSpace` when present, otherwise from an adaptive normalization of its content
// extent, and only the layer *depth* varies separately (explicit authored depth, or the fixed
// author-order spacing). Once the space is persisted (on the first layout edit) it never depends on
// node positions, selection, the wheel or the window, so moving one display never rescales or
// recentres its layer, and reopening the same view reproduces the same world positions.

export function useAuthoredCanvas(
  scope:string|undefined,view:ViewDefinition|undefined,snapshot:GraphSnapshot|undefined,
  presentation:PresentationConfig|undefined,selectedId:string,revealLayerId?:string,layers?:ReadonlySet<string>,schema?:DomainSchema,
  nodes?:DisplayScope,relations?:ReadonlySet<string>,revealed?:ReadonlySet<string>,
){
  const {selectedLayerIds,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds}=projectionScope(layers,nodes,relations,revealed);
  const [layout,setLayout]=useState<LayoutState>();
  const previous=useRef<{scope:string;prepared:PreparedAuthoredSpatial}|undefined>(undefined);
  useEffect(()=>{
    if(!scope||!view||!snapshot)return;
    let active=true;
    void prepareAuthoredSpatial({view,snapshot,presentation,schema,measureLabels:measureAuthoredLayoutLabels,
      reuseLayoutFrom:previous.current?.scope===scope?previous.current.prepared:undefined}).then(prepared=>{
      if(active){previous.current={scope,prepared};setLayout({scope,prepared});}
    },error=>{
      if(active)setLayout({scope,error:String(error)});
    });
    return ()=>{active=false;};
  },[scope,view,snapshot,presentation,schema]);
  const prepared=layout?.scope===scope?layout?.prepared:undefined;
  const visibility=useMemo(()=>{
    if(!view)return;
    const live=inspectAuthoredDisplay(view);
    if(live.status!=='authored')return;
    return {
      sessionHiddenLayerIds:new Set([
        ...live.config.layers.filter(layer=>!layer.visible&&layer.id!==revealLayerId&&!selectedLayerIds?.has(layer.id)).map(layer=>layer.id),
        ...(prepared?.status==='authored'?prepared.config.layers.filter(layer=>!live.config.layers.some(current=>current.id===layer.id)).map(layer=>layer.id):[]),
      ]),
      sessionRevealedLayerIds:new Set(live.config.layers.filter(layer=>layer.visible||layer.id===revealLayerId||selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
    };
  },[view,revealLayerId,selectedLayerIds,prepared]);
  const unselectedScene=useMemo(()=>{
    if(!prepared||!visibility)return;
    const result=composePreparedAuthoredSpatial(prepared,{revealedNodeDisplayIds,...visibility,...displayFilters(prepared,sessionNodeDisplayIdsByLayer,relationIds)});
    return result.status==='authored'?result:undefined;
  },[prepared,visibility,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds]);
  const scene=useMemo(()=>unselectedScene&&selectedId?selectAuthoredSpatial(unselectedScene,{selectedId}):unselectedScene,
    [unselectedScene,selectedId]);
  return {scene,error:layout?.scope===scope?layout?.error:undefined};
}

type VersionedLayout={scope:string;value:ReusableAuthoredLayout};

// In a named layer or focused neighbourhood the reader assigns each marker, junction
// and route its own slot. Only peer order comes from authored coordinates.
// Leave unplaced peers in display order after them. A topic tree needs
// its real branch geometry, as do all previews without a concrete subject.
function previewOrder(plan:CanvasPlan['plan']){
  const {config,view}=plan.base;
  if(config.nodeDisplays.some(n=>n.mailuoParentDisplayId)||allDisplaysPositioned(config))return;
  const automatic=new Set(config.layers.filter(l=>explicitAuthoredLayerLayoutMode(l)==='auto').map(l=>l.id));
  const nodePositions=new Map<string,Position>();
  for(const n of config.nodeDisplays)if(n.position&&!automatic.has(n.layerId))nodePositions.set(n.id,n.position);
  const positions=new Map<string,Position>();
  for(const n of plan.registry.projection.nodes)if(n.kind==='record'){
    const point=nodePositions.get(n.nodeDisplayId);
    if(point)positions.set(n.renderId,point);
  }
  const ordered=[...config.nodeDisplays].sort((left,right)=>{
    const a=nodePositions.get(left.id),b=nodePositions.get(right.id);
    return a&&b?a.x-b.x||b.y-a.y:a?-1:b?1:0;
  });
  const layout=layoutWithoutSolver(view.id,{
    layers:config.layers.map(layer=>({...layer,mailuoLayoutMode:'manual' as const})),
    nodeDisplays:ordered.map((node,x)=>({...node,position:{x,y:0}})),
  },plan.registry.projection);
  return layout&&{layout,positions,nodePositions};
}

/** Reuse geometry by layout key. A shared style resolver also requires
 * the same graph, display identities and style inputs in this view. */
export function useVersionedAuthoredCanvas(scope:string|undefined,workspace:Workspace|undefined,revision:number,
  data:EditorPanelData|undefined,selectedId:string,revealLayerId?:string,layers?:ReadonlySet<string>,
  nodes?:DisplayScope,relations?:ReadonlySet<string>,revealed?:ReadonlySet<string>,usePreviewOrder=false,localSession?:string,restoring=false){
  const {selectedLayerIds,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds}=projectionScope(layers,nodes,relations,revealed);
  const [layout,setLayout]=useState<VersionedLayout>();
  const channel=useRef<CanvasLayoutChannel|undefined>(undefined);
  useEffect(()=>{
    if(!scope||typeof Worker==='undefined')return;
    const owner=new CanvasLayoutChannel(()=>new Worker(new URL('./canvas-layout.worker.ts',import.meta.url),{type:'module'}));
    channel.current=owner;
    return ()=>{channel.current=undefined;owner.close();};
  },[scope]);
  const [failure,setFailure]=useState<{token:object;message:string}>();
  const committed=useRef<PlacedCanvas|undefined>(undefined);
  // Keep just the last automatic coordinates displaced by a structural edit.
  // An explicit change to automatic mode must still run the solver.
  const previousAutomatic=useRef<ReturnType<typeof placedArrangement>>(undefined);
  const preview=useRef<{scope:string;token:object;prepared:PreparedLayout}|undefined>(undefined);
  const request=useMemo(()=>{
    if(!scope||!workspace||!data)return;
    try{
      const next=planCanvas(scope,workspace,data,measureAuthoredLayoutLabels,committed.current);
      if(next){
        const pending=preview.current;
        const prepared=pending?.scope===scope&&pending.prepared.key===next.plan.base.layoutKey?pending.prepared:undefined;
        const last=committed.current;
        const same=last?.scope===scope&&last.plan.base.layoutKey===next.plan.base.layoutKey;
        const retained=same?last.retained?last.placed:undefined:retainArrangement(next,last,localSession,restoring?previousAutomatic.current:undefined);
        return {next,plan:next.plan,token:{},prepared,retained};
      }
    }catch(error){return {error:String(error)};}
  },[scope,workspace,revision,data,workspace?.view,workspace?.presentation,localSession,restoring]);
  const plan=request?.plan;
  const previous=layout?.scope===scope?layout?.value:undefined;
  // A local layout finishes in the render that publishes the edit and
  // never goes through setLayout. Keep its geometry with the committed
  // plan so toggling visibility does not lay out hidden layers again.
  const last=committed.current;
  const cached=request?.retained??(plan&&last?.scope===scope&&last?.plan.base.layoutKey===plan.base.layoutKey?last.placed:
    plan&&previous?.layoutKey===plan.base.layoutKey?previous.layout:request?.prepared?.layout);
  // A completely local placement can be published with the edited data.
  // Keep expensive or solver-dependent layout outside the render phase.
  const immediate=useMemo(()=>{
    if(!plan||cached)return;
    try{
      const placed=plan.layoutNow();
      if(placed)return {layout:placed};
    }catch(error){return {error:String(error)};}
  },[plan,cached]);
  const placed=cached??immediate?.layout;
  // Reading order never enters the committed layout cache or the editor's
  // position maps. Returning from a full view must reproduce the same order.
  const order=useMemo(()=>usePreviewOrder&&plan&&!immediate?.error?previewOrder(plan):undefined,[usePreviewOrder,plan,immediate]);
  const displayLayout=order?.layout??placed;
  const hit=!!displayLayout;
  // Never publish speculative inputs or a stale async result to a new render.
  useLayoutEffect(()=>{
    if(preview.current?.token!==request?.token)preview.current=undefined;
    const prior=committed.current;
    if(!scope||prior&&prior.scope!==scope)previousAutomatic.current=undefined;
    else if(prior?.retained&&!request?.retained)previousAutomatic.current=placedArrangement(prior);
    committed.current=placed&&request?.next?{...request.next,placed,retained:!!request.retained}:undefined;
  },[placed,request,scope]);
  function editArrangement(current:Workspace,unplacedLayer?:string){
    const source=committed.current;
    if(current!==workspace||!source?.retained||source.plan!==plan||order)return;
    if(unplacedLayer){
      const layer=source.plan.base.config.layers.find(item=>item.id===unplacedLayer);
      if(!layer||layer.mailuoLayoutMode==='auto'||Object.hasOwn(layer,'mailuoLayerSpace'))return;
    }
    return placedArrangement(source,current.view.id);
  }
  function saveArrangement(){
    if(localSession&&committed.current?.scope===scope)rememberArrangement(localSession,committed.current);
  }
  function prepareAutomatic(layerId:string){
    const source=committed.current,owner=channel.current;
    if(!owner||!window.requestIdleCallback||!source||!scope||source.scope!==scope||source.plan!==request?.plan)return;
    const {token}=request;
    let entry:typeof preview.current;
    // Give the dialog and pending input priority, but don't depend on another
    // frame or pointer event to start the worker on an otherwise still page.
    const idle=window.requestIdleCallback(()=>{
      if(committed.current!==source||channel.current!==owner)return;
      const prepared=owner.prepareAutomatic(source,layerId);
      if(prepared)preview.current=entry={scope,token,prepared};
    },{timeout:32});
    return ()=>{
      window.cancelIdleCallback(idle);
      if(preview.current===entry)preview.current=undefined;
    };
  }
  useEffect(()=>{
    if(!scope){
      setLayout(undefined);setFailure(undefined);return;
    }
    if(!request?.plan||hit||immediate?.error)return;
    const {plan,next}=request,owner=channel.current;
    let active=true;
    // The effect owns scheduling. A superseded scope or revision cannot
    // publish either a layout or an error over the new request.
    const job=request.prepared?.result??(owner&&next?owner.run(plan.base.layoutKey,()=>canvasLayoutTask(next)):undefined);
    const work=job?job.then(value=>value||!active?value:plan.layout(previous)):plan.layout(previous);
    void work.then(value=>{
      if(active&&value)setLayout({scope,value:{status:'authored',layoutKey:plan.base.layoutKey,layout:value}});
    },error=>{if(active)setFailure({token:request.token,message:String(error)});});
    return ()=>{active=false;owner?.cancelWaiting();};
  },[scope,request,hit,previous,immediate]);
  const unselectedScene=useMemo(()=>{
    if(!plan||!displayLayout)return;
    const prepared={...plan.base,layout:displayLayout};
    const config=prepared.config;
    const isV3=readExchange(workspace?.exchangeState)?.formatVersion==='0.5.3';
    const frame=composeAuthoredCanvasFrame(prepared,{revealedNodeDisplayIds,
      ...displayFilters(prepared,sessionNodeDisplayIdsByLayer,relationIds),
      useAuthoredLayerDepth:isV3,useAuthoredLayerSpace:isV3,
      sessionHiddenLayerIds:new Set(config.layers.filter(layer=>!layer.visible&&layer.id!==revealLayerId&&!selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
      sessionRevealedLayerIds:new Set(config.layers.filter(layer=>layer.visible||layer.id===revealLayerId||selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
    });
    return order?{...frame,positions:order.positions,nodePositions:order.nodePositions}:frame;
  },[workspace,plan,displayLayout,order,revealLayerId,selectedLayerIds,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds]);
  const scene=useMemo(()=>unselectedScene&&selectedId?selectAuthoredSpatial(unselectedScene,{selectedId}):unselectedScene,
    [unselectedScene,selectedId]);
  const error=request?.error??immediate?.error??(failure&&failure.token===request?.token?failure.message:undefined);
  return {scene,error,registry:plan?.registry,readingOrderOnly:!!order,refreshing:!scene&&!error&&!!previous,prepareAutomatic,saveArrangement,editArrangement};
}

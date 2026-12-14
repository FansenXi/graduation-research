import {useEffect,useMemo,useRef,useState} from 'react';
import type {DomainSchema,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {composePreparedAuthoredSpatial,prepareAuthoredSpatial,type AuthoredSpatialResult,type PreparedAuthoredSpatial} from '../../../packages/spatial-engine/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import {measureAuthoredLayoutLabels} from './authored-layout-measurement';
import type {PresentationConfig} from './presentation';
import {captureWorkspaceProjection,type Workspace} from './workspace.js';

export type DisplayScope=ReadonlyMap<string,ReadonlySet<string>>;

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
  presentation:PresentationConfig|undefined,selectedId:string,revealLayerId?:string,selectedLayerIds?:ReadonlySet<string>,schema?:DomainSchema,
  sessionNodeDisplayIdsByLayer?:DisplayScope,relationIds?:ReadonlySet<string>,revealedNodeDisplayIds?:ReadonlySet<string>,
){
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
  const scene=useMemo(()=>{
    if(!prepared||!visibility)return;
    const result=composePreparedAuthoredSpatial(prepared,{selectedId,revealedNodeDisplayIds,...visibility,...displayFilters(prepared,sessionNodeDisplayIdsByLayer,relationIds)});
    return result.status==='authored'?result:undefined;
  },[prepared,visibility,selectedId,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds]);
  return {scene,error:layout?.scope===scope?layout?.error:undefined};
}

type VersionedProjection=Awaited<ReturnType<typeof captureWorkspaceProjection>>;
type VersionedLayout={scope:string;workspace:Workspace;revision:number;projection?:VersionedProjection;prepared?:PreparedAuthoredSpatial;error?:string};
/** Read all projection inputs from one validated session; pass the app's edit revision. */
export function useVersionedAuthoredCanvas(scope:string|undefined,workspace:Workspace|undefined,revision:number,selectedId:string,revealLayerId?:string,selectedLayerIds?:ReadonlySet<string>,
  sessionNodeDisplayIdsByLayer?:DisplayScope,relationIds?:ReadonlySet<string>,revealedNodeDisplayIds?:ReadonlySet<string>){
  const [layout,setLayout]=useState<VersionedLayout>();
  const previous=useRef<{scope:string;prepared:PreparedAuthoredSpatial}|undefined>(undefined);
  useEffect(()=>{
    if(!scope||!workspace)return;
    let active=true;
    void (async()=>{
      const projection=await captureWorkspaceProjection(workspace);
      const prepared=await prepareAuthoredSpatial({view:projection.view,snapshot:projection.graph,presentation:projection.presentation,schema:projection.schema,
        measureLabels:measureAuthoredLayoutLabels,reuseLayoutFrom:previous.current?.scope===scope?previous.current.prepared:undefined});
      if(active){previous.current={scope,prepared};setLayout({scope,workspace,revision,projection,prepared});}
    })().catch(error=>{if(active)setLayout({scope,workspace,revision,error:String(error)});});
    return ()=>{active=false;};
  },[scope,workspace,revision]);
  const current=layout&&layout.scope===scope&&layout.workspace===workspace&&layout.revision===revision?layout:undefined;
  const scene=useMemo(()=>{
    if(!current?.prepared||!current.projection)return;
    const inspection=inspectAuthoredDisplay(current.projection.view);
    if(inspection.status!=='authored')return;
    const config=inspection.config;
    const isV3=current.projection.formatVersion==='0.5.3';
    const result=composePreparedAuthoredSpatial(current.prepared,{selectedId,revealedNodeDisplayIds,
      ...displayFilters(current.prepared,sessionNodeDisplayIdsByLayer,relationIds),
      useAuthoredLayerDepth:isV3,useAuthoredLayerSpace:isV3,
      sessionHiddenLayerIds:new Set(config.layers.filter(layer=>!layer.visible&&layer.id!==revealLayerId&&!selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
      sessionRevealedLayerIds:new Set(config.layers.filter(layer=>layer.visible||layer.id===revealLayerId||selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
    });
    return result.status==='authored'?result:undefined;
  },[current,selectedId,revealLayerId,selectedLayerIds,sessionNodeDisplayIdsByLayer,relationIds,revealedNodeDisplayIds]);
  // Only the previous scene of this exact session and view may remain
  // visible. The canvas stays inert until its replacement is ready.
  const refreshing=!current&&!!scope&&layout?.scope===scope&&layout.prepared?.status==='authored';
  return {scene,error:current?.error,refreshing};
}

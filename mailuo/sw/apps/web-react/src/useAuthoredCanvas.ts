import {useEffect,useMemo,useState} from 'react';
import type {GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {composePreparedAuthoredSpatial,prepareAuthoredSpatial,type PreparedAuthoredSpatial} from '../../../packages/spatial-engine/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import type {PresentationConfig} from './presentation';
import {captureWorkspaceProjection,type Workspace} from './workspace.js';

type LayoutState={scope:string;prepared?:PreparedAuthoredSpatial;error?:string};

export function useAuthoredCanvas(
  scope:string|undefined,view:ViewDefinition|undefined,snapshot:GraphSnapshot|undefined,
  presentation:PresentationConfig|undefined,selectedId:string,revealLayerId?:string,selectedLayerIds?:ReadonlySet<string>,
){
  const [layout,setLayout]=useState<LayoutState>();
  useEffect(()=>{
    if(!scope||!view||!snapshot)return;
    let active=true;
    void prepareAuthoredSpatial({view,snapshot,presentation}).then(prepared=>{
      if(active)setLayout({scope,prepared});
    },error=>{
      if(active)setLayout({scope,error:String(error)});
    });
    return ()=>{active=false;};
  },[scope,view,snapshot,presentation]);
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
    const result=composePreparedAuthoredSpatial(prepared,{selectedId,...visibility});
    return result.status==='authored'?result:undefined;
  },[prepared,visibility,selectedId]);
  return {scene,error:layout?.scope===scope?layout?.error:undefined};
}

type VersionedProjection=Awaited<ReturnType<typeof captureWorkspaceProjection>>;
type VersionedLayout={scope:string;workspace:Workspace;revision:number;projection?:VersionedProjection;prepared?:PreparedAuthoredSpatial;error?:string};
/** Read all projection inputs from one validated session; pass the app's edit revision. */
export function useVersionedAuthoredCanvas(scope:string|undefined,workspace:Workspace|undefined,revision:number,selectedId:string,revealLayerId?:string,selectedLayerIds?:ReadonlySet<string>){
  const [layout,setLayout]=useState<VersionedLayout>();
  useEffect(()=>{
    if(!scope||!workspace)return;
    let active=true;
    void (async()=>{
      const projection=await captureWorkspaceProjection(workspace);
      const prepared=await prepareAuthoredSpatial({view:projection.view,snapshot:projection.graph,presentation:projection.presentation});
      if(active)setLayout({scope,workspace,revision,projection,prepared});
    })().catch(error=>{if(active)setLayout({scope,workspace,revision,error:String(error)});});
    return ()=>{active=false;};
  },[scope,workspace,revision]);
  const current=layout&&layout.scope===scope&&layout.workspace===workspace&&layout.revision===revision?layout:undefined;
  const scene=useMemo(()=>{
    if(!current?.prepared||!current.projection)return;
    const inspection=inspectAuthoredDisplay(current.projection.view);
    if(inspection.status!=='authored')return;
    const config=inspection.config;
    const result=composePreparedAuthoredSpatial(current.prepared,{selectedId,
      useAuthoredLayerDepth:current.projection.formatVersion==='0.5.3',
      sessionHiddenLayerIds:new Set(config.layers.filter(layer=>!layer.visible&&layer.id!==revealLayerId&&!selectedLayerIds?.has(layer.id)).map(layer=>layer.id)),
      sessionRevealedLayerIds:new Set(config.layers.filter(layer=>layer.visible||layer.id===revealLayerId||selectedLayerIds?.has(layer.id)).map(layer=>layer.id))});
    return result.status==='authored'?result:undefined;
  },[current,selectedId,revealLayerId,selectedLayerIds]);
  return {scene,error:current?.error};
}

import {useEffect,useMemo,useState} from 'react';
import type {GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {composePreparedAuthoredSpatial,prepareAuthoredSpatial,type PreparedAuthoredSpatial} from '../../../packages/spatial-engine/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import type {PresentationConfig} from './presentation';

type LayoutState={scope:string;prepared?:PreparedAuthoredSpatial;error?:string};

export function useAuthoredCanvas(
  scope:string|undefined,view:ViewDefinition|undefined,snapshot:GraphSnapshot|undefined,
  presentation:PresentationConfig|undefined,selectedId:string,revealLayerId?:string,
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
        ...live.config.layers.filter(layer=>!layer.visible&&layer.id!==revealLayerId).map(layer=>layer.id),
        ...(prepared?.status==='authored'?prepared.config.layers.filter(layer=>!live.config.layers.some(current=>current.id===layer.id)).map(layer=>layer.id):[]),
      ]),
      sessionRevealedLayerIds:new Set(live.config.layers.filter(layer=>layer.visible||layer.id===revealLayerId).map(layer=>layer.id)),
    };
  },[view,revealLayerId,prepared]);
  const scene=useMemo(()=>{
    if(!prepared||!visibility)return;
    const result=composePreparedAuthoredSpatial(prepared,{selectedId,...visibility});
    return result.status==='authored'?result:undefined;
  },[prepared,visibility,selectedId]);
  return {scene,error:layout?.scope===scope?layout?.error:undefined};
}

import {useEffect, useRef, useState} from 'react';
import type {CameraRigLike, LabelRecord, QualityTier} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {NavigationSnapshot} from './navigation.js';
import {visualTokens} from '../visual-tokens.js';

export interface SpatialHudReadout {
  zoom:number;
  distance:number;
  fps:number;
  level:string;
  quality:QualityTier;
  layers:{id:string;label:string;weight:number;semanticLevel:string}[];
  navigation:NavigationSnapshot;
  entryLabel:string;
  breadcrumbLabels:string[];
  emphasizedLabels:string[];
  labels:number;
  interactive:boolean;
}

export interface SpatialHudProps {
  runtime:SpatialRuntime;
  camera:CameraRigLike|null;
  qualityTier:QualityTier;
  level:string;
  /** Reading preview only: the single layer the reading focus lives in (its label, never the bare id). */
  readingLayerId?:string|null|undefined;
  readingLayerLabel?:string|undefined;
  hasDetail:boolean;
  debugOpen:boolean;
  reducedMotion:boolean;
  throttleMs:number;
  getNavigation:()=>NavigationSnapshot;
  getLabels:()=>Map<string,LabelRecord>|null;
  onToggleDebug:()=>void;
  onFitMacro:()=>void;
  onEnterDetail:()=>void;
  onReturnToEntry:()=>void;
  /** Author-facing camera distance: parent applies it to the live rig (session only, never persisted here). */
  onSetDistance?:(distance:number)=>void;
}

const LEVEL_LABELS:Record<string,string>={'overview':'总体层','research':'研究层'};
const qualityLabel=(_tier:QualityTier)=>'精简';

function labelName(labels:Map<string,LabelRecord>|null,recordId:string|undefined,recordLabel?:(id:string)=>string|undefined):string{
  if(!recordId)return '';
  const record=labels?.get(`record:${recordId}`)??labels?.get(recordId);
  return record?.label??recordLabel?.(recordId)??recordId;
}

/**
 * Persistent HUD for the spatial canvas: layer weights, semantic zoom, fps, quality and the
 * overview / detail / return-to-entry controls plus the breadcrumb trail from the navigation model.
 * It polls shared mutable state on `motion.hudThrottleMs` instead of re-rendering per frame.
 */
export function SpatialHud(props:SpatialHudProps){
  const propsRef=useRef(props);
  propsRef.current=props;
  const [readout,setReadout]=useState<SpatialHudReadout>(()=>read());
  const [distanceDraft,setDistanceDraft]=useState<string>('');
  const distanceEditing=useRef(false);

  function read():SpatialHudReadout{
    const current=propsRef.current;
    const camera=current.camera;
    const state=camera?.getState()??null;
    const labels=current.getLabels();
    const recordLabel=current.runtime.adapter?.recordLabel;
    const navigation=current.getNavigation();
    const layerWeights=current.runtime.layerWeights;
    const layers=(current.runtime.projection?.layers??[]).map(layer=>({
      id:layer.id,
      label:layer.label??layer.id,
      weight:layerWeights.get(layer.id)??layer.weightTarget,
      semanticLevel:layer.semanticLevel,
    }));
    return {
      zoom:state?.zoom??0,
      distance:state?.distance??0,
      fps:current.runtime.stats.fps,
      level:current.level,
      quality:current.qualityTier,
      layers,
      navigation,
      entryLabel:labelName(labels,navigation.entry,recordLabel),
      breadcrumbLabels:navigation.breadcrumbs.slice(-4).map(id=>labelName(labels,id,recordLabel)),
      emphasizedLabels:navigation.emphasized.map(id=>labelName(labels,id,recordLabel)),
      labels:current.runtime.metrics.labels,
      interactive:!!camera,
    };
  }

  useEffect(()=>{
    const interval=Math.max(60,props.throttleMs);
    const timer=window.setInterval(()=>{
      const next=read();
      setReadout(next);
      if(!distanceEditing.current)setDistanceDraft(next.distance.toFixed(2));
    },interval);
    return ()=>window.clearInterval(timer);
    // `read` closes over propsRef only, so a single timer per throttle setting is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[props.throttleMs]);

  function commitDistance(){
    const value=Number.parseFloat(distanceDraft);
    if(Number.isFinite(value)&&value>0)props.onSetDistance?.(value);
    else if(!distanceEditing.current)setDistanceDraft(readout.distance.toFixed(2));
    distanceEditing.current=false;
  }

  // Reading preview: exactly one layer — the one the reading focus lives in — shown by its label, so the
  // temporarily revealed neighbouring layers are never listed (and a bare id never leaks into the HUD).
  // Editing keeps the authored multi-layer readout unchanged.
  const currentLayer=props.readingLayerId
    ? props.readingLayerLabel??readout.layers.find(layer=>layer.id===props.readingLayerId)?.label??'阅读图层'
    : props.runtime.adapter?.authoredLayers
      ? readout.layers.filter(layer=>layer.weight>.5).map(layer=>layer.label).join('、')||'图层已隐藏'
      : readout.layers.find(layer=>layer.semanticLevel===props.level)?.label??LEVEL_LABELS[props.level]??props.level;
  const hasGroups=props.runtime.projection?.nodes.some(node=>node.kind==='group')??false;
  return <div className="spatial-hud" data-spatial-ui="1" aria-label="三维视图控制">
    <div className="spatial-breadcrumb">
      <span aria-label="当前图层">当前图层 <strong>{currentLayer}</strong></span>
      {readout.entryLabel&&<span>入口 <strong>{readout.entryLabel}</strong></span>}
      {readout.breadcrumbLabels.length>1&&<span aria-label="访问路径">{readout.breadcrumbLabels.join(' › ')}</span>}
      {readout.entryLabel&&<button type="button" onClick={props.onReturnToEntry} title="返回进入研究层时的宏观对象">返回入口</button>}
    </div>
    <div className="spatial-controls">
      <button type="button" data-active={readout.level==='overview'} onClick={props.onFitMacro} disabled={!readout.interactive}>总体</button>
      {props.hasDetail&&<button type="button" data-active={readout.level!=='overview'} onClick={props.onEnterDetail} disabled={!readout.interactive}>细节</button>}
      {props.onSetDistance&&<label className="spatial-distance">
        <span>相机距离</span>
        <input
          type="number"
          step="any"
          min="0.01"
          inputMode="decimal"
          aria-label="相机距离"
          value={distanceDraft}
          onChange={event=>{distanceEditing.current=true;setDistanceDraft(event.target.value);}}
          onBlur={commitDistance}
          onKeyDown={event=>{if(event.key==='Enter'){(event.target as HTMLInputElement).blur();}}}
          disabled={!readout.interactive}
        />
      </label>}
      <button type="button" data-active={props.debugOpen} onClick={props.onToggleDebug}>调试</button>
      {props.reducedMotion&&<span className="spatial-readout">减弱动效</span>}
    </div>
    {props.debugOpen?<div className="spatial-layer-legend" aria-label="图层权重">
      {readout.layers.map(layer=><span key={layer.id} title={`${layer.id} · ${layer.semanticLevel}`}>
        <i style={{background:layer.semanticLevel==='overview'?visualTokens.color.layer.overview:visualTokens.color.layer.research}}/>
        {layer.label} {layer.weight.toFixed(2)}
      </span>)}
      <span>{readout.labels} 标签 · {readout.zoom.toFixed(2)}× · {readout.fps.toFixed(0)} fps · {qualityLabel(readout.quality)}</span>
    </div>:<div className="spatial-layer-legend canvas-key" aria-label="画布图例">
      <span><i data-mark="record"/>记录</span>
      {hasGroups&&<span><i data-mark="group"/>分组或锚点</span>}
      <span><i data-mark="relation"/>关系线可点选</span>
    </div>}
  </div>;
}

/** Exposed for integration checks: the HUD never throws when the runtime is still empty. */
export {LEVEL_LABELS};

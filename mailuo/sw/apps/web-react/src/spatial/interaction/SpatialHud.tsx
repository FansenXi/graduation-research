import {useEffect, useLayoutEffect, useId, useMemo, useRef, useState} from 'react';
import type {CameraRigLike, LabelRecord, QualityTier, SpatialAdapterResult} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {NavigationSnapshot} from './navigation.js';
import {visualTokens} from '../visual-tokens.js';
import './canvas-status.css';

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
  adapter:SpatialAdapterResult;
  preparing:boolean;
  runtime:SpatialRuntime;
  camera:CameraRigLike|null;
  qualityTier:QualityTier;
  level:string;
  /** Reading preview only: the single layer the reading focus lives in (its label, never the bare id). */
  readingLayerId?:string|null|undefined;
  readingLayerLabel?:string|undefined;
  focusLayerId?:string|null;
  visibleCount:number;
  hiddenCount:number;
  warnings:readonly string[];
  warningCount:number;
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


function labelName(labels:Map<string,LabelRecord>|null,recordId:string|undefined,recordLabel?:(id:string)=>string|undefined):string{
  if(!recordId)return '';
  const record=labels?.get(`record:${recordId}`)??labels?.get(recordId);
  return record?.label??recordLabel?.(recordId)??recordId;
}

/**
 * Keep navigation available without covering the graph with live technical readouts.
 * Throttle diagnostics, but always pair the visible count with the title pass.
 */
export function SpatialHud(props:SpatialHudProps){
  const propsRef=useRef(props);
  useLayoutEffect(()=>{propsRef.current=props;});
  const countRef=useRef<HTMLSpanElement>(null);
  const [readout,setReadout]=useState<SpatialHudReadout>(()=>read());
  const [distanceDraft,setDistanceDraft]=useState<string>('');
  const distanceEditing=useRef(false);
  const [open,setOpen]=useState(false);
  const panelId=useId();
  const diagnostics=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const dismiss=(event:Event)=>{
      if(event.target instanceof Node&&!diagnostics.current?.contains(event.target))setOpen(false);
    };
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('focusin',dismiss,true);
    return ()=>{
      document.removeEventListener('pointerdown',dismiss,true);
      document.removeEventListener('focusin',dismiss,true);
    };
  },[open]);
  function closePanel(){
    setOpen(false);
    trigger.current?.focus({preventScroll:true});
  }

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

  useLayoutEffect(()=>{
    // React owns the container. Its text belongs to the same overlay pass as
    // the projected centres. A timer for diagnostics may still hold the count
    // from the initial, empty camera even after the titles have appeared.
    const count=countRef.current!;
    const runtime=props.runtime;
    let previousTotal=-1,previousVisible=-1,previousAuthored=false;
    function publishCount(){
      const total=propsRef.current.visibleCount;
      if(!runtime.adapter)return;
      const authored=!!runtime.adapter.authoredLayers;
      if(authored&&runtime.viewportRecordCount===undefined&&total)return;
      const visible=authored?Math.min(runtime.viewportRecordCount??total,total):total;
      if(total===previousTotal&&visible===previousVisible&&authored===previousAuthored)return;
      previousTotal=total;previousVisible=visible;previousAuthored=authored;
      count.textContent=`${visible} ${authored?'个可见节点':'个可见对象'}`+(visible<total?` / 共 ${total} 个`:'');
    }
    const interval=Math.max(60,props.throttleMs);
    let timer:number|undefined,last=0;
    const publish=()=>{
      timer=undefined;
      last=performance.now();
      const next=read();
      setReadout(next);
      if(!distanceEditing.current)setDistanceDraft(next.distance.toFixed(2));
    };
    // End with a trailing read of the latest diagnostics, without polling.
    const detach=runtime.overlays.register('hud',now=>{
      publishCount();
      if(timer===undefined)timer=window.setTimeout(publish,Math.max(0,last+interval-now));
    });
    props.runtime.requestFrame();
    return ()=>{detach();window.clearTimeout(timer);};
  },[props.runtime,props.throttleMs]);

  function commitDistance(){
    if(!distanceEditing.current)return;
    const value=Number(distanceDraft);
    if(Number.isFinite(value)&&value>0)props.onSetDistance?.(value);
    else setDistanceDraft(readout.distance.toFixed(2));
    distanceEditing.current=false;
  }

  // The render loop starts with no layer weights, then interpolates them as
  // focus changes. The author's visibility comes from the target projection.
  const authored=props.adapter.authoredLayers;
  const nodes=props.adapter.projection.nodes;
  // The viewport includes background layers. Only the editable foreground
  // contributes to the current layer count, including its off-screen records.
  const split=authored&&!props.preparing&&!props.readingLayerId&&props.focusLayerId&&
    props.adapter.projection.layers.some(l=>l.weightTarget>0&&l.id!==props.focusLayerId);
  const {branchCount,focusCount}=useMemo(()=>{
    let branchCount=0,focusCount=0;
    for(const node of nodes){
      if(node.topic?.parentRenderId)branchCount++;
      if(node.kind==='record'&&node.layerId===props.focusLayerId)focusCount++;
    }
    return {branchCount,focusCount};
  },[nodes,props.focusLayerId]);
  const currentLayer=useMemo(()=>{
    if(props.preparing)return '正在载入…';
    const layers=props.adapter.projection.layers;
    if(props.readingLayerId)return props.readingLayerLabel??layers.find(l=>l.id===props.readingLayerId)?.label??'阅读图层';
    if(!authored)return layers.find(l=>l.semanticLevel===props.level)?.label??LEVEL_LABELS[props.level]??props.level;
    const visible=layers.filter(layer=>layer.weightTarget>0);
    const focus=visible.find(layer=>layer.id===props.focusLayerId);
    return focus?.label||visible.map(layer=>layer.label||layer.id).join('、')||'图层已隐藏';
  },[authored,props.adapter.projection.layers,props.level,props.focusLayerId,props.readingLayerId,props.readingLayerLabel,props.preparing]);
  const hasGroups=nodes.some(node=>node.kind==='group');
  const diagnosticsTitle=props.warningCount
    ? `画布诊断 · ${props.warningCount} 项提醒：${props.warnings.join('；')}`
    : '画布诊断、相机距离与图例';
  return <footer className="status-bar canvas-status" data-spatial-ui="1" aria-label="画布状态">
    <span className="canvas-status-layer" aria-label="当前图层" title={currentLayer}>
      <span>当前图层 <strong>{currentLayer}</strong></span>
      {split&&<span className="canvas-layer-size"> · {focusCount} 个节点</span>}
    </span>
    <span className="canvas-status-viewport">{split&&'画布 '}<span className="canvas-status-count" ref={countRef}/></span>
    {authored&&branchCount>0&&<span className="canvas-status-branches">层级分支 {branchCount}</span>}
    {readout.entryLabel&&<button type="button" onClick={props.onReturnToEntry} title={`返回入口 · ${readout.entryLabel}`}>返回入口</button>}
    {!authored&&<button type="button" data-active={readout.level==='overview'} onClick={props.onFitMacro} disabled={!readout.interactive}>总体</button>}
    {props.hasDetail&&<button type="button" data-active={readout.level!=='overview'} onClick={props.onEnterDetail} disabled={!readout.interactive}>细节</button>}
    <div className="canvas-diagnostics" ref={diagnostics} onKeyDown={event=>{
      if(event.key==='Escape'&&open){event.preventDefault();event.stopPropagation();closePanel();}
    }}>
      <button type="button" ref={trigger} className="canvas-diagnostics-trigger"
        aria-expanded={open} aria-controls={panelId} title={diagnosticsTitle} onClick={()=>setOpen(value=>!value)}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
          <path d="M1 8h3l2-5 3 10 2-5h4"/>
        </svg>
        诊断{props.warningCount>0&&<span className="canvas-issue-count" aria-label={`${props.warningCount} 项提醒`}>{props.warningCount}</span>}
      </button>
      <section className="canvas-diagnostics-panel" id={panelId} hidden={!open} aria-label="画布诊断">
        <header><h2>画布诊断</h2><button type="button" aria-label="关闭画布诊断" onClick={closePanel}>×</button></header>
        {props.warnings.length>0&&<ul aria-label="待检查项">{props.warnings.map((message,index)=><li key={index}>{message}</li>)}</ul>}
        {props.onSetDistance&&<label className="spatial-distance">
          <span>相机距离</span>
          <input type="number" step="any" min="0.01" inputMode="decimal" aria-label="相机距离"
            value={distanceDraft}
            onChange={event=>{distanceEditing.current=true;setDistanceDraft(event.target.value);}}
            onBlur={commitDistance}
            onKeyDown={event=>{
              if(event.key==='Enter')event.currentTarget.blur();
              if(event.key==='Escape'){event.stopPropagation();distanceEditing.current=false;setDistanceDraft(readout.distance.toFixed(2));closePanel();}
            }}
            disabled={!readout.interactive}/>
        </label>}
        <div className="canvas-render-metrics">
          <span>{readout.labels} 个标签</span><span>{readout.zoom.toFixed(2)}×</span>
          <span>{readout.fps.toFixed(0)} fps</span><span>精简渲染</span>
          {props.reducedMotion&&<span>减弱动效</span>}
          {props.hiddenCount>0&&<span>{props.hiddenCount} 项细节待展开</span>}
        </div>
        <div className="spatial-layer-legend canvas-key" aria-label="画布图例">
          <span><i data-mark="record"/>记录</span>
          {hasGroups&&<span><i data-mark="group"/>分组或锚点</span>}
          <span><i data-mark="relation"/>关系线可点选</span>
        </div>
        {readout.breadcrumbLabels.length>1&&<div aria-label="访问路径">{readout.breadcrumbLabels.join(' › ')}</div>}
        <details><summary>图层权重</summary>
          <div className="spatial-layer-legend">{readout.layers.map(layer=><span key={layer.id} title={`${layer.id} · ${layer.semanticLevel}`}>
            <i style={{background:layer.semanticLevel==='overview'?visualTokens.color.layer.overview:visualTokens.color.layer.research}}/>
            {layer.label} {layer.weight.toFixed(2)}
          </span>)}</div>
        </details>
        <button className="canvas-debug-toggle" type="button" aria-pressed={props.debugOpen}
          onClick={()=>{closePanel();props.onToggleDebug();}}>{props.debugOpen?'关闭调试':'调试'}</button>
      </section>
    </div>
  </footer>;
}

/** Exposed for integration checks: the HUD never throws when the runtime is still empty. */
export {LEVEL_LABELS};

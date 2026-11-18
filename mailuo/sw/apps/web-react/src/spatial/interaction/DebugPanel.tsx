import {useEffect, useRef, useState} from 'react';
import type {CameraRigLike, LabelRecord, MotionConfig, QualityTier} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {NavigationSnapshot} from './navigation.js';

export interface DebugLayerInfo {id:string;label:string;depth:number;semanticLevel:string;}

export interface DebugPanelProps {
  motion:MotionConfig;
  qualityTier:QualityTier;
  runtime:SpatialRuntime;
  camera:CameraRigLike|null;
  throttleMs:number;
  layers:DebugLayerInfo[];
  getNavigation:()=>NavigationSnapshot;
  getErrors:()=>string[];
  onMotionChange:(partial:Partial<MotionConfig>)=>void;
  onResetMotion:()=>void;
  onQualityChange:(tier:QualityTier)=>void;
  onClose:()=>void;
  onFitMacro:()=>void;
  onEnterDetail:()=>void;
  onReturnToEntry:()=>void;
  onSetViewOffset:(offset:{x:number;y:number}|null)=>void;
  onSimulateContextLoss:()=>void;
  getLabels:()=>Map<string,LabelRecord>|null;
}

interface SliderSpec {
  key:keyof MotionConfig;
  label:string;
  min:number;
  max:number;
  step:number;
  /** Renders a slider plus a numerically formatted readout. */
  format?:(value:number)=>string;
}

const SLIDER_GROUPS:{title:string;items:SliderSpec[]}[]=[
  {
    title:'动画时长 (ms)',
    items:[
      {key:'hoverMs',label:'悬停反馈',min:0,max:400,step:5},
      {key:'focusMs',label:'聚焦动画',min:80,max:1600,step:10},
      {key:'detailEnterMs',label:'进入研究层',min:120,max:2000,step:10},
      {key:'detailExitMs',label:'退出研究层',min:120,max:2000,step:10},
      {key:'layerFadeMs',label:'图层淡入淡出',min:0,max:1200,step:10},
      {key:'panelMs',label:'面板过渡',min:0,max:900,step:10},
    ],
  },
  {
    title:'相机与阻尼',
    items:[
      {key:'dampingMs',label:'阻尼时间常数',min:10,max:400,step:5},
      {key:'pitchInitial',label:'初始倾角',min:0,max:.8,step:.01,format:value=>`${(value*180/Math.PI).toFixed(1)}°`},
      {key:'pitchMax',label:'倾角上限',min:.02,max:1.2,step:.01,format:value=>`${(value*180/Math.PI).toFixed(1)}°`},
      {key:'yawLimit',label:'偏航限制',min:0,max:1.2,step:.01,format:value=>`${(value*180/Math.PI).toFixed(1)}°`},
      {key:'semanticOverviewScale',label:'语义缩放基准',min:.2,max:1.2,step:.01},
      {key:'wheelZoomSpeed',label:'滚轮速度',min:.1,max:4,step:.05},
      {key:'ctrlZoomSpeed',label:'Ctrl+滚轮速度',min:.2,max:8,step:.1},
      {key:'pinchZoomSpeed',label:'捏合速度',min:.2,max:4,step:.05},
      {key:'panSpeed',label:'平移速度',min:.1,max:4,step:.05},
    ],
  },
  {
    title:'标签与节流',
    items:[
      {key:'labelThrottleMs',label:'标签节流 (ms)',min:16,max:200,step:1},
      {key:'hudThrottleMs',label:'HUD 节流 (ms)',min:60,max:1000,step:10},
    ],
  },
  {
    title:'跨层回映',
    items:[
      {key:'remapSwitchMargin',label:'切换余量',min:1,max:3,step:.02},
      {key:'remapMidpointRatio',label:'中点相机比例',min:.4,max:1,step:.02},
      {key:'remapMinIntervalMs',label:'回映最小间隔',min:0,max:1000,step:10},
    ],
  },
  {
    title:'景深',
    items:[
      {key:'dofFocusRange',label:'景深焦距范围',min:2,max:60,step:1},
      {key:'dofBokehScale',label:'散景强度',min:0,max:8,step:.1},
    ],
  },
];

const QUALITY_OPTIONS:{tier:QualityTier;label:string}[]=[
  {tier:'lite',label:'精简'},
  {tier:'2d',label:'二维降级'},
];

const formatNumber=(value:number,digits=2)=>Number.isFinite(value)?value.toFixed(digits):'—';

/**
 * Development / acceptance debug panel. Every motion parameter is written through `motionStore`
 * (the only writable time/channel state); quality tier goes through the official quality callback.
 */
export function DebugPanel(props:DebugPanelProps){
  const propsRef=useRef(props);
  propsRef.current=props;
  const [values,setValues]=useState<MotionConfig>(props.motion);
  const [nav,setNav]=useState<NavigationSnapshot|null>(null);
  const [snapshotTick,setSnapshotTick]=useState(0);

  useEffect(()=>{setValues(props.motion);},[props.motion]);

  useEffect(()=>{
    const interval=Math.max(80,props.throttleMs);
    const timer=window.setInterval(()=>{
      setNav(propsRef.current.getNavigation());
      setSnapshotTick(tick=>tick+1);
    },interval);
    return ()=>window.clearInterval(timer);
  },[props.throttleMs]);

  const update=(key:keyof MotionConfig,value:number)=>{
    setValues(previous=>({...previous,[key]:value}));
    props.onMotionChange({[key]:value});
  };

  const camera=props.camera?.getState()??null;
  const stats=props.runtime.stats;
  const errors=props.getErrors();
  const labels=props.getLabels();
  const claim=(recordId:string|undefined)=>{
    if(!recordId)return recordId;
    return labels?.get(`record:${recordId}`)?.label??recordId;
  };
  void snapshotTick;

  return <aside className="spatial-debug" data-spatial-ui="1" aria-label="三维调试面板">
    <h3>三维调试 · 相机 / 动效</h3>
    <div className="spatial-debug-actions">
      <button type="button" onClick={props.onFitMacro}>总体</button>
      <button type="button" onClick={props.onEnterDetail}>细节</button>
      <button type="button" onClick={props.onReturnToEntry}>返回入口</button>
      <button type="button" onClick={props.onClose}>关闭</button>
    </div>

    <h3>质量档位</h3>
    <div className="spatial-debug-actions">
      {QUALITY_OPTIONS.map(option=><button
        key={option.tier}
        type="button"
        data-active={props.qualityTier===option.tier}
        onClick={()=>props.onQualityChange(option.tier)}
      >{option.label}</button>)}
    </div>

    {SLIDER_GROUPS.map(group=><section key={group.title}>
      <h3>{group.title}</h3>
      {group.items.map(spec=>{
        const value=values[spec.key];
        return <label key={spec.key} title={`${spec.key} = ${formatNumber(value,3)}`}>
          <span>{spec.label}</span>
          <span className="spatial-debug-value">{spec.format?spec.format(value):formatNumber(value,2)}</span>
          <input
            type="range"
            min={spec.min}
            max={spec.max}
            step={spec.step}
            value={value}
            aria-label={spec.label}
            onChange={event=>update(spec.key,Number(event.currentTarget.value))}
          />
        </label>;
      })}
    </section>)}

    <section>
      <h3>图层与标签预算</h3>
      <div className="spatial-debug-stats">
        {props.layers.map(layer=><span key={layer.id}>{layer.label} · z{layer.depth}</span>)}
        <span>标签预算 {Math.max(0,props.runtime.metrics.labels||0)} 可见 / {props.qualityTier}</span>
      </div>
      <p className="spatial-debug-hint">层距（图层 depth）与标签预算由视图策略 / 质量档位定义，此处只读展示；运行时可调参数统一写入 motionStore。</p>
    </section>

    <section>
      <h3>遮挡与降级</h3>
      <div className="spatial-debug-actions">
        <button type="button" onClick={()=>props.onSetViewOffset({x:360,y:0})}>右侧面板遮挡 360px</button>
        <button type="button" onClick={()=>props.onSetViewOffset({x:0,y:Math.round((window.innerHeight||800)*.42)})}>底部面板遮挡</button>
        <button type="button" onClick={()=>props.onSetViewOffset(null)}>清除遮挡</button>
      </div>
      <div className="spatial-debug-actions">
        <button type="button" onClick={props.onSimulateContextLoss}>模拟 WebGL 上下文丢失</button>
        <button type="button" onClick={props.onResetMotion}>重置动效参数</button>
      </div>
    </section>

    <section>
      <h3>实时状态</h3>
      <div className="spatial-debug-stats">
        <span>fps</span><span>{formatNumber(stats.fps,1)}</span>
        <span>p50 / p95</span><span>{formatNumber(stats.p50,1)} / {formatNumber(stats.p95,1)} ms</span>
        <span>帧数</span><span>{stats.frames}</span>
        <span>相机距离</span><span>{camera?formatNumber(camera.distance,2):'—'}</span>
        <span>语义缩放</span><span>{camera?formatNumber(camera.zoom,3):'—'}</span>
        <span>yaw / pitch</span><span>{camera?`${formatNumber(camera.yaw*180/Math.PI,1)}° / ${formatNumber(camera.pitch*180/Math.PI,1)}°`:'—'}</span>
        <span>相机 target</span><span>{camera?camera.target.map(value=>formatNumber(value,1)).join(', '):'—'}</span>
        <span>导航入口</span><span>{claim(nav?.entry)??'—'}</span>
        <span>回映目标</span><span>{claim(nav?.lastMacroTarget)??'—'}</span>
        <span>强调对象</span><span>{nav?.emphasized.length?nav.emphasized.map(claim).join(' / '):'—'}</span>
        <span>访问路径</span><span>{nav?.breadcrumbs.length?nav.breadcrumbs.slice(-4).map(claim).join(' › '):'—'}</span>
        <span>节点 / 边</span><span>{props.runtime.metrics.nodes} / {props.runtime.metrics.edges}</span>
      </div>
    </section>

    {errors.length>0&&<section>
      <h3>错误</h3>
      <ul className="spatial-debug-errors">{errors.slice(-6).map((error,index)=><li key={`${index}-${error}`}>{error}</li>)}</ul>
    </section>}
  </aside>;
}

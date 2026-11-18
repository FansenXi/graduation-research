import {useEffect,useState,useSyncExternalStore} from 'react';
import type {MotionConfig} from './contracts.js';

/** All camera / transition timing lives here; components must not define durations inline. */
export const DEFAULT_MOTION:MotionConfig={
  hoverMs:130,
  focusMs:460,
  detailEnterMs:640,
  detailExitMs:720,
  layerFadeMs:340,
  panelMs:270,
  dampingMs:90,
  wheelZoomSpeed:1.0,
  ctrlZoomSpeed:2.6,
  pinchZoomSpeed:1.0,
  panSpeed:1.0,
  pitchInitial:0.14,
  pitchMax:0.5,
  yawLimit:0.55,
  semanticOverviewScale:0.52,
  labelThrottleMs:66,
  hudThrottleMs:180,
  remapSwitchMargin:1.25,
  remapMidpointRatio:0.8,
  remapMinIntervalMs:150,
  dofFocusRange:16,
  dofBokehScale:3,
};

const STORAGE_KEY='mailuo.motion.v1';

function sanitize(partial:Partial<MotionConfig>):Partial<MotionConfig>{
  const output:Partial<MotionConfig>={};
  for(const [key,value] of Object.entries(partial)){
    if(typeof value!=='number'||!Number.isFinite(value))continue;
    if(key in DEFAULT_MOTION)(output as Record<string,number>)[key]=value;
  }
  return output;
}

class MotionStore {
  private current:MotionConfig={...DEFAULT_MOTION};
  private listeners=new Set<()=>void>();
  constructor(){
    try{const raw=window.localStorage.getItem(STORAGE_KEY);if(raw){const parsed=JSON.parse(raw) as Partial<MotionConfig>;this.current={...DEFAULT_MOTION,...sanitize(parsed)};}}catch{/* storage may be unavailable */}
  }
  getSnapshot=():MotionConfig=>this.current;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>this.listeners.delete(listener);};
  update(partial:Partial<MotionConfig>):void{
    this.current={...this.current,...sanitize(partial)};
    try{window.localStorage.setItem(STORAGE_KEY,JSON.stringify(this.current));}catch{/* ignore */}
    for(const listener of this.listeners)listener();
  }
  reset():void{this.update({...DEFAULT_MOTION});}
}

export const motionStore=new MotionStore();

export function useMotionConfig():MotionConfig{
  return useSyncExternalStore(motionStore.subscribe,motionStore.getSnapshot,()=>DEFAULT_MOTION);
}

export function prefersReducedMotion():boolean{
  return typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Reactive reduced-motion preference; re-renders only when the OS setting changes. */
export function useReducedMotion():boolean{
  const [reduced,setReduced]=useState<boolean>(()=>prefersReducedMotion());
  useEffect(()=>{
    if(typeof window==='undefined'||typeof window.matchMedia!=='function')return;
    const query=window.matchMedia('(prefers-reduced-motion: reduce)');
    const listener=()=>setReduced(query.matches);
    query.addEventListener?.('change',listener);
    return()=>query.removeEventListener?.('change',listener);
  },[]);
  return reduced;
}

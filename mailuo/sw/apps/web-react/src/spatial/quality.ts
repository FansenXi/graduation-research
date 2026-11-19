import type {FrameStats, QualitySettings, QualityTier} from './contracts.js';

export function webglSupport():{webgl2:boolean;webgl:boolean}{
  if(typeof document==='undefined')return {webgl2:false,webgl:false};
  const canvas=document.createElement('canvas');
  let webgl2=false,webgl=false;
  try{
    webgl2=!!canvas.getContext('webgl2');
    if(!webgl2)webgl=!!canvas.getContext('webgl');
  }catch{/* context creation can throw on locked-down devices */}
  return {webgl2,webgl:webgl2||webgl};
}

export function defaultQualityTier(input:{reducedMotion:boolean;forced?:QualityTier|null;deviceMemory?:number;hardwareConcurrency?:number;webgl?:boolean}):QualityTier{
  if(input.forced)return input.forced;
  if(input.webgl===false)return '2d';
  // The refined 'lite' rendering (no post-processing, restrained lines) is the product default;
  // the former 'full' tier was removed because its DOF/bloom pass hurt legibility.
  return 'lite';
}

export function qualitySettings(tier:QualityTier,dpr:number):QualitySettings{
  const ratio=Math.max(1,Math.min(dpr||1,2));
  if(tier==='2d')return {tier:'2d',pixelRatio:ratio,maxLabels:60,curveSegments:1,depthOfField:false,antialias:false,shadow:false,edgeBudget:4000,labelMinWeight:.2};
  return {tier:'lite',pixelRatio:ratio,maxLabels:48,curveSegments:6,depthOfField:false,antialias:true,shadow:false,edgeBudget:6000,labelMinWeight:.25};
}

export function shouldDowngrade(tier:QualityTier,stats:FrameStats):QualityTier|null{
  if(tier==='2d')return null;
  if(stats.frames<30)return null;
  if(stats.p95>34||stats.fps<28)return '2d';
  return null;
}

export function readForcedQuality():QualityTier|null{
  if(typeof window==='undefined')return null;
  const value=new URLSearchParams(window.location.search).get('quality');
  // Backwards compatibility: old ?quality=full links now select the refined presentation.
  if(value==='full')return 'lite';
  return value==='lite'||value==='2d'?value:null;
}

export function readForcedRenderer():'3d'|'2d'|null{
  if(typeof window==='undefined')return null;
  const value=new URLSearchParams(window.location.search).get('renderer');
  return value==='3d'||value==='2d'?value:null;
}

export function emptyStats():FrameStats{return {fps:0,p50:0,p95:0,max:0,longTasks:0,frames:0,sampleMs:0};}

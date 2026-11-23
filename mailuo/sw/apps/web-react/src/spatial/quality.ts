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

export function qualitySettings(_tier:QualityTier,dpr:number):QualitySettings{
  const ratio=Math.max(1,Math.min(dpr||1,2));
  return {tier:'lite',pixelRatio:ratio,maxLabels:48,curveSegments:6,depthOfField:false,antialias:true,shadow:false,edgeBudget:6000,labelMinWeight:.25};
}

export function emptyStats():FrameStats{return {fps:0,p50:0,p95:0,max:0,longTasks:0,frames:0,sampleMs:0};}

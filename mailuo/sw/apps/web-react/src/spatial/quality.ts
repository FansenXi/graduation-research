import type {FrameStats, QualitySettings, QualityTier} from './contracts.js';

export function qualitySettings(_tier:QualityTier,dpr:number):QualitySettings{
  const ratio=Math.max(1,Math.min(dpr||1,2));
  return {tier:'lite',pixelRatio:ratio,curveSegments:6,depthOfField:false,antialias:true,shadow:false,edgeBudget:6000,labelMinWeight:.25};
}

export function emptyStats():FrameStats{return {fps:0,p50:0,p95:0,max:0,longTasks:0,frames:0,sampleMs:0};}

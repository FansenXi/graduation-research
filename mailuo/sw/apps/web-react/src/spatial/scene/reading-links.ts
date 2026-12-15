import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {ReadingContext} from '../contracts.js';
import type {RuntimeNodeFrame} from '../runtime.js';

/**
 * Direct targets stay visibly dimmer than the current-layer subject: earlier `Math.max` made a
 * background target at full frame opacity exactly as opaque as the reading layer. The cap below
 * only lowers, so a target that is still fading in keeps its live frame opacity and never rises.
 */
export const READING_TARGET_OPACITY=.74;
/** Unrelated nodes/relations on the other complete layers recede to this ceiling (0.18–0.28). */
export const READING_CONTEXT_OPACITY=.22;
/** Reading target labels stay readable even though their layer is not the current one. */
export const READING_TARGET_LABEL_WEIGHT=.7;
/** Unrelated labels recede with their nodes instead of disappearing entirely. */
export const READING_CONTEXT_LABEL_WEIGHT=.24;
export const READING_CONTEXT_LABEL_MIN_WEIGHT=.12;

/** One reading link, identified by the concrete displays it joins. */
export interface ReadingLinkSegment {
  fromRenderId:string;
  toRenderId:string;
  from:Vec3;
  to:Vec3;
}

interface ReadingOpacityNode {
  renderId:string;
  layerId:string;
}

function clamp01(value:number):number{return value<0?0:value>1?1:value;}

/** Capacity for the full explicit neighbourhood plus older steps of the walk. */
export function readingLinkCapacity(context:ReadingContext|undefined):number{
  const direct=(context?.mappingRenderIds??context?.targetRenderIds)?.size??0;
  return Math.max(1,direct+(context?.trailRenderIds?.length??0));
}

function segmentBetween(frames:ReadonlyMap<string,RuntimeNodeFrame>,fromRenderId:string,toRenderId:string):ReadingLinkSegment|undefined{
  if(fromRenderId===toRenderId)return;
  const a=frames.get(fromRenderId),b=frames.get(toRenderId);
  if(!a?.visible||!b?.visible)return;
  const from=a.position,to=b.position;
  const dx=to[0]-from[0],dy=to[1]-from[1],dz=to[2]-from[2];
  if(dx*dx+dy*dy+dz*dz<1e-8)return;
  return {fromRenderId,toRenderId,from,to};
}

/**
 * Links from the reading subject to every direct target, using the live per-frame world position
 * of each display. Targets without a current frame (hidden/unmounted/collapsed onto the subject)
 * contribute no line, so nothing is ever drawn from a projected or made-up point.
 */
export function readingLinkSegments(
  frames:ReadonlyMap<string,RuntimeNodeFrame>,
  context:ReadingContext|undefined,
):ReadingLinkSegment[]{
  if(!context)return[];
  const subjectId=context.subjectRenderId;
  if(!subjectId)return[];
  const segments:ReadingLinkSegment[]=[];
  for(const targetId of context.mappingRenderIds??context.targetRenderIds){
    const segment=segmentBetween(frames,subjectId,targetId);
    if(segment)segments.push(segment);
  }
  return segments;
}

/** Only adjacent pairs in the prevalidated, loop-erased walk. The last hop
 * normally has a live reverse link, which the interactive field paints once.
 * A temporarily missing display must never create a shortcut between neighbours. */
export function readingTrailSegments(frames:ReadonlyMap<string,RuntimeNodeFrame>,context:ReadingContext|undefined):ReadingLinkSegment[]{
  const trail=context?.trailRenderIds,subject=context?.subjectRenderId;
  if(!trail?.length||!subject||!frames.get(subject)?.visible||context.previousRenderId!==trail.at(-1))return [];
  const segments:ReadingLinkSegment[]=[];
  const targets=context.mappingRenderIds??context.targetRenderIds;
  for(let i=0;i<trail.length;i++){
    const from=trail[i],to:string=trail[i+1]??subject;
    if(to===subject&&targets.has(from))continue;
    const segment=segmentBetween(frames,from,to);
    if(segment)segments.push(segment);
  }
  return segments;
}

export const ringColor={
  subject:'#ffce77',destination:'#ffce77',highlighted:'#97d9ff',
  previous:'#62e5cd',trail:'#58cfbb',related:'#c3b8ff',
} as const;
export type RingRole=keyof typeof ringColor;

/** A node can be both part of the route and an available shortcut. Keep a
 * single outline, with the author's default and the last step taking priority. */
export function readingRings(context:ReadingContext|undefined){
  const rings=new Map<string,RingRole>();
  if(!context?.subjectRenderId)return rings;
  for(const id of context.relatedRenderIds??[])if(context.targetRenderIds.has(id))rings.set(id,'related');
  for(const id of context.trailRenderIds??[])rings.set(id,'trail');
  if(context.nextRenderId)rings.set(context.nextRenderId,'destination');
  if(context.previousRenderId)rings.set(context.previousRenderId,'previous');
  rings.set(context.subjectRenderId,'subject');
  return rings;
}

/**
 * Reading-mode opacity policy: the current layer is untouched, direct participants stay legible
 * but below the subject, and everything else on the other complete layers is softly dimmed.
 */
export function readingOpacity(
  opacity:number,
  node:ReadingOpacityNode,
  context:ReadingContext|undefined,
):number{
  const base=clamp01(opacity);
  if(!context)return base;
  if(node.layerId===context.layerId)return base;
  if(node.renderId===context.subjectRenderId||context.targetRenderIds.has(node.renderId))
    return Math.min(base,READING_TARGET_OPACITY);
  return Math.min(base,READING_CONTEXT_OPACITY);
}

/** Spatial reading keeps the entire authored scene. Layer order, not the
 * magnitude of a world-Z gap, decides which silhouettes are neighbours. */
export function spaceOpacity(layerDistance:number,kind:'record'|'aggregate',hasSubject:boolean,
  attention:'subject'|'route'|'local'|'context'|undefined,incident:boolean,hovered:boolean):number{
  if(kind==='aggregate'){
    if(incident)return .83;
    if(!layerDistance)return hasSubject ? .23 : .68;
    return layerDistance===1 ? .14 : .08;
  }
  if(hovered||attention==='subject')return 1;
  if(attention==='route')return .93;
  if(attention==='local')return .8;
  if(!layerDistance)return hasSubject ? .56 : 1;
  return layerDistance===1 ? .32 : .2;
}

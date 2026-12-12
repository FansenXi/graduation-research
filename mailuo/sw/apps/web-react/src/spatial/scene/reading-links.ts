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

/** Buffer room for one link per direct target; there is no fixed link cap. */
export function readingLinkCapacity(context:ReadingContext|undefined):number{
  return Math.max(1,(context?.mappingRenderIds??context?.targetRenderIds)?.size??0);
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
  const subject=frames.get(subjectId);
  if(!subject||!subject.visible)return[];
  const segments:ReadingLinkSegment[]=[];
  for(const targetId of context.mappingRenderIds??context.targetRenderIds){
    if(targetId===subjectId)continue;
    const target=frames.get(targetId);
    if(!target||!target.visible)continue;
    const dx=target.position[0]-subject.position[0];
    const dy=target.position[1]-subject.position[1];
    const dz=target.position[2]-subject.position[2];
    if(dx*dx+dy*dy+dz*dz<1e-8)continue;
    segments.push({fromRenderId:subjectId,toRenderId:targetId,from:subject.position,to:target.position});
  }
  return segments;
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

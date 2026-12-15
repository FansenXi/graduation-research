import type {ReadingContext} from './contracts.js';
import type {RuntimeNodeFrame} from './runtime.js';

/** Keep selection, a direct route, a local participant and the rest independent
 * of layer visibility and of search matches (which can span an entire project). */
export function attentionFor(renderId:string,context:ReadingContext|undefined):RuntimeNodeFrame['attention']{
  if(!context?.subjectRenderId)return;
  if(context.subjectRenderId===renderId)return 'subject';
  if(context.previousRenderId===renderId||context.targetRenderIds.has(renderId)||context.trailRenderIds?.includes(renderId))return 'route';
  if(context.localRenderIds?.has(renderId))return 'local';
  return 'context';
}

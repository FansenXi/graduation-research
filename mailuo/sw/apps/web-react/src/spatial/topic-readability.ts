import type {ReadingContext} from './contracts.js';
import type {RuntimeNodeFrame} from './runtime.js';

/** Editing a topic leaves its peers readable, while reading mode keeps its own depth cues. */
export function isEditTopicContext(
  node:{layerId:string;topic?:unknown},attention:RuntimeNodeFrame['attention'],
  reading:ReadingContext|undefined,edit:ReadingContext|undefined,
):boolean{
  return !!node.topic&&attention==='context'&&!reading&&!!edit?.subjectRenderId&&node.layerId===edit.layerId;
}

const clamp01=(value:number)=>Math.max(0,Math.min(1,value));

/** Frame opacity also controls the topic's branch. Retain both layer and transition fades. */
export function editTopicOpacity(expanded:number,layerWeight:number):number{
  return .70*clamp01(expanded)*clamp01(layerWeight);
}

/** Text needs more contrast than a line; the label layer applies its usual .95 scale. */
export function editTopicLabelWeight(expanded:number,layerWeight:number):number{
  return .60*clamp01(expanded)*clamp01(layerWeight);
}

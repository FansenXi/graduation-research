import type {ReadingContext} from './contracts.js';
import type {RuntimeNodeFrame} from './runtime.js';

/** A record on the active editing layer remains a readable target, even without a parent. */
export function isEditingPeer(
  node:{layerId:string;kind:string},attention:RuntimeNodeFrame['attention'],
  reading:ReadingContext|undefined,edit:ReadingContext|undefined,
):boolean{
  return node.kind==='record'&&attention==='context'&&!reading&&!!edit?.subjectRenderId&&node.layerId===edit.layerId;
}

const clamp01=(value:number)=>Math.max(0,Math.min(1,value));

// Default and custom markers share the same selection fade. Apply it
// once, since GraphScene has already set the weight for an editing peer.
export function markerOpacity(dimmed:boolean,frame:RuntimeNodeFrame|undefined,highlighted:boolean){
  if(highlighted)return 1;
  const fade=dimmed&&!frame?.relationEndpoint&&!frame?.editingPeer ? .48 : 1;
  return clamp01((frame?.opacity??1)*fade);
}

/** Frame opacity also controls the topic's branch. Retain both layer and transition fades. */
export function editingPeerOpacity(expanded:number,layerWeight:number):number{
  return .70*clamp01(expanded)*clamp01(layerWeight);
}

/** Text needs more contrast than a line; the label layer applies its usual .95 scale. */
export function editingPeerLabelWeight(expanded:number,layerWeight:number):number{
  return .80*clamp01(expanded)*clamp01(layerWeight);
}

/** Keep independent titles in an active flat layer readable before they
 * acquire their first hierarchy link. This changes ink, never placement,
 * layer depth, the opacity of a line, or eligibility for a label slot. */
export function contextTitleWeight(weight:number,expanded:number,layerWeight:number,layerId:string,
  reading:ReadingContext|undefined,edit:ReadingContext|undefined):number{
  const context=reading??edit;
  if(!context?.subjectRenderId||layerId!==context.layerId||
    reading&&reading.scope!=='layer'&&reading.scope!=='all')return weight;
  return Math.max(weight,.64*clamp01(expanded)*clamp01(layerWeight));
}

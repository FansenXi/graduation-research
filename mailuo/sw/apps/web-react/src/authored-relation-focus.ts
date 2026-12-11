export interface AuthoredRelationBranchRef {renderId:string;relationId:string;displayId?:string;endpointRenderIds:readonly string[];}
const displayKey=(edge:AuthoredRelationBranchRef)=>JSON.stringify([edge.relationId,edge.displayId??null]);
export function authoredRelationFocusForNode(hoveredRenderId:string|null|undefined,edges:readonly AuthoredRelationBranchRef[]):ReadonlySet<string>{
 if(!hoveredRenderId)return new Set();
 const displays=new Set(edges.filter(edge=>edge.endpointRenderIds.includes(hoveredRenderId)).map(displayKey));
 return new Set(edges.filter(edge=>displays.has(displayKey(edge))).map(edge=>edge.renderId));
}
export function mergeAuthoredRelationFocus(selected:ReadonlySet<string>|undefined,hovered:ReadonlySet<string>):ReadonlySet<string>{
 if(!selected?.size)return hovered;if(!hovered.size)return selected;return new Set([...selected,...hovered]);
}

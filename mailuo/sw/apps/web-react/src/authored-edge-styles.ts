import type {RecordEntity,RelationEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {projectAuthoredView} from '../../../packages/projection-engine/src/index.js';
import {colorAtLightness,prepareAuthoredStyles,type EdgeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
import type {AuthoredRenderRegistry} from '../../../packages/spatial-engine/src/index.js';
import type {ResolvedAuthoredEdgeStyle} from './spatial/scene/AuthoredEdgeField.js';
import {authoredStyleDiagnostics} from './authored-style-warning.js';
import {visualTokens} from './spatial/visual-tokens.js';

export interface AuthoredCanvasEdgeStyles {
  styles:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>;
  resolutions:ReadonlyMap<string,EdgeStyleResolution>;
  status:'absent'|'occupied'|'ready';
  warning:string;
  warningCount:number;
}

/** Resolve all valid branches, including hidden layers, without changing the authored view. */
export function buildAuthoredCanvasEdgeStyles(view:ViewDefinition,records:ReadonlyMap<string,RecordEntity>,
  relations:readonly RelationEntity[],roleName?:(relationId:string,role:string,semanticId?:string)=>string):AuthoredCanvasEdgeStyles|undefined{
  const graph={records:new Map(records),relations:new Map(relations.map(relation=>[relation.id,relation]))};
  const projected=projectAuthoredView(view,graph,{includeCollapsedTopics:true,includeHiddenLayers:true});
  if(projected.status!=='authored')return;
  return resolveAuthoredCanvasEdgeStyles({projection:projected.projection,styles:prepareAuthoredStyles(view,graph)},roleName);
}

export function resolveAuthoredCanvasEdgeStyles({projection,styles:prepared}:AuthoredRenderRegistry,
  roleName?:(relationId:string,role:string,semanticId?:string)=>string):AuthoredCanvasEdgeStyles{
  const styles=new Map<string,ResolvedAuthoredEdgeStyle>(),resolutions=new Map<string,EdgeStyleResolution>();
  for(const edge of projection.edges){
    const resolution=prepared.status==='ready'?prepared.resolveEdge({displayId:edge.displayId,branchId:edge.branchId}):undefined;
    if(resolution)resolutions.set(edge.renderId,resolution);
    const resolved=resolution?.status==='resolved'?resolution:undefined;
    const style=resolved?.style;
    const color=resolved?.effectiveColor??(style?.lightness===undefined?visualTokens.color.edge.context:
      colorAtLightness(visualTokens.color.edge.context,style.lightness));
    const arrow=resolved?.direction.status==='resolved'&&resolved.direction.branchRole==='from'?'to-source':
      resolved?.direction.status==='resolved'&&resolved.direction.branchRole==='to'?'to-target':'none';
    const roleLabel=[style?.name,style?.roleLabels?(roleName?.(edge.relationId,edge.role,edge.semanticId)??edge.role):undefined].filter(Boolean).join(' · ')||undefined;
    styles.set(edge.renderId,{color,widthPx:style?.widthPx??2,opacity:style?.opacity??.85,
      pattern:style?.line??'solid',arrow,roleLabel,captionScope:style?.name&&!style?.roleLabels?'relation':'branch',selectionRoleLabel:roleName?.(edge.relationId,edge.role,edge.semanticId)??edge.role});
  }
  return {styles,resolutions,status:prepared.status,...(prepared.status==='ready'?authoredStyleDiagnostics(prepared.issues):{warning:'',warningCount:0})};
}

import type {RecordEntity,RelationEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {projectAuthoredView} from '../../../packages/projection-engine/src/index.js';
import {colorAtLightness,edgePaintOf,prepareAuthoredStyles,type EdgeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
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

type RoleName=(relationId:string,role:string,semanticId?:string)=>string;
export function resolveAuthoredCanvasEdgeStyles(registry:AuthoredRenderRegistry,roleName?:RoleName):AuthoredCanvasEdgeStyles{
  const resolutions=new Map<string,EdgeStyleResolution>();
  return {...paintEdges(registry,roleName,resolutions),resolutions};
}

/** The interactive canvas never reads inspector snapshots or participant lists. */
export function resolveAuthoredEdgePaint(registry:AuthoredRenderRegistry,roleName?:RoleName){
  return paintEdges(registry,roleName);
}

function paintEdges({projection,styles:prepared}:AuthoredRenderRegistry,roleName?:RoleName,
  resolutions?:Map<string,EdgeStyleResolution>):Omit<AuthoredCanvasEdgeStyles,'resolutions'>{
  const styles=new Map<string,ResolvedAuthoredEdgeStyle>();
  for(const edge of projection.edges){
    const target={displayId:edge.displayId,branchId:edge.branchId};
    let style;
    if(prepared.status==='ready'){
      if(!resolutions&&prepared.edgePaint)style=prepared.edgePaint(target);
      else{
        const resolution=prepared.resolveEdge(target);
        resolutions?.set(edge.renderId,resolution);
        style=edgePaintOf(resolution);
      }
    }
    const color=style?.effectiveColor??(style?.lightness===undefined?visualTokens.color.edge.context:
      colorAtLightness(visualTokens.color.edge.context,style.lightness));
    const arrow=style?.branchRole==='from'?'to-source':style?.branchRole==='to'?'to-target':'none';
    const roleLabel=[style?.name,style?.roleLabels?(roleName?.(edge.relationId,edge.role,edge.semanticId)??edge.role):undefined].filter(Boolean).join(' · ')||undefined;
    styles.set(edge.renderId,{color,widthPx:style?.widthPx??2,opacity:style?.opacity??.85,
      pattern:style?.line??'solid',arrow,roleLabel,captionScope:style?.name&&!style?.roleLabels?'relation':'branch',selectionRoleLabel:roleName?.(edge.relationId,edge.role,edge.semanticId)??edge.role});
  }
  return {styles,status:prepared.status,...(prepared.status==='ready'?authoredStyleDiagnostics(prepared.issues):{warning:'',warningCount:0})};
}

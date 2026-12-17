import type {RelationEntity} from '../../../packages/core-model/src/index.js';
import type {AuthoredSpatialEdge,SpatialEdge} from '../../../packages/spatial-engine/src/index.js';
import type {RelationLineHit} from './network-display.js';
import type {ResolvedAuthoredEdgeStyle} from './spatial/scene/AuthoredEdgeField.js';

export interface SemanticDisplay {
  hub:string;
  relationId:string;
  layerId:string;
  titles:string[];
  /** Representative render ID → all original per-role branches. The full projection stays intact. */
  segments:Map<string,AuthoredSpatialEdge[]>;
}

export interface SemanticGeometry {
  edges:SpatialEdge[];
  displays:Map<string,SemanticDisplay>;
  bySegment:Map<string,SemanticDisplay>;
  styles:Map<string,ResolvedAuthoredEdgeStyle>;
}

/**
 * Compact only at the drawing boundary. A display hub is local to its view and layer, and the
 * second endpoint is a concrete node display. Never group by historical entity ID or by position.
 */
export function semanticGeometry(edges:readonly SpatialEdge[],styles:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>,
  relations:readonly RelationEntity[],typeName?:(typeId:string)=>string):SemanticGeometry|undefined{
  const multiple=new Map(relations.filter(r=>(r.mailuoSemantics?.items.length??0)>1).map(r=>[r.id,r.mailuoSemantics!.items]));
  // An ordinary graph has nothing to compact. Resolve a binary name once
  // per relation, even when several views draw it with multiple branches.
  const titles=new Map<string,string>();
  if(typeName)for(const relation of relations){
    const items=relation.mailuoSemantics?.items;
    // A plain relation and a single explicit assertion carry the same
    // binary judgment. Neither storage form should require a schema rewrite.
    if(relation.mailuoRelationCompletion||items&&(items.length!==1||items[0]?.completion))continue;
    const item=items?.[0],typeId=item?.relationTypeId??relation.typeId;
    if(typeId.startsWith('relation.default.'))continue;
    const roles=Object.values(item?.roles??relation.roles).filter(ids=>ids.length);
    if(roles.length!==2||roles.some(ids=>ids.length!==1)||roles[0]![0]===roles[1]![0])continue;
    const title=typeName(typeId)?.trim();
    if(title&&title!==typeId)titles.set(relation.id,title);
  }
  if(!multiple.size&&!titles.size)return;
  const groups=new Map<string,Map<string,AuthoredSpatialEdge[]>>();
  // Number the display once, before clipping or selection can reorder its
  // visible branches. Separate drawings of a record can have different links.
  const keys=new Map<string,number>();
  const result:SemanticGeometry={edges:[],displays:new Map(),bySegment:new Map(),styles:new Map(styles)};
  for(const edge of edges){
    if(!multiple.has(edge.relationId)||!('branchId' in edge)){
      const title=titles.get(edge.relationId),style=styles.get(edge.renderId);
      if(style&&title&&(!style.roleLabel||style.captionScope==='relation')){
        const hub='branchId' in edge?edge.endpointRenderIds[0]:undefined;
        if(hub&&!keys.has(hub))keys.set(hub,keys.size+1);
        result.styles.set(edge.renderId,{...style,semanticTitle:style.roleLabel||title,captionScope:'relation',...(hub?{linkKey:keys.get(hub)}:{})});
      }
      result.edges.push(edge);continue;
    }
    const [hub,endpoint]=edge.endpointRenderIds;
    const members=groups.get(hub)??new Map<string,AuthoredSpatialEdge[]>();
    const list=members.get(endpoint)??[];
    list.push(edge as AuthoredSpatialEdge);
    members.set(endpoint,list);
    groups.set(hub,members);
  }
  for(const [hub,endpoints] of groups){
    for(const branches of endpoints.values()){
      // Stable representative even after semantic reordering; hidden styles cannot win.
      branches.sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
      const shown=branches.filter(b=>(styles.get(b.renderId)?.opacity??0)>0);
      const first=shown[0];
      if(!first)continue;
      let display=result.displays.get(hub);
      if(!display){
        const titles=multiple.get(first.relationId)!.map(item=>typeName?.(item.relationTypeId)||item.relationTypeId);
        display={hub,relationId:first.relationId,layerId:first.layerId,titles,segments:new Map()};
        result.displays.set(hub,display);
      }
      const lineStyles=shown.map(edge=>styles.get(edge.renderId)!);
      const style=lineStyles[0]!;
      // A bundled line must not imply a direction, name or pattern belonging to only one assertion.
      result.styles.set(first.renderId,{
        color:lineStyles.every(s=>s.color===style.color)?style.color:'#9e9e9e',
        arrow:lineStyles.every(s=>s.arrow===style.arrow)?style.arrow:'none',
        pattern:lineStyles.every(s=>s.pattern===style.pattern)?style.pattern:'solid',
        widthPx:Math.max(...lineStyles.map(s=>s.widthPx)),
        opacity:Math.max(...lineStyles.map(s=>s.opacity)),
        semanticTitle:`${display.titles[0]} · ${display.titles.length} 条语义`,captionScope:'relation',
      });
      display.segments.set(first.renderId,branches);
      result.bySegment.set(first.renderId,display);
      result.edges.push(first);
    }
  }
  return result;
}

/** The two segments meeting at a hub are one choice. Crossings with other displays remain choices. */
export function semanticHits(lines:RelationLineHit[],geometry?:SemanticGeometry):RelationLineHit[]{
  if(!geometry)return lines;
  const seen=new Set<string>();
  return lines.filter(line=>{
    const display=geometry.bySegment.get(line.renderId);
    if(!display)return true;
    if(seen.has(display.hub))return false;
    seen.add(display.hub);
    return true;
  });
}

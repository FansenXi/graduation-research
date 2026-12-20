import {visibleSemantics} from '../../../packages/core-model/src/relation-semantics.ts';
import {isDirectedPair} from './relation-semantic-form.ts';
import type {RelationEntity} from '../../../packages/core-model/src/index.js';
import type {AuthoredSpatialEdge,SpatialEdge} from '../../../packages/spatial-engine/src/index.js';
import type {RelationLineHit} from './network-display.js';
import type {ResolvedAuthoredEdgeStyle} from './spatial/scene/AuthoredEdgeField.js';

export interface SemanticDisplay {
  hub:string;
  relationId:string;
  layerId:string;
  titles:string[];
  caption:string;
  /** Every assertion describes the same two records and both are drawn. */
  completePair:boolean;
  /** One explicit direction per assertion, never a guessed arrow for the bundle. */
  directionHint?:string;
  /** Representative render ID → all original per-role branches. The full projection stays intact. */
  segments:Map<string,AuthoredSpatialEdge[]>;
}

// Show complete short names. Bound the line length on large bundles,
// keeping the full, ordered assertions available in the inspector.
export function semanticCaption(titles:readonly string[]){
  const counts=new Map<string,number>();
  for(const title of titles)counts.set(title,(counts.get(title)??0)+1);
  const parts:string[]=[];
  let shown=0;
  for(const [name,count] of counts){
    const part=count>1?name+' × '+count:name;
    const length=Array.from([...parts,part].join(' · ')).length;
    if(parts.length&&(length>22||parts.length>=3))break;
    const letters=Array.from(part);
    parts.push(letters.length>22?letters.slice(0,20).join('')+'…':part);
    shown+=count;
  }
  return parts.join(' · ')+(shown<titles.length?' +'+(titles.length-shown):'');
}
function completePair(items:NonNullable<RelationEntity['mailuoSemantics']>['items']){
  const records=new Set<string>();
  for(const item of items){
    const roles=Object.values(item.roles).filter(ids=>ids.length);
    if(item.completion||roles.length!==2||roles.some(ids=>ids.length!==1)||roles[0]![0]===roles[1]![0])return false;
    for(const ids of roles)records.add(ids[0]!);
  }
  return records.size===2;
}

type HintNames={
  record:(id:string)=>string|undefined;
  role?:(relationId:string,role:string,semanticId:string)=>string;
};

function semanticDirectionHint(display:SemanticDisplay,items:NonNullable<RelationEntity['mailuoSemantics']>['items'],
  styles:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>,names:HintNames){
  if(!display.completePair||display.segments.size!==2)return;
  const visible=new Map<string,Map<string,string>>();
  for(const branches of display.segments.values())for(const branch of branches){
    if(!branch.semanticId||(styles.get(branch.renderId)?.opacity??0)<=0)continue;
    const roles=visible.get(branch.semanticId)??new Map<string,string>();
    roles.set(branch.role,branch.participantId);visible.set(branch.semanticId,roles);
  }
  const rows:string[]=[];
  for(const [i,item] of items.entries()){
    const shown=visible.get(item.id);
    if(!isDirectedPair(item.roles)||shown?.get('source')!==item.roles.source![0]||shown?.get('target')!==item.roles.target![0])return;
    if(i>=4)continue;
    const actor=(role:'source'|'target')=>{
      const id=item.roles[role]![0]!;
      const name=names.record(id)?.trim();
      if(!name||name===id)return;
      const title=names.role?.(display.relationId,role,item.id)?.trim();
      return title&&title!==(role==='source'?'起点':'终点')?name+'（'+title+'）':name;
    };
    const from=actor('source'),to=actor('target');
    if(!from||!to)return;
    rows.push(display.titles[i]+'　'+from+' → '+to);
  }
  if(items.length>rows.length)rows.push('+'+(items.length-rows.length));
  return rows.join('\n');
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
  relations:readonly RelationEntity[],typeName?:(typeId:string)=>string,readingLabelField?:string,names?:HintNames):SemanticGeometry|undefined{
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
    // The reader needs the judgment, not just its category. Only use the
    // active assertion's own declared label. Missing cross-layer paint
    // cannot supply one, and no sibling or inactive assertion can leak in.
    const specific=readingLabelField?(item??relation).fields?.[readingLabelField]:undefined;
    const title=(typeof specific==='string'&&specific.trim())||typeName(typeId)?.trim();
    if(title&&title!==typeId)titles.set(relation.id,title);
  }
  if(!multiple.size&&!titles.size)return;
  const groups=new Map<string,Map<string,AuthoredSpatialEdge[]>>();
  const result:SemanticGeometry={edges:[],displays:new Map(),bySegment:new Map(),styles:new Map(styles)};
  // A label on either painted branch may name its whole display. Choosing
  // the first branch would let its generic type hide a title on the other end.
  // Scope the choice to the display hub, never to the shared relation.
  const displayTitles=new Map<string,string|null>();
  if(titles.size)for(const edge of edges){
    if(!('branchId' in edge)||!titles.has(edge.relationId))continue;
    const style=styles.get(edge.renderId);
    if(style?.captionScope!=='relation'||style.opacity<=0)continue;
    const name=style.roleLabel?.trim();if(!name)continue;
    const hub=edge.endpointRenderIds[0],old=displayTitles.get(hub);
    displayTitles.set(hub,old===undefined||old===name?name:null);
  }
  for(const edge of edges){
    if(!multiple.has(edge.relationId)||!('branchId' in edge)){
      const title=titles.get(edge.relationId),style=styles.get(edge.renderId);
      if(style&&title&&(!style.roleLabel||style.captionScope==='relation')){
        const authored='branchId' in edge?displayTitles.get(edge.endpointRenderIds[0]):undefined;
        // Different authored names describe separate branches. Let each
        // keep its own label instead of promoting one to the whole display.
        if(authored!==null)result.styles.set(edge.renderId,{...style,semanticTitle:authored||style.roleLabel||title,captionScope:'relation'});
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
    let items:ReturnType<typeof visibleSemantics>|undefined;
    for(const branches of endpoints.values()){
      // Stable representative even after semantic reordering; hidden styles cannot win.
      branches.sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
      const shown=branches.filter(b=>(styles.get(b.renderId)?.opacity??0)>0);
      const first=shown[0];
      if(!first)continue;
      let display=result.displays.get(hub);
      if(!display){
        items=visibleSemantics(multiple.get(first.relationId)!,first.visibleSemanticIds);
        if(!items.length)continue;
        const titles=items.map(item=>{
          const specific=readingLabelField&&item.fields[readingLabelField];
          return (typeof specific==='string'&&specific.trim())||typeName?.(item.relationTypeId)?.trim()||item.relationTypeId;
        });
        display={hub,relationId:first.relationId,layerId:first.layerId,titles,caption:semanticCaption(titles),
          completePair:endpoints.size===2&&completePair(items),segments:new Map()};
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
        semanticTitle:display.caption,captionScope:'relation',
      });
      display.segments.set(first.renderId,branches);
      result.bySegment.set(first.renderId,display);
      result.edges.push(first);
    }
    const display=result.displays.get(hub);
    if(display&&names&&items)display.directionHint=semanticDirectionHint(display,items,styles,names);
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

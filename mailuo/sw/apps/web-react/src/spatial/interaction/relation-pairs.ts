import type {SemanticGeometry} from '../../authored-edge-semantics.js';

export interface Pair {
  displayId:string;
  nodes:readonly [string,string];
  number:number;
  width:number;
}
export interface KeyStrip {
  placement?:'below';
  width:number;
  height:number;
  offsets:Map<number,{x:number;y:number}>;
}
export interface RelationPairs {
  displays:Map<string,Pair>;
  nodes:Map<string,KeyStrip>;
}

const colors=['#8cd9fa','#ffbf8c','#b6e0a1','#d3bcff','#f9a9bd','#82dfcf','#f5d87f','#adcaff'];
export const markColor=(key:number)=>colors[(key-1)%colors.length]!;
export const markWidth=(key:number)=>Math.max(14,6+7*String(key).length);
export const markHeight=16,markGap=2;

/** Number the whole active projection, not the current viewport, so clipping,
 * caption placement and a change of branch order cannot renumber a diagram.
 * Shared records may have different node displays. Never join by record ID. */
export function relationPairs(geometry:Pick<SemanticGeometry,'edges'|'styles'|'bySegment'>|undefined,active?:string|null):RelationPairs{
  const displays=new Map<string,Pair>(),nodes=new Map<string,KeyStrip>();
  if(!geometry)return {displays,nodes};
  const groups=new Map<string,string[]>();
  const excluded=new Set<string>();
  for(const edge of geometry.edges){
    if(!('displayId' in edge)||typeof edge.displayId!=='string')continue;
    const id=edge.displayId,style=geometry.styles.get(edge.renderId);
    if(active&&'layerId' in edge&&edge.layerId!==active)continue;
    const bundle=geometry.bySegment.get(edge.renderId);
    if(!style?.semanticTitle||style.opacity<=0||bundle&&!bundle.completePair||'partial' in edge&&edge.partial){
      excluded.add(id);continue;
    }
    const targets=groups.get(id)??[];
    targets.push(edge.endpointRenderIds[1]!);
    groups.set(id,targets);
  }
  const members=new Map<string,Pair[]>();
  for(const displayId of [...groups.keys()].sort()){
    const targets=groups.get(displayId)!;
    if(excluded.has(displayId)||targets.length!==2||targets[0]===targets[1])continue;
    const [a,b]=[...targets].sort(),number=displays.size+1;
    const pair:Pair={displayId,nodes:[a,b],number,width:markWidth(number)};
    displays.set(displayId,pair);
    for(const id of pair.nodes){
      const list=members.get(id)??[];
      list.push(pair);
      members.set(id,list);
    }
  }
  for(const [id,list] of members)nodes.set(id,compactStrip(list));
  return {displays,nodes};
}

// A final row with only one key can make the whole title unnecessarily
// wide. Keep the row count and find the narrowest strip with that height.
function compactStrip(list:readonly Pair[]):KeyStrip{
  const wrap=(limit:number)=>{
    const offsets=new Map<number,{x:number;y:number}>();
    let width=0,x=0,y=0;
    for(const pair of list){
      if(x&&x+pair.width>limit){x=0;y+=markHeight+markGap;}
      offsets.set(pair.number,{x,y});
      width=Math.max(width,x+pair.width);
      x+=pair.width+markGap;
    }
    return {width:width+markGap,height:y+markHeight,offsets};
  };
  let best=wrap(84);
  if(best.height>markHeight){
    let min=list.reduce((w,p)=>Math.max(w,p.width),0),max=best.width-markGap;
    while(min<max){
      const mid=Math.floor((min+max)/2),candidate=wrap(mid);
      if(candidate.height>best.height)min=mid+1;
      else{best=candidate;max=mid;}
    }
  }
  return best;
}

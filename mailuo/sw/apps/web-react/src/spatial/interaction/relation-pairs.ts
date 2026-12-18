import type {SemanticGeometry} from '../../authored-edge-semantics.js';
import type {ScreenPositionTable} from './LabelLayer.js';
import type {LabelRect} from './label-collision.js';

export interface Pair {
  displayId:string;
  nodes:readonly [string,string];
  number:number;
  color:string;
  width:number;
}
export interface KeyStrip {
  width:number;
  height:number;
  offsets:Map<string,{x:number;y:number}>;
}
export interface RelationPairs {
  displays:Map<string,Pair>;
  nodes:Map<string,KeyStrip>;
}

const colors=['#8cd9fa','#ffbf8c','#b6e0a1','#d3bcff','#f9a9bd','#82dfcf','#f5d87f','#adcaff'];
const keyHeight=16,space=2;

/** Number the whole active projection, not the current viewport, so clipping,
 * caption placement and a change of branch order cannot renumber a diagram.
 * Shared records may have different node displays. Never join by record ID. */
export function relationPairs(geometry:Pick<SemanticGeometry,'edges'|'styles'>|undefined,active?:string|null):RelationPairs{
  const displays=new Map<string,Pair>(),nodes=new Map<string,KeyStrip>();
  if(!geometry)return {displays,nodes};
  const groups=new Map<string,Set<string>>();
  const excluded=new Set<string>();
  for(const edge of geometry.edges){
    if(!('displayId' in edge)||typeof edge.displayId!=='string')continue;
    const id=edge.displayId,style=geometry.styles.get(edge.renderId);
    if(active&&'layerId' in edge&&edge.layerId!==active)continue;
    if(!style?.semanticTitle||style.opacity<=0||'partial' in edge&&edge.partial){
      excluded.add(id);continue;
    }
    const targets=groups.get(id)??new Set<string>();
    targets.add(edge.endpointRenderIds[1]!);
    groups.set(id,targets);
  }
  const members=new Map<string,Pair[]>();
  for(const displayId of [...groups.keys()].sort()){
    const targets=groups.get(displayId)!;
    if(excluded.has(displayId)||targets.size!==2)continue;
    const [a,b]=[...targets].sort(),number=displays.size+1;
    const pair:Pair={displayId,nodes:[a,b],number,color:colors[(number-1)%colors.length],
      width:Math.max(16,6+String(number).length*7)};
    displays.set(displayId,pair);
    for(const id of pair.nodes){
      const list=members.get(id)??[];
      list.push(pair);
      members.set(id,list);
    }
  }
  for(const [id,list] of members){
    const offsets=new Map<string,{x:number;y:number}>();
    let width=0,x=0,y=0;
    for(const pair of list){
      if(x&&x+pair.width>84){x=0;y+=keyHeight+space;}
      offsets.set(pair.displayId,{x,y});
      width=Math.max(width,x+pair.width);
      x+=pair.width+space;
    }
    nodes.set(id,{width:width+space,height:y+keyHeight,offsets});
  }
  return {displays,nodes};
}

/** A caption and both ends must be present on the same frame. Key positions
 * are inside the space already reserved by the title and caption passes. */
export function keyPositions(pair:Pair,pairs:RelationPairs,positions:ScreenPositionTable,caption:LabelRect){
  const result=[{endpoint:'',x:caption.x+4,y:Math.round(caption.y+(caption.height-keyHeight)/2)}];
  for(const endpoint of pair.nodes){
    const label=positions.get(endpoint),strip=pairs.nodes.get(endpoint);
    const offset=strip?.offsets.get(pair.displayId);
    if(!label?.visible||!strip||!offset||strip.height>label.height||strip.width>=label.width)return;
    result.push({endpoint,x:label.x+label.width-strip.width-1+offset.x,
      y:Math.round(label.y+(label.height-strip.height)/2)+offset.y});
  }
  return result;
}

/** Keep number text out of the buttons' names, title measurements and PNG
 * text walkers. The labels' aria-description already supplies both names. */
export function pairOverlay(root:HTMLElement){
  const marks=new Map<string,HTMLElement[]>();
  const keep=new Set<string>();
  function sweep(){
    for(const [id,items] of marks)if(!keep.has(id)){
      for(const item of items)item.remove();
      marks.delete(id);
    }
    keep.clear();
  }
  return {
    paint(pair:Pair,pairs:RelationPairs,positions:ScreenPositionTable,caption:LabelRect){
      const slots=keyPositions(pair,pairs,positions,caption);
      if(!slots)return;
      keep.add(pair.displayId);
      let items=marks.get(pair.displayId);
      if(!items){
        items=slots.map(()=>{
          const item=document.createElement('span');
          item.dataset.relationKey=pair.displayId;
          item.setAttribute('aria-hidden','true');
          root.appendChild(item);
          return item;
        });
        marks.set(pair.displayId,items);
      }
      slots.forEach(({x,y,endpoint},i)=>{
        const item=items![i],number=String(pair.number);
        if(item.dataset.pairNumber!==number){
          item.dataset.pairNumber=number;
          item.textContent=number;
          item.style.width=pair.width+'px';
          item.style.height=keyHeight+'px';
          item.style.backgroundColor=pair.color;
        }
        if(item.dataset.endpoint!==endpoint)item.dataset.endpoint=endpoint;
        item.style.transform='translate('+x+'px,'+y+'px)';
      });
      return true;
    },
    sweep,
    remove(){keep.clear();sweep();},
  };
}

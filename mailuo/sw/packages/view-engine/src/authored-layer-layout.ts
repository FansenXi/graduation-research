import {createAuthoredHubPositioner} from './authored-hub-position.js';
import type {AuthoredDisplayConfig,AuthoredLayer,AuthoredViewNodeDisplay} from '../../core-model/src/index.js';

export const AUTHORED_LAYER_LAYOUT_KEY='mailuoLayoutMode';
export type AuthoredLayerLayoutMode='auto'|'manual';
type Position={x:number;y:number};
type Positioned={position?:Position;fixed?:boolean};

/**
 * The explicit field is authoritative. Legacy layers stay byte-identical: a layer with at least
 * one saved node position is interpreted as manual, otherwise as automatic. Reading never writes
 * the field; only an explicit author edit does.
 */
export function authoredLayerLayoutMode(layer:AuthoredLayer|undefined,
  nodes:readonly Positioned[]=[]):AuthoredLayerLayoutMode {
  if(!layer)throw Error('图层已不存在');
  const value=(layer as unknown as Record<string,unknown>)[AUTHORED_LAYER_LAYOUT_KEY];
  if(value===undefined)return nodes.some(node=>!!node.position)?'manual':'auto';
  if(value!=='auto'&&value!=='manual')
    throw Error(`图层 ${layer.id} 的排布模式无效：只允许 auto 或 manual`);
  return value;
}

export function explicitAuthoredLayerLayoutMode(layer:AuthoredLayer):AuthoredLayerLayoutMode|undefined {
  const value=(layer as unknown as Record<string,unknown>)[AUTHORED_LAYER_LAYOUT_KEY];
  if(value===undefined)return;
  if(value!=='auto'&&value!=='manual')throw Error(`图层 ${layer.id} 的排布模式无效：只允许 auto 或 manual`);
  return value;
}

type LayerSettings=Pick<AuthoredDisplayConfig,'layers'|'nodeDisplays'>;
function layerNodes(config:LayerSettings,layerId:string):readonly AuthoredViewNodeDisplay[]{
  return config.nodeDisplays.filter(node=>node.layerId===layerId);
}

export function authoredLayerModeOf(config:AuthoredDisplayConfig,layerId:string):AuthoredLayerLayoutMode {
  const layer=config.layers.find(item=>item.id===layerId);
  if(!layer)throw Error('图层已不存在');
  return authoredLayerLayoutMode(layer,layerNodes(config,layerId));
}

function assertReleasable(node:AuthoredViewNodeDisplay){
  if(node.position&&Object.keys(node.position).some(key=>key!=='x'&&key!=='y'))
    throw Error(`节点 ${node.id} 的坐标包含额外数据，无法安全启用自动排布`);
}

/** Consent concerns actual data loss. Stale coordinates on an explicit
 * auto layer and a fixed-only legacy display both count as authored data. */
export function automaticLayerConfirmation(config:LayerSettings,layerId:string){
  const layer=config.layers.find(item=>item.id===layerId);
  if(!layer)throw Error('图层已不存在');
  const nodes=layerNodes(config,layerId);
  authoredLayerLayoutMode(layer,nodes);
  for(const node of nodes)assertReleasable(node);
  return nodes.some(node=>node.position!==undefined||node.fixed===true)?[{id:layer.id,name:layer.name}]:[];
}

/**
 * Plan one authoritative mode change. `positions` is the complete current arrangement for the
 * layer (the actual rendered layout, not a recomputation from a different snapshot). The input is
 * never mutated.
 */
export function planAuthoredLayerLayout(config:AuthoredDisplayConfig,layerId:string,mode:AuthoredLayerLayoutMode,
  positions?:ReadonlyMap<string,Position>):AuthoredDisplayConfig {
  const settings=planAuthoredLayerSettings(config,layerId,mode,positions);
  // Clone the remaining properties including extensions which may themselves
  // refer to the two original arrays.
  const remainder={...config,nodeDisplays:[],layers:[]};
  return {...structuredClone(remainder),...settings};
}

/** Geometry-only callers use the same mode and coordinate rules without
 * copying relations or view extensions into a speculative layout. */
export function planAuthoredLayerSettings(config:LayerSettings,layerId:string,mode:AuthoredLayerLayoutMode,
  positions?:ReadonlyMap<string,Position>):LayerSettings {
  const layer=config.layers.find(item=>item.id===layerId);
  if(!layer)throw Error('图层已不存在');
  authoredLayerLayoutMode(layer,layerNodes(config,layerId));
  if(mode!=='auto'&&mode!=='manual')throw Error('图层排布选择无效');
  const nodeDisplays=config.nodeDisplays.map(node=>{
    if(node.layerId!==layerId)return structuredClone(node);
    if(mode==='manual'){
      const point=positions?.get(node.id);
      if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y))
        throw Error(`节点 ${node.id} 当前排布不可用，无法转换为手动排布`);
      const copy=structuredClone(node);
      return {...copy,position:{...copy.position,x:point.x,y:point.y},fixed:true};
    }
    assertReleasable(node);
    const {position:_,fixed:__,...rest}=structuredClone(node);
    return rest;
  });
  return {nodeDisplays,
    layers:config.layers.map(item=>item.id===layerId?{...structuredClone(item),[AUTHORED_LAYER_LAYOUT_KEY]:mode}:structuredClone(item))};
}

const MANUAL_NODE_WIDTH=96;
const MANUAL_NODE_HEIGHT=64;
const MANUAL_NODE_GAP=8;
const MANUAL_GRID_X=MANUAL_NODE_WIDTH+MANUAL_NODE_GAP;
const MANUAL_GRID_Y=MANUAL_NODE_HEIGHT+MANUAL_NODE_GAP;

type Segment={start:Position;end:Position};

/** The editor draws one arm per distinct display, including the two halves
 * of a binary relation. A hyperedge does not connect every pair of members.
 * Match the layout's render-ID order when competing hubs share a layer. */
function manualLayerSegments(config:AuthoredDisplayConfig,layerId:string,points:readonly Position[]):Segment[]{
  const nodes=new Map(config.nodeDisplays.filter(n=>n.layerId===layerId).map(n=>[n.id,n]));
  const hubs:Position[]=[],segments:Segment[]=[];
  const positionHub=createAuthoredHubPositioner(points);
  const displays=config.relationDisplays.filter(d=>d.layerId===layerId)
    .map(display=>({display,key:JSON.stringify(display.id)}))
    .sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  for(const {display} of displays){
    const members=new Map<string,Position>();
    for(const branch of display.branches){
      const node=nodes.get(branch.nodeDisplayId);
      if(node?.position&&node.entityId===branch.participantId)members.set(JSON.stringify(node.id),node.position);
    }
    if(!members.size)continue;
    const ends=[...members.keys()].sort().map(id=>members.get(id)!);
    const start=positionHub(ends,hubs);
    hubs.push(start);
    for(const end of ends)segments.push({start,end});
  }
  return segments;
}

/** Segment vs. the reserved node rectangle. Either coordinate axis or the
 * segment normal can separate them. Testing all three also handles short
 * branches whose infinite extension would pass through the candidate. */
function crossesNode({start,end}:Segment,point:Position):boolean{
  const w=MANUAL_NODE_WIDTH/2+MANUAL_NODE_GAP,h=MANUAL_NODE_HEIGHT/2+MANUAL_NODE_GAP;
  if(point.x+w<Math.min(start.x,end.x)||point.x-w>Math.max(start.x,end.x)||
     point.y+h<Math.min(start.y,end.y)||point.y-h>Math.max(start.y,end.y))return false;
  const dx=end.x-start.x,dy=end.y-start.y;
  return Math.abs((point.x-start.x)*dy-(point.y-start.y)*dx)<=w*Math.abs(dy)+h*Math.abs(dx);
}

function freeNodeSpace(candidate:Position,points:readonly Position[],segments:readonly Segment[]):boolean{
  return points.every(existing=>Math.abs(existing.x-candidate.x)>=MANUAL_GRID_X||
    Math.abs(existing.y-candidate.y)>=MANUAL_GRID_Y)&&!segments.some(segment=>crossesNode(segment,candidate));
}

export const TOPIC_COLUMN=150,TOPIC_ROW=78;

type TopicDirection={axis:'x'|'y';sign:1|-1};
function directionBetween(from:Position,to:Position):TopicDirection|undefined{
  const dx=to.x-from.x,dy=to.y-from.y;
  if(dx===0&&dy===0)return;
  if(Math.abs(dx)===TOPIC_COLUMN&&Math.abs(dy)!==TOPIC_COLUMN)return {axis:'x',sign:dx>0?1:-1};
  if(Math.abs(dy)===TOPIC_COLUMN&&Math.abs(dx)!==TOPIC_COLUMN)return {axis:'y',sign:dy>0?1:-1};
  return Math.abs(dx)>=Math.abs(dy)?{axis:'x',sign:dx>=0?1:-1}:{axis:'y',sign:dy>=0?1:-1};
}

/** Build once per creation operation. Existing author coordinates are immutable;
 * added nodes become obstacles and geometry evidence for later batch items. */
function manualTopicPlacer(config:AuthoredDisplayConfig,layerId:string){
  const nodes=layerNodes(config,layerId),byId=new Map(nodes.map(node=>[node.id,node]));
  const children=new Map<string,AuthoredViewNodeDisplay[]>();
  const points=nodes.map(node=>{
    if(!node.position)throw Error('此图层的手动坐标不完整，请先确认排布。');
    if(node.mailuoParentDisplayId){
      const siblings=children.get(node.mailuoParentDisplayId)??[];
      siblings.push(node);children.set(node.mailuoParentDisplayId,siblings);
    }
    return node.position;
  });
  const segments=manualLayerSegments(config,layerId,points);
  const cells=new Map<string,Position[]>(),cursor=new Map<string,{zero:boolean;positive:number;negative:number}>();
  const cellKey=(x:number,y:number)=>`${x}:${y}`;
  const indexPoint=(point:Position)=>{
    const key=cellKey(Math.floor(point.x/MANUAL_GRID_X),Math.floor(point.y/MANUAL_GRID_Y));
    const cell=cells.get(key)??[];cell.push(point);cells.set(key,cell);
  };
  for(const point of points)indexPoint(point);
  type SegmentInterval={low:number;high:number};
  const segmentLines=new Map<string,SegmentInterval[]>();
  const intervalsFor=(axis:'x'|'y',value:number)=>{
    const key=`${axis}:${value}`,cached=segmentLines.get(key);if(cached)return cached;
    const cross=axis==='x'?'y':'x';
    const axisMargin=(axis==='x'?MANUAL_NODE_WIDTH:MANUAL_NODE_HEIGHT)/2+MANUAL_NODE_GAP;
    const crossMargin=(cross==='x'?MANUAL_NODE_WIDTH:MANUAL_NODE_HEIGHT)/2+MANUAL_NODE_GAP;
    const intervals:SegmentInterval[]=[];
    for(const {start,end} of segments){
      const a=start[axis],b=end[axis],lo=value-axisMargin,hi=value+axisMargin;
      if(Math.max(a,b)<lo||Math.min(a,b)>hi)continue;
      let first=0,last=1;
      if(a!==b){
        // Halving before subtraction avoids overflow at opposite large coordinates.
        const ratio=(bound:number)=>{
          const numerator=bound-a,denominator=b-a;
          return Number.isFinite(numerator)&&Number.isFinite(denominator)?numerator/denominator:
            (bound/2-a/2)/(b/2-a/2);
        };
        const t1=ratio(lo),t2=ratio(hi);
        first=Math.max(0,Math.min(t1,t2));last=Math.min(1,Math.max(t1,t2));
      }
      if(first>last)continue;
      const interpolate=(t:number)=>start[cross]*(1-t)+end[cross]*t;
      const c=interpolate(first),d=interpolate(last);
      intervals.push({low:Math.min(c,d)-crossMargin,high:Math.max(c,d)+crossMargin});
    }
    intervals.sort((a,b)=>a.low-b.low);
    const merged:SegmentInterval[]=[];
    for(const interval of intervals){const previous=merged.at(-1);
      if(previous&&interval.low<=previous.high)previous.high=Math.max(previous.high,interval.high);
      else merged.push({...interval});
    }
    segmentLines.set(key,merged);return merged;
  };
  const blockedInterval=(value:number,intervals:readonly SegmentInterval[])=>{
    let low=0,high=intervals.length;
    while(low<high){const middle=Math.floor((low+high)/2);if(intervals[middle]!.low<=value)low=middle+1;else high=middle;}
    const interval=intervals[low-1];return interval&&interval.high>=value?interval:undefined;
  };
  const free=(point:Position)=>{
    const x=Math.floor(point.x/MANUAL_GRID_X),y=Math.floor(point.y/MANUAL_GRID_Y);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)
      for(const existing of cells.get(cellKey(x+dx,y+dy))??[])
        if(Math.abs(existing.x-point.x)<MANUAL_GRID_X&&Math.abs(existing.y-point.y)<MANUAL_GRID_Y)return false;
    return true;
  };
  const branchDirection=(parent:AuthoredViewNodeDisplay,child:AuthoredViewNodeDisplay):TopicDirection|undefined=>{
    if(!parent.position||!child.position)return;
    const start=child.position,peers=(children.get(parent.id)??[]).filter(peer=>peer.id!==child.id&&peer.position);
    const sameColumn=peers.filter(peer=>Math.abs(peer.position!.x-start.x)<MANUAL_GRID_X/2).length;
    const sameRow=peers.filter(peer=>Math.abs(peer.position!.y-start.y)<MANUAL_GRID_Y/2).length;
    const dx=start.x-parent.position.x,dy=start.y-parent.position.y;
    if(sameColumn>sameRow&&dx)return {axis:'x',sign:dx>0?1:-1};
    if(sameRow>sameColumn&&dy)return {axis:'y',sign:dy>0?1:-1};
    return directionBetween(parent.position,start);
  };
  const directionCache=new Map<string,TopicDirection>();
  const rootCounts=new Map<string,Map<string,number>>();
  const countChild=(parent:AuthoredViewNodeDisplay,child:AuthoredViewNodeDisplay,chosen?:TopicDirection)=>{
    const dir=chosen??(parent.position&&child.position&&directionBetween(parent.position,child.position));
    if(!dir)return;
    const counts=rootCounts.get(parent.id)??new Map<string,number>(),key=dir.axis+dir.sign;
    counts.set(key,(counts.get(key)??0)+1);rootCounts.set(parent.id,counts);
  };
  for(const node of nodes){const parent=node.mailuoParentDisplayId&&byId.get(node.mailuoParentDisplayId);if(parent)countChild(parent,node);}
  const direction=(anchor:AuthoredViewNodeDisplay,action:'child'|'sibling'):TopicDirection=>{
    const start=anchor.position!;
    const parent=anchor.mailuoParentDisplayId?byId.get(anchor.mailuoParentDisplayId):undefined;
    if(action==='sibling')return (parent&&branchDirection(parent,anchor))??{axis:'x',sign:1};
    // Existing children describe a local turn in a hand-arranged branch.
    if(!parent){
      const counts=rootCounts.get(anchor.id);
      if(!counts)return {axis:'x',sign:1};
      const right=counts.get('x1')??0,left=counts.get('x-1')??0;
      const down=counts.get('y1')??0,up=counts.get('y-1')??0;
      return right+left>=down+up?{axis:'x',sign:right<=left?1:-1}:{axis:'y',sign:down<=up?1:-1};
    }
    const cached=directionCache.get(anchor.id);if(cached)return cached;
    const childDirections=(children.get(anchor.id)??[]).flatMap(child=>{
      const value=child.position&&directionBetween(start,child.position);return value?[value]:[];
    });
    if(parent?.position){
      const incoming=branchDirection(parent,anchor);
      if(incoming){
        const outward=(children.get(anchor.id)??[]).filter(child=>child.position&&
          (child.position[incoming.axis]-start[incoming.axis])*incoming.sign>=TOPIC_COLUMN/2).length;
        if(outward*2>=childDirections.length&&outward>0){directionCache.set(anchor.id,incoming);return incoming;}
      }
      if(childDirections.length){
        const counts=new Map<string,number>();
        for(const child of childDirections){const key=child.axis+child.sign;counts.set(key,(counts.get(key)??0)+1);}
        const best=childDirections.reduce((a,b)=>(counts.get(b.axis+b.sign)??0)>(counts.get(a.axis+a.sign)??0)?b:a);
        directionCache.set(anchor.id,best);return best;
      }
      if(incoming){directionCache.set(anchor.id,incoming);return incoming;}
    }
    return {axis:'x',sign:1};
  };
  let pending:{parentId:string;direction:TopicDirection}|undefined;
  const place=(anchor:AuthoredViewNodeDisplay,action:'child'|'sibling'):Position=>{
    const start=anchor.position!,dir=direction(anchor,action);
    const base={x:start.x,y:start.y};
    const spacing=(value:number,minimum:number)=>Math.max(minimum,Math.abs(value)*Number.EPSILON*8);
    if(action==='child'){
      base[dir.axis]+=dir.sign*spacing(base[dir.axis],TOPIC_COLUMN);
      if(!Number.isFinite(base[dir.axis])||base[dir.axis]===start[dir.axis])throw Error('没有可放置新主题的空位。');
    }
    const cross=dir.axis==='x'?'y':'x',step=spacing(base[cross],dir.axis==='x'?TOPIC_ROW:TOPIC_COLUMN);
    const intervals=intervalsFor(dir.axis,base[dir.axis]);
    // Search alternately on both sides so a blocked row does not send a new
    // branch arbitrarily far away. Siblings begin next to the selected node.
    const key=`${anchor.id}:${action}:${dir.axis}:${dir.sign}`;
    const next=cursor.get(key)??{zero:action==='child',positive:1,negative:1};
    const advance=(row:number)=>row+Math.max(1,Math.abs(row)*Number.EPSILON*8);
    cursor.set(key,next);
    for(;;){
      const side=next.zero?'zero':next.positive<=next.negative?'positive':'negative';
      const row=side==='zero'?0:next[side]*(side==='positive'?1:-1);
      if(!Number.isFinite(row))break;
      if(side==='zero')next.zero=false;else next[side]=advance(next[side]);
      const point={...base,[cross]:base[cross]+row*step};
      if(!Number.isFinite(point[cross])){if(side!=='zero'){next[side]=Infinity;continue;}break;}
      const blocked=blockedInterval(point[cross],intervals);
      if(blocked){
        // Skip the whole occupied interval on this side. The opposite side is
        // still examined in distance order, even for very long relation arms.
        if(side==='positive')next.positive=Math.max(next.positive,advance(Math.floor((blocked.high-base[cross])/step)));
        if(side==='negative')next.negative=Math.max(next.negative,advance(Math.floor((base[cross]-blocked.low)/step)));
        continue;
      }
      if(free(point)){pending=action==='child'?{parentId:anchor.id,direction:dir}:undefined;return point;}
    }
    throw Error('没有可放置新主题的空位。');
  };
  const add=(node:AuthoredViewNodeDisplay)=>{
    byId.set(node.id,node);points.push(node.position!);indexPoint(node.position!);
    const parent=node.mailuoParentDisplayId&&byId.get(node.mailuoParentDisplayId);if(parent)countChild(parent,node,pending?.parentId===parent.id?pending.direction:undefined);
    pending=undefined;
    if(node.mailuoParentDisplayId){const siblings=children.get(node.mailuoParentDisplayId)??[];
      siblings.push(node);children.set(node.mailuoParentDisplayId,siblings);}
  };
  return {place,add,byId};
}

/** Place one new topic on an existing manual layer. Automatic layers leave
 * positions to the tree layout. Never shift an author's existing points. */
export function initialTopicPosition(config:AuthoredDisplayConfig,anchor:AuthoredViewNodeDisplay,action:'child'|'sibling'):Position|undefined{
  if(authoredLayerModeOf(config,anchor.layerId)!=='manual')return;
  return manualTopicPlacer(config,anchor.layerId).place(anchor,action);
}

/** Place a new forest attached to an existing topic, in parent-before-child order. */
export function placeManualTopicChildren(config:AuthoredDisplayConfig,layerId:string,
  additions:readonly AuthoredViewNodeDisplay[]):AuthoredViewNodeDisplay[]{
  const placer=manualTopicPlacer(config,layerId);
  return additions.map(node=>{
    const parent=node.mailuoParentDisplayId&&placer.byId.get(node.mailuoParentDisplayId);
    if(!parent)throw Error('父主题的位置不可用。');
    const placed={...node,position:placer.place(parent,'child'),fixed:true};
    placer.add(placed);return placed;
  });
}

function manualPositionPlan(before:AuthoredDisplayConfig,next:AuthoredDisplayConfig){
  const oldIds=new Set(before.nodeDisplays.map(node=>node.id));
  const positionedLayers=new Map<string,{mode:AuthoredLayerLayoutMode;points:Position[];segments?:Segment[]}>();
  for(const layer of next.layers){
    const nodes=next.nodeDisplays.filter(node=>node.layerId===layer.id);
    positionedLayers.set(layer.id,{mode:authoredLayerLayoutMode(layer,nodes),points:[]});
  }
  for(const node of next.nodeDisplays){
    const target=positionedLayers.get(node.layerId);if(!target)continue;
    if(node.position)target.points.push({x:node.position.x,y:node.position.y});
    else if(target.mode==='manual'&&oldIds.has(node.id))
      throw Error(`手动图层中原有节点 ${node.id} 的位置不可用`);
  }
  return {oldIds,positionedLayers};
}

/** Check an existing view without allocating a second copy of its displays. */
export function assertManualLayerPositions(config:AuthoredDisplayConfig):void{
  manualPositionPlan(config,config);
}

/** Position only newly inserted displays. Existing author positions are never adjusted. */
export function assignNewManualLayerPositions(before:AuthoredDisplayConfig,next:AuthoredDisplayConfig):AuthoredDisplayConfig {
  const {oldIds,positionedLayers}=manualPositionPlan(before,next);
  const nodeDisplays=next.nodeDisplays.map(node=>{
    const target=positionedLayers.get(node.layerId);
    if(!target||target.mode!=='manual'||oldIds.has(node.id)||node.position)return structuredClone(node);
    const segments=target.segments??=manualLayerSegments(next,node.layerId,target.points);
    let point:Position|undefined;
    for(let ring=0;ring<10000&&!point;ring++){
      const column=ring%20,row=Math.floor(ring/20),candidate={x:column*MANUAL_GRID_X,y:row*MANUAL_GRID_Y};
      if(freeNodeSpace(candidate,target.points,segments))point=candidate;
    }
    if(!point)throw Error('无法为新节点找到初始位置');
    target.points.push(point);
    return {...structuredClone(node),position:point,fixed:true};
  });
  // Each node above is already detached. Preserve the original property order
  // while avoiding a second copy of that entire array. Other extensions still
  // get their own complete structured clone, including references into `next`.
  const remainder={...next,nodeDisplays:[]};
  return {...structuredClone(remainder),nodeDisplays};
}

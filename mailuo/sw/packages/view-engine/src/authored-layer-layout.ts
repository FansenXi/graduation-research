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

/** Place one new topic on an existing manual layer. Automatic layers leave
 * positions to the tree layout. Never shift an author's existing points. */
export function initialTopicPosition(config:AuthoredDisplayConfig,anchor:AuthoredViewNodeDisplay,action:'child'|'sibling'):Position|undefined{
  if(authoredLayerModeOf(config,anchor.layerId)!=='manual')return;
  const points=layerNodes(config,anchor.layerId).map(node=>{
    if(!node.position)throw Error('此图层的手动坐标不完整，请先确认排布。');
    return node.position;
  });
  const segments=manualLayerSegments(config,anchor.layerId,points);
  const start=anchor.position!;
  const x=start.x+(action==='child'?TOPIC_COLUMN:0);
  for(let row=action==='child'?0:1;row<10000;row++){
    const point={x,y:start.y+row*TOPIC_ROW};
    if(freeNodeSpace(point,points,segments))return point;
  }
  throw Error('没有可放置新主题的空位。');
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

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

function layerNodes(config:AuthoredDisplayConfig,layerId:string):readonly AuthoredViewNodeDisplay[]{
  return config.nodeDisplays.filter(node=>node.layerId===layerId);
}

export function authoredLayerModeOf(config:AuthoredDisplayConfig,layerId:string):AuthoredLayerLayoutMode {
  const layer=config.layers.find(item=>item.id===layerId);
  if(!layer)throw Error('图层已不存在');
  return authoredLayerLayoutMode(layer,layerNodes(config,layerId));
}

/**
 * Plan one authoritative mode change. `positions` is the complete current arrangement for the
 * layer (the actual rendered layout, not a recomputation from a different snapshot). The input is
 * never mutated.
 */
export function planAuthoredLayerLayout(config:AuthoredDisplayConfig,layerId:string,mode:AuthoredLayerLayoutMode,
  positions?:ReadonlyMap<string,Position>):AuthoredDisplayConfig {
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
    if(node.position&&Object.keys(node.position).some(key=>key!=='x'&&key!=='y'))
      throw Error(`节点 ${node.id} 的坐标包含额外数据，无法安全启用自动排布`);
    const {position:_,fixed:__,...rest}=structuredClone(node);
    return rest;
  });
  return {...structuredClone(config),nodeDisplays,
    layers:config.layers.map(item=>item.id===layerId?{...structuredClone(item),[AUTHORED_LAYER_LAYOUT_KEY]:mode}:structuredClone(item))};
}

const MANUAL_NODE_WIDTH=96;
const MANUAL_NODE_HEIGHT=64;
const MANUAL_NODE_GAP=8;
const MANUAL_GRID_X=MANUAL_NODE_WIDTH+MANUAL_NODE_GAP;
const MANUAL_GRID_Y=MANUAL_NODE_HEIGHT+MANUAL_NODE_GAP;

/** Position only newly inserted displays. Existing author positions are never adjusted. */
export function assignNewManualLayerPositions(before:AuthoredDisplayConfig,next:AuthoredDisplayConfig):AuthoredDisplayConfig {
  const oldIds=new Set(before.nodeDisplays.map(node=>node.id));
  const positionedLayers=new Map<string,{mode:AuthoredLayerLayoutMode;points:Position[]}>();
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
  const nodeDisplays=next.nodeDisplays.map(node=>{
    const target=positionedLayers.get(node.layerId);
    if(!target||target.mode!=='manual'||oldIds.has(node.id)||node.position)return structuredClone(node);
    let point:Position|undefined;
    for(let ring=0;ring<10000&&!point;ring++){
      const column=ring%20,row=Math.floor(ring/20),candidate={x:column*MANUAL_GRID_X,y:row*MANUAL_GRID_Y};
      const clear=target.points.every(existing=>Math.abs(existing.x-candidate.x)>=
        MANUAL_NODE_WIDTH+MANUAL_NODE_GAP||Math.abs(existing.y-candidate.y)>=MANUAL_NODE_HEIGHT+MANUAL_NODE_GAP);
      if(clear)point=candidate;
    }
    if(!point)throw Error('无法为新节点找到初始位置');
    target.points.push(point);
    return {...structuredClone(node),position:point,fixed:true};
  });
  return {...structuredClone(next),nodeDisplays};
}

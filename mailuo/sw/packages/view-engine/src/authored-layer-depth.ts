import type {AuthoredDisplayConfig,AuthoredLayer} from '../../core-model/src/index.js';

export interface LayerDepthSetOp {type:'layer.depth.set';id:string;depth:number;}
export interface AuthoredLayerDepthIssue {layerId:string;reason:'occupied'|'invalid-depth';}
export interface AuthoredLayerDepthInspection {depths:Map<string,number>;issues:AuthoredLayerDepthIssue[];}

const KEY='mailuoLayerDepth',FORMAT='mailuo-authored-layer-depth';
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validDepth=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0);
const data=(layer:AuthoredLayer)=>layer as unknown as Record<string,unknown>;

/** Unrecognized values stay opaque; callers can display the issue and keep the layer usable at depth 0. */
export function inspectAuthoredLayerDepths(config:AuthoredDisplayConfig):AuthoredLayerDepthInspection {
  const depths=new Map<string,number>(),issues:AuthoredLayerDepthIssue[]=[];
  for(const layer of config.layers){
    const item=data(layer);
    if(!Object.hasOwn(item,KEY))continue;
    const value=item[KEY];
    if(!object(value)||value.format!==FORMAT||value.version!==1){issues.push({layerId:layer.id,reason:'occupied'});continue;}
    if(!validDepth(value.depth)){issues.push({layerId:layer.id,reason:'invalid-depth'});continue;}
    depths.set(layer.id,value.depth);
  }
  return {depths,issues};
}

/** Edit exactly one layer; do not claim or overwrite an unknown or malformed extension. */
export function setAuthoredLayerDepth(config:AuthoredDisplayConfig,op:LayerDepthSetOp):AuthoredDisplayConfig {
  if(op?.type!=='layer.depth.set'||typeof op.id!=='string'||!op.id.trim())throw Error('layer depth requires a layer ID');
  if(!validDepth(op.depth))throw Error('layer depth must be a finite JSON-preserving number');
  const current=config.layers.find(layer=>layer.id===op.id);
  if(!current)throw Error(`unknown layer ${op.id}`);
  const layer=data(current),previous=layer[KEY];
  if(Object.hasOwn(layer,KEY)&&(!object(previous)||previous.format!==FORMAT||previous.version!==1||!validDepth(previous.depth)))
    throw Error(`layer depth field is occupied or invalid for ${op.id}`);
  const value={...(object(previous)?previous:{}),format:FORMAT,version:1,depth:op.depth};
  return {...config,layers:config.layers.map(item=>item.id===op.id?{...item,[KEY]:value}:item)};
}

import type {AuthoredDisplayConfig,AuthoredLayer} from '../../core-model/src/index.js';

export interface LayerDepthSetOp {type:'layer.depth.set';id:string;depth:number;}
export interface AuthoredLayerDepthIssue {layerId:string;reason:'occupied'|'invalid-depth';}
export interface AuthoredLayerDepthInspection {depths:Map<string,number>;issues:AuthoredLayerDepthIssue[];}

export const AUTHORED_LAYER_DEPTH_KEY='mailuoLayerDepth';
const KEY=AUTHORED_LAYER_DEPTH_KEY,FORMAT='mailuo-authored-layer-depth';
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validDepth=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0);
const data=(layer:AuthoredLayer)=>layer as unknown as Record<string,unknown>;

/** Unrecognized values stay opaque; callers can display the issue and keep the layer usable at depth 0. */
export function inspectAuthoredLayerDepths<T extends Pick<AuthoredDisplayConfig,'layers'>>(config:T):AuthoredLayerDepthInspection {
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

/** Plan a new layer in world units. Existing layer depths and order are untouched. */
export function createAuthoredLayerWithDepth(config:AuthoredDisplayConfig,layer:AuthoredLayer,options:{spacing?:number}={}):AuthoredDisplayConfig {
  if(!layer||typeof layer.id!=='string'||!layer.id.trim()||typeof layer.name!=='string'||!layer.name.trim()||typeof layer.visible!=='boolean')throw Error('invalid new layer');
  if(config.layers.some(item=>item.id===layer.id))throw Error(`layer ${layer.id} already exists`);
  if(Object.hasOwn(data(layer),KEY))throw Error('new layer depth field is occupied');
  const spacing=options.spacing??5.5;
  if(!validDepth(spacing)||spacing<=0)throw Error('layer spacing must be a positive finite number');
  const inspection=inspectAuthoredLayerDepths(config);
  if(inspection.issues.length)throw Error('existing layer depth is occupied or invalid');
  const depths=config.layers.map(item=>inspection.depths.get(item.id)??0);
  const depth=depths.length?Math.min(...depths)-spacing:0;
  if(!validDepth(depth)||depths.includes(depth))throw Error('layer spacing cannot produce a distinct finite depth');
  const added={...structuredClone(layer),[KEY]:{format:FORMAT,version:1,depth}} as AuthoredLayer;
  return {...structuredClone(config),layers:[...structuredClone(config.layers),added]};
}

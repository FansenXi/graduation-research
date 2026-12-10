import type {AuthoredDisplayConfig,AuthoredLayer} from '../../core-model/src/index.js';

export interface LayerSpaceSetOp {type:'layer.space.set';id:string;scale:number;originX:number;originY:number;}
export interface AuthoredLayerSpaceIssue {layerId:string;reason:'occupied'|'invalid-space';}
export interface AuthoredLayerSpaceInspection {spaces:Map<string,{scale:number;originX:number;originY:number}>;issues:AuthoredLayerSpaceIssue[];}

export const AUTHORED_LAYER_SPACE_KEY='mailuoLayerSpace';
const KEY=AUTHORED_LAYER_SPACE_KEY,FORMAT='mailuo-authored-layer-space';
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0);
const data=(layer:AuthoredLayer)=>layer as unknown as Record<string,unknown>;

/** Unrecognized values stay opaque; callers can display the issue and keep the layer on the default scale. */
export function inspectAuthoredLayerSpaces(config:AuthoredDisplayConfig):AuthoredLayerSpaceInspection {
  const spaces=new Map<string,{scale:number;originX:number;originY:number}>(),issues:AuthoredLayerSpaceIssue[]=[];
  for(const layer of config.layers){
    const item=data(layer);
    if(!Object.hasOwn(item,KEY))continue;
    const value=item[KEY];
    if(!object(value)||value.format!==FORMAT||value.version!==1){issues.push({layerId:layer.id,reason:'occupied'});continue;}
    if(!validNumber(value.scale)||value.scale<=0||!validNumber(value.originX)||!validNumber(value.originY)){issues.push({layerId:layer.id,reason:'invalid-space'});continue;}
    spaces.set(layer.id,{scale:value.scale,originX:value.originX,originY:value.originY});
  }
  return {spaces,issues};
}

/** Edit exactly one layer's space; do not claim or overwrite an unknown or malformed extension. */
export function setAuthoredLayerSpace(config:AuthoredDisplayConfig,op:LayerSpaceSetOp):AuthoredDisplayConfig {
  if(op?.type!=='layer.space.set'||typeof op.id!=='string'||!op.id.trim())throw Error('layer space requires a layer ID');
  if(!validNumber(op.scale)||op.scale<=0)throw Error('layer space scale must be a positive finite number');
  if(!validNumber(op.originX)||!validNumber(op.originY))throw Error('layer space origin must be finite numbers');
  const current=config.layers.find(layer=>layer.id===op.id);
  if(!current)throw Error(`unknown layer ${op.id}`);
  const layer=data(current),previous=layer[KEY];
  if(Object.hasOwn(layer,KEY)&&(!object(previous)||previous.format!==FORMAT||previous.version!==1||!validNumber(previous.scale)||!validNumber(previous.originX)||!validNumber(previous.originY)))
    throw Error(`layer space field is occupied or invalid for ${op.id}`);
  const value={...(object(previous)?previous:{}),format:FORMAT,version:1,scale:op.scale,originX:op.originX,originY:op.originY};
  return {...config,layers:config.layers.map(item=>item.id===op.id?{...item,[KEY]:value}:item)};
}

/** Persist the pre-edit transform of layers that do not yet declare a space; existing spaces win. */
export function ensureAuthoredLayerSpaces(config:AuthoredDisplayConfig,
  transforms:ReadonlyMap<string,{scale:number;originX:number;originY:number}>,
  layerIds?:readonly string[]):AuthoredDisplayConfig {
  const allowed=layerIds?new Set(layerIds):undefined;
  let next=config;
  for(const layer of config.layers){
    if(allowed&&!allowed.has(layer.id))continue;
    if(Object.hasOwn(data(layer),KEY))continue;
    const transform=transforms.get(layer.id);if(!transform)continue;
    next=setAuthoredLayerSpace(next,{type:'layer.space.set',id:layer.id,...transform});
  }
  return next;
}

/** Plan a new layer with a default space. The caller supplies the initial adaptive scale/origin. */
export function createAuthoredLayerWithSpace(config:AuthoredDisplayConfig,layer:AuthoredLayer,
  options:{scale?:number;originX?:number;originY?:number}={}):AuthoredDisplayConfig {
  if(!layer||typeof layer.id!=='string'||!layer.id.trim()||typeof layer.name!=='string'||!layer.name.trim()||typeof layer.visible!=='boolean')throw Error('invalid new layer');
  if(config.layers.some(item=>item.id===layer.id))throw Error(`layer ${layer.id} already exists`);
  if(Object.hasOwn(data(layer),KEY))throw Error('new layer space field is occupied');
  const scale=options.scale??1,originX=options.originX??0,originY=options.originY??0;
  if(!validNumber(scale)||scale<=0)throw Error('layer space scale must be a positive finite number');
  if(!validNumber(originX)||!validNumber(originY))throw Error('layer space origin must be finite numbers');
  const added={...structuredClone(layer),[KEY]:{format:FORMAT,version:1,scale,originX,originY}} as AuthoredLayer;
  return {...structuredClone(config),layers:[...structuredClone(config.layers),added]};
}

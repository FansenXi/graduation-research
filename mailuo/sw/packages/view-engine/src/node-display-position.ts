import type {AuthoredDisplayConfig,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay} from './authored-display.js';

export interface NodeDisplayPositionItem {id:string;position:{x:number;y:number}|null;}
export interface NodeDisplayPositionOp {type:'node-displays.position';layerId:string;items:NodeDisplayPositionItem[];}

/** Compute a transient drag preview without changing the prepared layout or authored data. */
export function previewNodeDisplayOffset(base:ReadonlyMap<string,{x:number;y:number}>,renderIds:readonly string[],delta:{x:number;y:number}):Map<string,{x:number;y:number}>{
  if(!renderIds.length||new Set(renderIds).size!==renderIds.length)throw Error('select distinct render instances');
  if(!Number.isFinite(delta.x)||!Number.isFinite(delta.y))throw Error('offset must have finite coordinates');
  const result=new Map([...base].map(([id,position])=>[id,{...position}]));
  for(const id of renderIds){
    const position=base.get(id);
    if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`current position for ${id} is unavailable`);
    const next={x:position.x+delta.x,y:position.y+delta.y};
    if(!Number.isFinite(next.x)||!Number.isFinite(next.y))throw Error('target positions must be finite');
    result.set(id,next);
  }
  return result;
}

/** Capture current automatic or manual coordinates before applying a group displacement. */
export function planNodeDisplayOffset(view:ViewDefinition,ids:readonly string[],current:ReadonlyMap<string,{x:number;y:number}>,delta:{x:number;y:number}):NodeDisplayPositionOp{
  const inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')throw Error('a supported layer configuration is required');
  if(!ids.length||new Set(ids).size!==ids.length)throw Error('select distinct node displays');
  if(!Number.isFinite(delta.x)||!Number.isFinite(delta.y))throw Error('offset must have finite coordinates');
  const nodes=ids.map(id=>inspection.config.nodeDisplays.find(node=>node.id===id));
  if(nodes.some(node=>!node))throw Error('a selected display is missing');
  const layerId=nodes[0]!.layerId;
  if(nodes.some(node=>node!.layerId!==layerId))throw Error('selected displays must be in the same layer');
  const items=ids.map(id=>{
    const position=current.get(id);
    if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`current position for ${id} is unavailable`);
    return {id,position:{x:position.x+delta.x,y:position.y+delta.y}};
  });
  if(items.some(item=>!Number.isFinite(item.position.x)||!Number.isFinite(item.position.y)))throw Error('target positions must be finite');
  return {type:'node-displays.position',layerId,items};
}

/** Set or clear explicit positions for chosen appearances in one layer. */
export function setNodeDisplayPositions(config:AuthoredDisplayConfig,op:NodeDisplayPositionOp):AuthoredDisplayConfig{
  if(!config.layers.some(layer=>layer.id===op.layerId))throw Error('unknown target layer');
  if(!Array.isArray(op.items)||!op.items.length)throw Error('positions require at least one display');
  const selected=new Map<string,NodeDisplayPositionItem>();
  for(const item of op.items){
    if(!item||typeof item.id!=='string'||!item.id.trim()||selected.has(item.id))throw Error('invalid or duplicate display');
    const node=config.nodeDisplays.find(candidate=>candidate.id===item.id);
    if(!node||node.layerId!==op.layerId)throw Error(`display ${item.id} is not in the target layer`);
    if(item.position!==null&&(!item.position||!Number.isFinite(item.position.x)||!Number.isFinite(item.position.y)))throw Error('position must have finite coordinates');
    if(item.position===null&&node.position&&Object.keys(node.position).some(key=>key!=='x'&&key!=='y'))
      throw Error(`position of ${item.id} contains additional metadata`);
    selected.set(item.id,item);
  }
  const nodeDisplays=config.nodeDisplays.map(node=>{
    const item=selected.get(node.id);
    if(!item)return node;
    if(item.position===null){const {position:_,...rest}=node;return {...rest,fixed:false};}
    return {...node,fixed:true,position:{...node.position,x:item.position.x,y:item.position.y}};
  });
  return {...config,nodeDisplays};
}

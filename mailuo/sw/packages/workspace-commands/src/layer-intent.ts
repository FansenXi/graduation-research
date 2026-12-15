import {sameValue} from './value-equality.js';

type DirectLayerEdit=
  |{viewId:string;action:{type:'add-layer';id:string;name:string;autoLayout:boolean}}
  |{viewId:string;action:{type:'add-node';display:{id:string;entityId:string;layerId:string}}}
  |{viewId:string;groupId?:string;action:{type:'rename-layer';id:string;name:string}};

const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();

/** The shared wire contract permits only decisions already made by the author.
 * The authority still resolves identities and plans changes on the stored view. */
export function isDirectLayerEdit(intent:unknown):intent is DirectLayerEdit{
  if(!intent||typeof intent!=='object')return false;
  const {viewId,action,groupId}=intent as {viewId?:unknown;action?:Record<string,unknown>;groupId?:unknown};
  if(!text(viewId)||!action)return false;
  const {type,id,name,autoLayout}=action;
  if(type==='add-layer')return text(id)&&text(name)&&typeof autoLayout==='boolean'&&
    sameValue(intent,{viewId,action:{type,id,name,autoLayout}});
  if(type==='rename-layer')return text(id)&&text(name)&&(groupId===undefined||text(groupId))&&
    sameValue(intent,{viewId,...(groupId?{groupId}:{}),action:{type,id,name}});
  if(type!=='add-node'||!action.display||typeof action.display!=='object')return false;
  const display=action.display as Record<string,unknown>;
  const {entityId,layerId}=display;
  return text(display.id)&&text(entityId)&&text(layerId)&&
    sameValue(intent,{viewId,action:{type,display:{id:display.id,entityId,layerId}}});
}

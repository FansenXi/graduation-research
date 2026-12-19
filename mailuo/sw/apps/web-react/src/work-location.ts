import type {ReadingScope} from './preview-reading.js';
import type {Workspace} from './workspace.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import type {CameraStateSnapshot} from './spatial/contracts.js';

interface WorkLocation {
  workspaceId:string;
  viewId:string;
  displayId?:string;
  recordId?:string;
  reading?:ReadingScope;
  camera?:CameraStateSnapshot;
  readingState?:ReadingState;
}
interface ReadingState {layerId?:string;hierarchy:boolean;details:boolean}
const key=(sessionId:string)=>'mailuo.work-location.v1:'+sessionId;

// A local navigation preference. No record contents, editor state or history
// revision is serialized. The same record may have multiple appearances.
function validCamera(value:unknown):value is CameraStateSnapshot{
  if(!value||typeof value!=='object')return false;
  const c=value as CameraStateSnapshot;
  return [c.position,c.target].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite))&&
    [c.distance,c.yaw,c.pitch,c.zoom,c.fitDistance].every(Number.isFinite)&&c.distance>0&&c.fitDistance>0&&c.zoom>0&&
    (c.extraZoom===undefined||Number.isFinite(c.extraZoom)&&c.extraZoom>=1&&c.extraZoom<=1.8)&&
    (c.readingDepth===undefined||Number.isFinite(c.readingDepth));
}
export function rememberWorkLocation(sessionId:string,location:WorkLocation){
  const {workspaceId,viewId,displayId,recordId,reading,camera,readingState}=location;
  try{
    let previous:WorkLocation|null=null;
    try{previous=JSON.parse(localStorage.getItem(key(sessionId))??'null') as WorkLocation|null;}catch{/* Replace invalid preferences. */}
    const same=previous?.workspaceId===workspaceId&&previous.viewId===viewId&&previous.reading===reading;
    const saved=camera??(same?previous?.camera:undefined),state=readingState??(same?previous?.readingState:undefined);
    localStorage.setItem(key(sessionId),JSON.stringify({workspaceId,viewId,displayId,recordId,reading,
      ...(validCamera(saved)?{camera:saved}:{}),...(reading&&validReadingState(state)?{readingState:state}:{})}));
  }
  catch{/* A disabled or full preference store must not affect editing. */}
}

// Update only the last concrete location in this view; an empty selection does
// not erase the place the author will return to.
function validReadingState(value:unknown):value is ReadingState{
  if(!value||typeof value!=='object')return false;
  const state=value as ReadingState;
  return (state.layerId===undefined||typeof state.layerId==='string')&&typeof state.hierarchy==='boolean'&&typeof state.details==='boolean';
}
export function rememberWorkCamera(sessionId:string,workspaceId:string,viewId:string,reading:ReadingScope|undefined,camera:CameraStateSnapshot,readingState?:ReadingState){
  try{
    let value:WorkLocation|null=null;
    try{value=JSON.parse(localStorage.getItem(key(sessionId))??'null') as WorkLocation|null;}catch{/* Replace invalid preferences. */}
    if(!validCamera(camera))return;
    if(value?.workspaceId===workspaceId&&value.viewId===viewId&&value.reading===reading)
      rememberWorkLocation(sessionId,{...value,camera,readingState});
    else rememberWorkLocation(sessionId,{workspaceId,viewId,reading,camera,readingState});
  }catch{/* Preferences are optional. */}
}

export function readWorkLocation(sessionId:string,workspace:Workspace){
  try{
    const raw=localStorage.getItem(key(sessionId));
    if(!raw)return;
    const value:unknown=JSON.parse(raw);
    if(!value||typeof value!=='object')return;
    const {workspaceId,viewId,displayId,recordId,reading,camera,readingState}=value as WorkLocation;
    if(workspaceId!==workspace.id||!viewId||!!displayId!==!!recordId||
      (reading!==undefined&&!['space','pyramid','overhead','focus','all'].includes(reading)))return;
    const view=workspace.viewEditors.find(editor=>editor.view.id===viewId)?.view;
    const result=view&&inspectAuthoredDisplay(view);
    if(result?.status!=='authored')return;
    const state=reading&&validReadingState(readingState)&&(!readingState.layerId||result.config.layers.some(layer=>layer.id===readingState.layerId))?readingState:undefined;
    if(!displayId&&!recordId)return {viewId,node:undefined,reading,readingState:state,...(validCamera(camera)?{camera}: {})};
    const node=result.config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===recordId);
    // A move preserves the appearance. Follow its current layer, never an
    // old layer index or a different appearance of the same record.
    if(node&&result.config.layers.some(layer=>layer.id===node.layerId))return {viewId,node,reading,readingState:state,...(validCamera(camera)?{camera}: {})};
  }catch{/* Invalid local preferences fall back to the ordinary opening view. */}
}

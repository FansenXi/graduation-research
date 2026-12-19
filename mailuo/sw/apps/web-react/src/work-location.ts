import type {ReadingScope} from './preview-reading.js';
import type {Workspace} from './workspace.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import type {CameraStateSnapshot} from './spatial/contracts.js';

export interface ReadingVisit {
  viewId:string; displayId:string; recordId:string; layerId:string; scope:ReadingScope;
  hierarchy:boolean; details:boolean; expanded:boolean; camera:CameraStateSnapshot;
  kind:'route'|'lookup'|'inspect'; direction?:'enter'|'exit'; landingDisplayId?:string;
  focus?:{displayId:string;recordId:string}; dockTab?:'layers'|'search'|'topics';
}
export interface ReadingResume {focus?:{displayId:string;recordId:string}; visits:ReadingVisit[]}
interface WorkLocation {
  workspaceId:string;
  viewId:string;
  displayId?:string;
  recordId?:string;
  reading?:ReadingScope;
  camera?:CameraStateSnapshot;
  readingState?:ReadingState;
  readingResume?:ReadingResume;
}
interface ReadingState {layerId?:string;hierarchy:boolean;details:boolean}
const key=(sessionId:string)=>'mailuo.work-location.v1:'+sessionId;

// A local navigation preference. No record contents, editor state or history
// revision is serialized. The same record may have multiple appearances.
export function validCamera(value:unknown):value is CameraStateSnapshot{
  if(!value||typeof value!=='object')return false;
  const c=value as CameraStateSnapshot;
  return [c.position,c.target].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite))&&
    [c.distance,c.yaw,c.pitch,c.zoom,c.fitDistance].every(Number.isFinite)&&c.distance>0&&c.fitDistance>0&&c.zoom>0&&
    (c.extraZoom===undefined||Number.isFinite(c.extraZoom)&&c.extraZoom>=1&&c.extraZoom<=1.8)&&
    (c.readingDepth===undefined||Number.isFinite(c.readingDepth));
}
export function rememberWorkLocation(sessionId:string,location:WorkLocation){
  const {workspaceId,viewId,displayId,recordId,reading,camera,readingState,readingResume}=location;
  try{
    let previous:WorkLocation|null=null;
    try{previous=JSON.parse(localStorage.getItem(key(sessionId))??'null') as WorkLocation|null;}catch{/* Replace invalid preferences. */}
    const same=previous?.workspaceId===workspaceId&&previous.viewId===viewId&&previous.reading===reading;
    const saved=camera??(same?previous?.camera:undefined),state=readingState??(same?previous?.readingState:undefined);
    const resume=reading&&readingResume?boundedResume(readingResume):undefined;
    const value={workspaceId,viewId,displayId,recordId,reading,
      ...(validCamera(saved)?{camera:cleanCamera(saved)}:{}),...(reading&&validReadingState(state)?{readingState:state}:{}),
      ...(resume?{readingResume:resume}:{})};
    let raw=JSON.stringify(value);
    while(raw.length>65536&&resume?.visits.length){resume.visits.shift();raw=JSON.stringify(value);}
    if(raw.length<=65536)localStorage.setItem(key(sessionId),raw);
  }
  catch{/* A disabled or full preference store must not affect editing. */}
}

// Persist only identity and camera data, with a fixed bound even for long sessions.
const shortId=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512;
const scopes:ReadingScope[]=['space','pyramid','overhead','focus','all'];
function cleanCamera(c:CameraStateSnapshot):CameraStateSnapshot{
  return {position:[...c.position] as CameraStateSnapshot['position'],target:[...c.target] as CameraStateSnapshot['target'],
    distance:c.distance,yaw:c.yaw,pitch:c.pitch,zoom:c.zoom,fitDistance:c.fitDistance,
    ...(c.extraZoom===undefined?{}:{extraZoom:c.extraZoom}),...(c.readingDepth===undefined?{}:{readingDepth:c.readingDepth})};
}
function boundedResume(value:ReadingResume):ReadingResume{
  const focus=value.focus&&shortId(value.focus.displayId)&&shortId(value.focus.recordId)?
    {displayId:value.focus.displayId,recordId:value.focus.recordId}:undefined;
  const visits:ReadingVisit[]=[];
  for(const v of Array.isArray(value.visits)?value.visits.slice(-24):[]){
    if(!v||!shortId(v.viewId)||!shortId(v.displayId)||!shortId(v.recordId)||!shortId(v.layerId)||
      !scopes.includes(v.scope)||typeof v.hierarchy!=='boolean'||typeof v.details!=='boolean'||
      typeof v.expanded!=='boolean'||!validCamera(v.camera)||
      !(v.kind==='inspect'||v.kind==='lookup'||v.kind==='route'&&(v.direction==='enter'||v.direction==='exit')&&shortId(v.landingDisplayId))){
      visits.length=0;continue;
    }
    visits.push({viewId:v.viewId,displayId:v.displayId,recordId:v.recordId,layerId:v.layerId,scope:v.scope,
      hierarchy:v.hierarchy,details:v.details,expanded:v.expanded,camera:cleanCamera(v.camera),kind:v.kind,
      ...(v.kind==='route'?{direction:v.direction,landingDisplayId:v.landingDisplayId}:{}),
      ...(v.focus&&shortId(v.focus.displayId)&&shortId(v.focus.recordId)?{focus:{displayId:v.focus.displayId,recordId:v.focus.recordId}}:{}),
      ...(v.dockTab&&['layers','search','topics'].includes(v.dockTab)?{dockTab:v.dockTab}:{})});
  }
  return {...(focus?{focus}:{}),visits};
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
    if(!raw||raw.length>65536)return;
    const value:unknown=JSON.parse(raw);
    if(!value||typeof value!=='object')return;
    const {workspaceId,viewId,displayId,recordId,reading,camera,readingState,readingResume}=value as WorkLocation;
    if(workspaceId!==workspace.id||!viewId||!!displayId!==!!recordId||
      (reading!==undefined&&!['space','pyramid','overhead','focus','all'].includes(reading)))return;
    const view=workspace.viewEditors.find(editor=>editor.view.id===viewId)?.view;
    const result=view&&inspectAuthoredDisplay(view);
    if(result?.status!=='authored')return;
    const state=reading&&validReadingState(readingState)&&(!readingState.layerId||result.config.layers.some(layer=>layer.id===readingState.layerId))?readingState:undefined;
    const rawResume=readingResume&&typeof readingResume==='object'?boundedResume(readingResume):undefined;
    const find=(id:string)=>{const v=workspace.viewEditors.find(editor=>editor.view.id===id)?.view;const r=v&&inspectAuthoredDisplay(v);return r?.status==='authored'?r.config:undefined;};
    const focus=rawResume?.focus&&result.config.nodeDisplays.find(n=>n.id===rawResume.focus!.displayId&&n.entityId===rawResume.focus!.recordId&&result.config.layers.some(l=>l.id===n.layerId));
    // A broken frame invalidates the earlier prefix: the remaining suffix is still a truthful return path.
    const visits:ReadingVisit[]=[];
    for(const visit of rawResume?.visits??[]){
      const config=find(visit.viewId),node=config?.nodeDisplays.find(n=>n.id===visit.displayId&&n.entityId===visit.recordId);
      if(!node||node.layerId!==visit.layerId||!config?.layers.some(l=>l.id===visit.layerId)||
        visit.kind==='route'&&!config.nodeDisplays.some(n=>n.id===visit.landingDisplayId)){visits.length=0;continue;}
      const focus=visit.focus&&config.nodeDisplays.find(n=>n.id===visit.focus!.displayId&&n.entityId===visit.focus!.recordId&&config.layers.some(l=>l.id===n.layerId));
      visits.push({...visit,focus:focus?{displayId:focus.id,recordId:focus.entityId}:undefined});
    }
    const resume=rawResume?{...(focus?{focus:{displayId:focus.id,recordId:focus.entityId}}:{}),visits}:undefined;
    if(!displayId&&!recordId)return {viewId,node:undefined,reading,readingState:state,readingResume:resume,...(validCamera(camera)?{camera}: {})};
    const node=result.config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===recordId);
    // A move preserves the appearance. Follow its current layer, never an
    // old layer index or a different appearance of the same record.
    if(node&&result.config.layers.some(layer=>layer.id===node.layerId))return {viewId,node,reading,readingState:state,readingResume:resume,...(validCamera(camera)?{camera}: {})};
  }catch{/* Invalid local preferences fall back to the ordinary opening view. */}
}

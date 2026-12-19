import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {cleanComparison,type ComparisonPlace} from './comparison-place';
import {recordLayerLabels} from './reading-views';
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
export interface ReadingResume {comparison?:ComparisonPlace;focus?:{displayId:string;recordId:string}; visits:ReadingVisit[]}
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
export const maxReadingVisits=24;
const locationLimit=65536;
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
function previousLocation(sessionId:string):WorkLocation|null{
  try{
    const raw=localStorage.getItem(key(sessionId));
    return raw&&raw.length<=locationLimit?JSON.parse(raw):null;
  }catch{return null;}
}
export function rememberWorkLocation(sessionId:string,location:WorkLocation){
  writeLocation(sessionId,location,previousLocation(sessionId));
}
function writeLocation(sessionId:string,location:WorkLocation,previous:WorkLocation|null){
  const {workspaceId,viewId,displayId,recordId,reading,camera,readingState,readingResume}=location;
  try{
    const same=previous?.workspaceId===workspaceId&&previous.viewId===viewId&&previous.reading===reading;
    const saved=camera??(same?previous?.camera:undefined),state=readingState??(same?previous?.readingState:undefined);
    const resume=reading&&readingResume?boundedResume(readingResume):undefined;
    const value={workspaceId,viewId,displayId,recordId,reading,
      ...(validCamera(saved)?{camera:cleanCamera(saved)}:{}),...(reading&&validReadingState(state)?{readingState:state}:{}),
      ...(resume?{readingResume:resume}:{})};
    let raw=JSON.stringify(value);
    while(raw.length>locationLimit&&resume?.visits.length){resume.visits.shift();raw=JSON.stringify(value);}
    if(raw.length<=locationLimit)localStorage.setItem(key(sessionId),raw);
  }
  catch{/* A disabled or full preference store must not affect editing. */}
}

// Persist only identity and camera data, with a fixed bound even for long sessions.
const shortId=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512;
const scopes:ReadingScope[]=['space','pyramid','overhead','layer','focus','all'];
function cleanCamera(c:CameraStateSnapshot):CameraStateSnapshot{
  return {position:[...c.position] as CameraStateSnapshot['position'],target:[...c.target] as CameraStateSnapshot['target'],
    distance:c.distance,yaw:c.yaw,pitch:c.pitch,zoom:c.zoom,fitDistance:c.fitDistance,
    ...(c.extraZoom===undefined?{}:{extraZoom:c.extraZoom}),...(c.readingDepth===undefined?{}:{readingDepth:c.readingDepth})};
}
function boundedResume(value:ReadingResume):ReadingResume{
  const focus=value.focus&&shortId(value.focus.displayId)&&shortId(value.focus.recordId)?
    {displayId:value.focus.displayId,recordId:value.focus.recordId}:undefined;
  const visits:ReadingVisit[]=[];
  for(const v of Array.isArray(value.visits)?value.visits.slice(-maxReadingVisits):[]){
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
  const comparison=cleanComparison(value.comparison);
  return {...(focus?{focus}:{}),...(comparison?{comparison}:{}),visits};
}

// Update only the last concrete location in this view; an empty selection does
// not erase the place the author will return to.
function validReadingState(value:unknown):value is ReadingState{
  if(!value||typeof value!=='object')return false;
  const state=value as ReadingState;
  return (state.layerId===undefined||typeof state.layerId==='string')&&typeof state.hierarchy==='boolean'&&typeof state.details==='boolean';
}
export function rememberWorkCamera(sessionId:string,workspaceId:string,viewId:string,reading:ReadingScope|undefined,camera:CameraStateSnapshot,readingState?:ReadingState){
  if(!validCamera(camera))return;
  const previous=previousLocation(sessionId);
  const same=previous?.workspaceId===workspaceId&&previous.viewId===viewId&&previous.reading===reading;
  writeLocation(sessionId,{...(same?previous:{}),workspaceId,viewId,reading,camera,readingState},previous);
}

export function readWorkLocation(sessionId:string,workspace:Workspace,hasRecord:(id:string)=>boolean){
  try{
    const value=previousLocation(sessionId);
    if(!value||typeof value!=='object')return;
    const {workspaceId,viewId,displayId,recordId,reading,camera,readingState,readingResume}=value;
    if(workspaceId!==workspace.id||!viewId||!!displayId!==!!recordId||(recordId&&!hasRecord(recordId))||
      (reading!==undefined&&!scopes.includes(reading)))return;

    // Parsing a view validates its entire authored display. A trail through
    // the same map should pay for that once, regardless of how many visits.
    const checked=new Map<string,AuthoredDisplayConfig|undefined>();
    function find(id:string){
      if(!checked.has(id)){
        const view=workspace.viewEditors.find(editor=>editor.view.id===id)?.view;
        const result=view&&inspectAuthoredDisplay(view);
        checked.set(id,result?.status==='authored'?result.config:undefined);
      }
      return checked.get(id);
    }
    function appearance(config:AuthoredDisplayConfig,id:string,entityId:string){
      const node=config.nodeDisplays.find(n=>n.id===id&&n.entityId===entityId);
      return node&&config.layers.some(layer=>layer.id===node.layerId)?node:undefined;
    }
    function focusIn(config:AuthoredDisplayConfig,focus:ReadingVisit['focus']){
      if(focus&&hasRecord(focus.recordId)&&appearance(config,focus.displayId,focus.recordId))return focus;
    }
    const current=find(viewId);
    if(!current)return;
    const node=displayId&&recordId?appearance(current,displayId,recordId):undefined;
    if(displayId&&!node)return;
    const state=reading&&validReadingState(readingState)&&
      (!readingState.layerId||current.layers.some(layer=>layer.id===readingState.layerId))?readingState:undefined;
    const rawResume=reading&&readingResume&&typeof readingResume==='object'?boundedResume(readingResume):undefined;
    const focus=focusIn(current,rawResume?.focus);
    // Ignore the earlier prefix after a broken visit. Never cross a gap in the return path.
    const visits:(ReadingVisit&{location:string})[]=[];
    for(const visit of rawResume?.visits??[]){
      const config=find(visit.viewId);
      if(!config||!hasRecord(visit.recordId)||appearance(config,visit.displayId,visit.recordId)?.layerId!==visit.layerId||
        visit.kind==='route'&&!config.nodeDisplays.some(n=>n.id===visit.landingDisplayId&&hasRecord(n.entityId))){
        visits.length=0;continue;
      }
      const location=recordLayerLabels(config,visit.recordId)(visit.layerId,visit.displayId);
      visits.push({...visit,location,focus:focusIn(config,visit.focus)});
    }
    const other=rawResume?.comparison;
    const comparison=node&&state?.details&&other&&other.recordId!==recordId&&hasRecord(other.recordId)&&
      appearance(current,other.displayId,other.recordId)?other:undefined;
    const resume=rawResume?{...(focus?{focus}:{}),...(comparison?{comparison}:{}),visits}:undefined;
    return {viewId,node,reading,readingState:state,readingResume:resume,...(validCamera(camera)?{camera:cleanCamera(camera)}:{})};
  }catch{/* Invalid local preferences fall back to the ordinary opening view. */}
}

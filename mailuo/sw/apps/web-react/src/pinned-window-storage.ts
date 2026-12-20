import type {Frame} from './useFloatingFrame';
import type {PanelPlace} from './WorkspacePanels';
import type {Placement} from './useWritingWindows';

export type SavedPin={viewId:string;displayId:string;placement:Exclude<Placement,'modal'>;frame?:Frame};
const key=(sessionId:string)=>`mailuo.pinned-windows.v1:${sessionId}`;

/** Only display identities and window layout are local preferences. */
export function readPinnedWindows(sessionId:string):SavedPin[]{
  try{
    const value:unknown=JSON.parse(localStorage.getItem(key(sessionId))??'[]');
    if(!Array.isArray(value))return [];
    return value.slice(0,100).flatMap(item=>{
      if(!item||typeof item!=='object'||typeof item.viewId!=='string'||!item.viewId||
        typeof item.displayId!=='string'||!item.displayId||!['floating','docked','folded'].includes(item.placement))return [];
      const frame=cleanFrame(item.frame);
      return [{viewId:item.viewId,displayId:item.displayId,placement:item.placement,...(frame?{frame}:{})}];
    });
  }catch{return [];}
}
export function writePinnedWindows(sessionId:string,items:readonly SavedPin[]){
  try{localStorage.setItem(key(sessionId),JSON.stringify(items.map(({viewId,displayId,placement,frame})=>({viewId,displayId,placement,
    ...(frame?{frame:{x:frame.x,y:frame.y,width:frame.width,height:frame.height}}:{})}))));}catch{/* Local preferences are optional. */}
}

function cleanFrame(value:unknown):Frame|undefined{
  if(!value||typeof value!=='object')return;
  const {x,y,width,height}=value as Frame;
  if([x,y,width,height].every(Number.isFinite)&&width>0&&height>0)return {x,y,width,height};
}

export type SavedPanel={place:PanelPlace;frame?:Frame};
export type EditorLayout={hierarchy:SavedPanel;inspector:SavedPanel};
const layoutKey=(sessionId:string)=>'mailuo.editor-layout.v1:'+sessionId;

export function defaultLayout(width:number):EditorLayout{
  return {hierarchy:{place:width>=800?'docked':'hidden'},inspector:{place:'docked'}};
}
function panel(value:unknown,fallback:SavedPanel):SavedPanel{
  if(!value||typeof value!=='object')return fallback;
  const {place,frame}=value as SavedPanel;
  if(place!=='docked'&&place!=='floating'&&place!=='hidden')return fallback;
  return {place,frame:cleanFrame(frame)};
}
export function readEditorLayout(sessionId:string|undefined,width:number):EditorLayout{
  const defaults=defaultLayout(width);
  if(sessionId)try{
    const raw=localStorage.getItem(layoutKey(sessionId));
    if(raw&&raw.length<=1024){
      const value=JSON.parse(raw);
      return {hierarchy:panel(value?.hierarchy,defaults.hierarchy),inspector:panel(value?.inspector,defaults.inspector)};
    }
  }catch{/* The project and its camera are independent of local storage availability. */}
  return defaults;
}
export function writeEditorLayout(sessionId:string,layout:EditorLayout){
  try{
    const defaults=defaultLayout(window.innerWidth);
    localStorage.setItem(layoutKey(sessionId),JSON.stringify({
      hierarchy:panel(layout.hierarchy,defaults.hierarchy),inspector:panel(layout.inspector,defaults.inspector),
    }));
  }catch{/* An unavailable preference store must not interrupt a panel move. */}
}

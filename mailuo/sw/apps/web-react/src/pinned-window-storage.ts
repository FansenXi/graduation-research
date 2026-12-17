import type {Frame} from './useFloatingFrame';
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
      const f=item.frame;
      const frame=f&&typeof f==='object'&&['x','y','width','height'].every(k=>typeof f[k]==='number'&&Number.isFinite(f[k]))&&f.width>0&&f.height>0
        ?{x:f.x,y:f.y,width:f.width,height:f.height}:undefined;
      return [{viewId:item.viewId,displayId:item.displayId,placement:item.placement,...(frame?{frame}:{})}];
    });
  }catch{return [];}
}
export function writePinnedWindows(sessionId:string,items:readonly SavedPin[]){
  try{localStorage.setItem(key(sessionId),JSON.stringify(items.map(({viewId,displayId,placement,frame})=>({viewId,displayId,placement,
    ...(frame?{frame:{x:frame.x,y:frame.y,width:frame.width,height:frame.height}}:{})}))));}catch{/* Local preferences are optional. */}
}

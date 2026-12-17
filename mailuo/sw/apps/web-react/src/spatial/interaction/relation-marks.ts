import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import type {ScreenPositionEntry,ScreenPositionTable} from './LabelLayer.js';

export interface LinkPair {key:number;ends:readonly string[];}
interface Mark extends LabelRect {key:number;end:string;}
const height=16,gap=2;
export const markWidth=(key:number)=>Math.max(14,6+7*String(key).length);

/** A group belongs to the title on this display, not the nearest line.
 * Never move it into another row in search of free space. */
function besideTitle(title:ScreenPositionEntry,keys:number[],width:number,heightLimit:number,
  occupied:LabelCollisionIndex,reserved:LabelCollisionIndex):Mark[]{
  const {anchorX,anchorY,markerRadius}=title;
  const radius=Math.max(10,markerRadius);
  const side=title.x+title.width/2<anchorX?-1:1;
  const center=title.y+title.height/2;
  // Prefer a single row. A two-line title can also accommodate a small
  // stack without spilling into the neighbouring topic's row.
  for(const rows of [1,2]){
    if(rows>1&&(keys.length<2||title.height<height*2-4))break;
    const split=Math.ceil(keys.length/rows);
    const rowWidth=(row:number[])=>row.reduce((sum,key)=>sum+markWidth(key)+gap,-gap);
    const w=rows===1?rowWidth(keys):Math.max(rowWidth(keys.slice(0,split)),rowWidth(keys.slice(split)));
    const h=rows*height+(rows-1)*gap;
    const outside=(sign:number)=>sign===1?title.x+title.width+3:title.x-w-3;
    const marker=(sign:number)=>sign===1?anchorX+radius+3:anchorX-radius-w-3;
    for(const [left,cy] of [[outside(side),center],[outside(-side),center],
      [marker(-side),anchorY],[marker(side),anchorY]] as const){
      const box={x:Math.round(left),y:Math.round(cy-h/2),width:w,height:h};
      if(box.x<3||box.x+w>width-3||box.y<3||box.y+h>heightLimit-3||occupied.collides(box)||reserved.collides(box))continue;
      reserved.add(box);
      let x=box.x,y=box.y;
      return keys.map((key,index)=>{
        if(index===split){x=box.x;y+=height+gap;}
        const mark={key,end:title.renderId,x,y,width:markWidth(key),height};
        x+=mark.width+gap;
        return mark;
      });
    }
  }
  return [];
}

/** Only publish a key if both concrete endpoints are legible. In particular,
 * a clipped branch, a lone role or a hidden title must not yield a false pair. */
export function placeLinkEnds(pairs:readonly LinkPair[],titles:ScreenPositionTable,width:number,height:number,
  occupied:LabelCollisionIndex){
  const grouped=new Map<string,number[]>();
  for(const {key,ends} of pairs){
    if(ends.length!==2||ends[0]===ends[1]||!ends.every(id=>titles.get(id)?.visible))continue;
    for(const end of ends){
      const keys=grouped.get(end)??[];
      keys.push(key);
      grouped.set(end,keys);
    }
  }
  const reserved=new LabelCollisionIndex(2);
  const byKey=new Map<number,Mark[]>();
  for(const [id,keys] of grouped){
    for(const mark of besideTitle(titles.get(id)!,keys,width,height,occupied,reserved)){
      const marks=byKey.get(mark.key)??[];
      marks.push(mark);
      byKey.set(mark.key,marks);
    }
  }
  for(const [key,marks] of byKey)if(marks.length!==2)byKey.delete(key);
  return byKey;
}

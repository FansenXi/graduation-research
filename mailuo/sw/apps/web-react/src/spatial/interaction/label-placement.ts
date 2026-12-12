import {lineIntersectsRect,type LabelLine} from '../../../../../packages/layout-engine/src/edge-label-placement.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import type {ReadingContext} from '../contracts.js';
import type {RuntimeNodeFrame} from '../runtime.js';

type Point={x:number;y:number};
type Side='above'|'below'|'left'|'right';
const sides:readonly Side[]=['above','below','left','right'];
const margin=8;
const rowSize=48;
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max));

/** Only the selected display, its authored links and participating local
 * records keep foreground labels when the complete network is open. */
export function titleAttention(renderId:string,layerId:string,reading:ReadingContext|undefined,
  attention:RuntimeNodeFrame['attention']):RuntimeNodeFrame['attention']{
  if(!reading)return attention;
  if(renderId===reading.subjectRenderId)return 'subject';
  if(reading.targetRenderIds.has(renderId)||renderId===reading.previousRenderId)return 'route';
  if(reading.localRenderIds?.has(renderId))return 'local';
  if(reading.scope==='all'&&reading.subjectRenderId)return 'context';
  return reading.layerId===layerId?undefined:'context';
}

/** Bins span only canvas rows, even for endpoints projected far beyond the viewport. */
export class LabelLineIndex {
  private readonly rows:LabelLine[][];
  constructor(height:number){
    this.rows=Array.from({length:Math.ceil(height/rowSize)},()=>[]);
  }
  add(from:Point,to:Point){
    const line={from,to,relationId:'',renderId:''};
    const start=Math.max(0,Math.floor(Math.min(from.y,to.y)/rowSize));
    const end=Math.min(this.rows.length-1,Math.floor(Math.max(from.y,to.y)/rowSize));
    for(let i=start;i<=end;i++)this.rows[i].push(line);
  }
  crosses(rect:LabelRect):boolean{
    const start=Math.max(0,Math.floor(rect.y/rowSize));
    const end=Math.min(this.rows.length-1,Math.floor((rect.y+rect.height)/rowSize));
    for(let i=start;i<=end;i++){
      for(const line of this.rows[i]){
        if(Math.max(line.from.x,line.to.x)<rect.x||Math.min(line.from.x,line.to.x)>rect.x+rect.width)continue;
        if(lineIntersectsRect(line,rect))return true;
      }
    }
    return false;
  }
}

interface LabelPlacement {
  anchorX:number;anchorY:number;
  width:number;height:number;
  preferred?:Side;
  important:boolean;
  active:boolean;
  gap:number;
}

export interface LabelSpace {
  width:number;
  height:number;
  occupied:LabelCollisionIndex;
  bodies:LabelCollisionIndex;
  lines:LabelLineIndex;
}

/**
 * All offsets start at the marker, not at a previously viewport-clamped title.
 * Never shift a caption a whole title width to escape a collision. Only primary
 * titles get a second ring of candidates (one row away, with a leader).
 */
export function placeNodeTitle(label:LabelPlacement,space:LabelSpace):LabelRect|undefined{
  const {anchorX:x,anchorY:y,width:w,height:h,preferred='above',gap}=label;
  const limitX=space.width-margin-w,limitY=space.height-margin-h;
  if(limitX<margin||limitY<margin)return;
  let overLine:LabelRect|undefined,overBody:LabelRect|undefined;
  const tryBox=(left:number,top:number)=>{
    if(left<margin||left>limitX||top<margin||top>limitY)return;
    // The DOM, occlusion tests and pointer regions all use the same pixel grid.
    const box={x:Math.round(left),y:Math.round(top),width:w,height:h};
    if(space.occupied.collides(box))return;
    if(space.bodies.collides(box)){
      // At extreme zoom-out an entire grid can be tighter than a single glyph.
      // Hover or selection must still expose its name, even over a dim marker.
      if(label.active)overBody??=box;
      return;
    }
    if(space.lines.crosses(box)){overLine??=box;return;}
    return box;
  };
  // When an outward-facing caption cannot fit beside a marker on a narrow
  // canvas, keep its width on that side as it wraps above or below the marker.
  const inset=Math.min(w/2,32);
  const align=preferred==='left'?w-inset:preferred==='right'?inset:w/2;
  const centeredX=clamp(x-align,margin,limitX),centeredY=clamp(y-h/2,margin,limitY);
  const cardinal=(side:Side,d:number)=>{
    switch(side){
      case 'above':return tryBox(centeredX,y-h-d);
      case 'below':return tryBox(centeredX,y+d);
      case 'left':return tryBox(x-w-d,centeredY);
      case 'right':return tryBox(x+d,centeredY);
    }
  };
  const first=cardinal(preferred,gap);
  if(first)return first;
  for(const side of sides)if(side!==preferred){
    const box=cardinal(side,gap);
    if(box)return box;
  }
  if(label.important){
    for(const top of [y-h-gap,y+gap]){
      for(const left of [x-6,x-w+6]){
        const box=tryBox(left,top);
        if(box)return box;
      }
    }
    // Keep a near caption on a quiet, opaque background ahead of a remote caption.
    if(!overLine)for(const side of sides){
      const box=cardinal(side,gap+h+4);
      if(box)return box;
    }
  }
  return overLine??overBody;
}

/** The external toolbar is a sibling of the spatial workspace, outside its WebGL host. */
export function controlRects(container:HTMLElement,includeBadges:boolean):LabelRect[]{
  const host=container.closest('.canvas-frame')??container.parentElement;
  if(!host)return [];
  const origin=container.getBoundingClientRect(),result:LabelRect[]=[];
  for(const control of host.querySelectorAll<HTMLElement>('[data-spatial-ui],.canvas-toolbar > *,.canvas-reveal-banner,.status-bar-3d')){
    // Semantic badges are positioned after node titles. Avoid feeding their
    // previous position back into the first pass and oscillating every frame.
    if(!includeBadges&&control.classList.contains('semantic-badge'))continue;
    const rect=control.getBoundingClientRect();
    if(rect.width&&rect.height)result.push({x:rect.x-origin.x,y:rect.y-origin.y,width:rect.width,height:rect.height});
  }
  return result;
}

import type {ProjectedEdge} from '../../../packages/core-model/src/index.js';
import {AUTHORED_DASH_GAP,AUTHORED_DASH_ON,authoredDotPeriod,nextAuthoredLabelOffset,type AuthoredEdgePickGeometry,type AuthoredEdgePoint} from './authored-edge-geometry.js';
import type {ResolvedAuthoredEdgeStyle} from './spatial/scene/AuthoredEdgeField.js';

export interface AuthoredCanvasCamera {x:number;y:number;scale:number;}
export interface AuthoredCanvasEdgeDrawn {
  geometry:AuthoredEdgePickGeometry;
  label?:{text:string;position:AuthoredEdgePoint;opacity:number};
}
const screen=(point:AuthoredEdgePoint,camera:AuthoredCanvasCamera):AuthoredEdgePoint=>({x:point.x*camera.scale+camera.x,y:point.y*camera.scale+camera.y});
const world=(point:AuthoredEdgePoint,camera:AuthoredCanvasCamera):AuthoredEdgePoint=>({x:(point.x-camera.x)/camera.scale,y:(point.y-camera.y)/camera.scale});

/** Draw one author branch on the already-transformed canvas, returning the exact screen-space hit geometry. */
export function drawAuthoredCanvasEdge(ctx:CanvasRenderingContext2D,edge:ProjectedEdge,from:AuthoredEdgePoint,to:AuthoredEdgePoint,
  style:ResolvedAuthoredEdgeStyle,camera:AuthoredCanvasCamera,visibility=1,selected=false):AuthoredCanvasEdgeDrawn|undefined{
  if(!Number.isFinite(camera.scale)||camera.scale<=0||!Number.isFinite(visibility))return;
  const opacity=style.opacity*Math.max(0,Math.min(1,visibility)),a=screen(from,camera),b=screen(to,camera);
  const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
  if(opacity<=0||length<.001)return;
  const dash=style.pattern==='dashed'?[AUTHORED_DASH_ON/camera.scale,AUTHORED_DASH_GAP/camera.scale]:
    style.pattern==='dotted'?[.001/camera.scale,(authoredDotPeriod(style.widthPx)-.001)/camera.scale]:[];
  const stroke=(color:string,widthPx:number,alpha:number)=>{
    ctx.strokeStyle=color;ctx.lineWidth=widthPx/camera.scale;ctx.globalAlpha=alpha;
    ctx.lineCap=style.pattern==='dotted'?'round':'butt';ctx.setLineDash(dash);ctx.lineDashOffset=0;
    ctx.beginPath();ctx.moveTo(from.x,from.y);ctx.lineTo(to.x,to.y);ctx.stroke();
  };
  ctx.save();
  if(selected)stroke('#ffffff',style.widthPx+4,opacity*.28);
  stroke(style.color,style.widthPx,opacity);
  const arrows:{from:AuthoredEdgePoint;to:AuthoredEdgePoint}[]=[];
  if(length>=28){
    const unit={x:dx/length,y:dy/length};
    for(const end of ['source','target'] as const){
      if(style.arrow!=='both'&&style.arrow!==`to-${end}`)continue;
      const target=end==='target',t=target?1-10/length:10/length;
      const tip={x:a.x+dx*t,y:a.y+dy*t},facing=target?unit:{x:-unit.x,y:-unit.y},normal={x:-facing.y,y:facing.x};
      for(const sign of [-1,1]){
        const tail={x:tip.x-facing.x*8+normal.x*sign*4,y:tip.y-facing.y*8+normal.y*sign*4};
        arrows.push({from:tail,to:tip});
        const start=world(tail,camera),finish=world(tip,camera);
        ctx.strokeStyle=style.color;ctx.lineWidth=style.widthPx/camera.scale;ctx.globalAlpha=opacity;
        ctx.lineCap='round';ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(start.x,start.y);ctx.lineTo(finish.x,finish.y);ctx.stroke();
      }
    }
  }
  ctx.restore();
  const geometry:AuthoredEdgePickGeometry={renderId:edge.renderId,relationId:edge.relationId,from:a,to:b,
    widthPx:style.widthPx,pattern:style.pattern,patternOffsetPx:0,opacity,arrows};
  const label=style.roleLabel?{text:style.roleLabel,position:{x:from.x+(to.x-from.x)*.7,y:from.y+(to.y-from.y)*.7},opacity}:undefined;
  return {geometry,label};
}

/** Draw labels after graph lines and nodes so they remain readable. */
export function drawAuthoredCanvasLabels(ctx:CanvasRenderingContext2D,edges:readonly AuthoredCanvasEdgeDrawn[],camera:AuthoredCanvasCamera):void{
  ctx.save();ctx.font=`${11/camera.scale}px system-ui`;ctx.textAlign='center';ctx.textBaseline='bottom';
  const labelCounts=new Map<string,number>();
  for(const edge of edges){
    if(!edge.label)continue;
    const {text,position,opacity}=edge.label,point=screen(position,camera);
    const offset=nextAuthoredLabelOffset(labelCounts,point.x,point.y);
    const y=position.y-(7+offset)/camera.scale,width=ctx.measureText(text).width;
    ctx.globalAlpha=opacity;ctx.fillStyle='rgba(16,24,32,.88)';
    ctx.fillRect(position.x-width/2-3/camera.scale,y-13/camera.scale,width+6/camera.scale,14/camera.scale);
    ctx.fillStyle='#dbe1dc';ctx.fillText(text,position.x,y);
  }
  ctx.restore();
}

import type {AuthoredCanvasNodeStyle} from './authored-node-styles.js';

/** Draw the same four node symbols in world coordinates while keeping the border in CSS pixels. */
export function drawAuthoredCanvasNode(ctx:CanvasRenderingContext2D,x:number,y:number,r:number,scale:number,
  style:AuthoredCanvasNodeStyle,defaultFill:string,selected:boolean):void{
  const path=(radius:number)=>{
    ctx.beginPath();
    if(style.shape==='square')ctx.rect(x-radius*.82,y-radius*.82,radius*1.64,radius*1.64);
    else if(style.shape==='diamond'){
      ctx.moveTo(x,y-radius);ctx.lineTo(x+radius,y);ctx.lineTo(x,y+radius);ctx.lineTo(x-radius,y);ctx.closePath();
    }else if(style.shape==='triangle'){
      ctx.moveTo(x,y-radius);ctx.lineTo(x+radius*.9,y+radius*.75);ctx.lineTo(x-radius*.9,y+radius*.75);ctx.closePath();
    }else ctx.arc(x,y,radius*.86,0,Math.PI*2);
  };
  ctx.save();path(r);ctx.fillStyle=style.fill??defaultFill;ctx.fill();
  if(style.stroke){ctx.strokeStyle=style.stroke;ctx.lineWidth=1.5/scale;ctx.stroke();}
  if(selected){path(r+4/scale);ctx.strokeStyle='#e3cda2';ctx.lineWidth=1/scale;ctx.stroke();}
  ctx.restore();
}

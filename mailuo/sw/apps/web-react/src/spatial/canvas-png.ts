import {textCanvas} from './text-canvas.js';
import type {ScreenPositionTable} from './interaction/LabelLayer.js';
type ContentFrame={
  records:readonly {renderId:string;layerId:string;topic?:unknown}[];
  labels:ScreenPositionTable;
  edges:readonly {from:{x:number;y:number};to:{x:number;y:number}}[];
};

class Bounds{
  left=Infinity;top=Infinity;right=-Infinity;bottom=-Infinity;
  include(x:number,y:number,w=0,h=0){
    this.left=Math.min(this.left,x);this.top=Math.min(this.top,y);
    this.right=Math.max(this.right,x+w);this.bottom=Math.max(this.bottom,y+h);
  }
}

// Only trim fully labelled, single-layer topic diagrams. Preserve the camera
// frame for partially visible or layered scenes, where empty space has depth.
function contentBounds({records,labels,edges}:ContentFrame){
  if(!records.length)return;
  const bounds=new Bounds();
  for(const node of records){
    const entry=labels.get(node.renderId);
    if(!node.topic||node.layerId!==records[0]!.layerId||!entry?.visible)return;
    const {anchorX,anchorY,markerRadius:r}=entry;
    bounds.include(anchorX-r,anchorY-r,r*2,r*2);
    bounds.include(entry.x,entry.y,entry.width,entry.height);
  }
  for(const {from,to} of edges){bounds.include(from.x,from.y);bounds.include(to.x,to.y);}
  return bounds;
}

function trimCanvas(canvas:HTMLCanvasElement,bounds:Bounds,width:number,height:number){
  const pad=40,sx=canvas.width/width,sy=canvas.height/height;
  const x=Math.max(0,Math.floor((bounds.left-pad)*sx)),y=Math.max(0,Math.floor((bounds.top-pad)*sy));
  const w=Math.min(canvas.width,Math.ceil((bounds.right+pad)*sx))-x;
  const h=Math.min(canvas.height,Math.ceil((bounds.bottom+pad)*sy))-y;
  if(!(w>0&&h>0)||w===canvas.width&&h===canvas.height)return canvas;
  const cropped=document.createElement('canvas');cropped.width=w;cropped.height=h;
  const ctx=cropped.getContext('2d');if(!ctx)return canvas;
  ctx.drawImage(canvas,x,y,w,h,0,0,w,h);return cropped;
}

/** Copy the rendered scene and its visible content overlays, without workspace controls. */
export async function captureCanvasPng(host:HTMLElement,canvas:HTMLCanvasElement,render:()=>void,content?:ContentFrame):Promise<Blob>{
  const width=host.clientWidth,height=host.clientHeight;
  if(!width||!height||!canvas.width||!canvas.height)throw Error('画布尚未准备好');
  const output=textCanvas();
  output.width=canvas.width;output.height=canvas.height;
  const context=output.getContext('2d');
  if(!context)throw Error('无法创建图片');

  // The drawing buffer is normally discarded after a frame. Render and copy
  // in the same task without changing the renderer's persistent settings.
  render();
  context.drawImage(canvas,0,0);
  context.scale(output.width/width,output.height/height);
  const bounds=content&&contentBounds(content);
  // A keyboard export may happen with the pointer still on a line.
  // Paint the ordinary title and marker colours, restoring live state
  // synchronously even if a failed capture throws before toBlob.
  const traced=Array.from(host.querySelectorAll<HTMLElement>('[data-traced]'),
    el=>({el,value:el.dataset.traced!}));
  for(const {el} of traced)delete el.dataset.traced;
  try{paintOverlays(context,host,bounds);}
  finally{for(const {el,value} of traced)el.dataset.traced=value;}
  const result=bounds?trimCanvas(output,bounds,width,height):output;
  return new Promise((resolve,reject)=>result.toBlob(blob=>blob?resolve(blob):reject(Error('无法生成 PNG 图片')),'image/png'));
}

/** The titles are HTML over WebGL. Use their live layout and computed styles,
 * including actual wrapped line positions, instead of projecting them again. */
function paintOverlays(context:CanvasRenderingContext2D,host:HTMLElement,bounds?:Bounds){
  const origin=host.getBoundingClientRect();
  const isVisible=(element:HTMLElement)=>{
    const style=getComputedStyle(element),rect=element.getBoundingClientRect();
    return style.display!=='none'&&style.visibility==='visible'&&Number(style.opacity)>0&&
      rect.width>0&&rect.height>0&&rect.right>origin.left&&rect.left<origin.right&&rect.bottom>origin.top&&rect.top<origin.bottom;
  };
  const alpha=(element:HTMLElement)=>{
    let value=1;
    for(let current:HTMLElement|null=element;current&&current!==host;current=current.parentElement)
      value*=Number(getComputedStyle(current).opacity);
    return value;
  };
  const rect=(element:HTMLElement)=>{
    const r=element.getBoundingClientRect();
    return {x:r.left-origin.left,y:r.top-origin.top,width:r.width,height:r.height};
  };
  const box=(element:HTMLElement,style=getComputedStyle(element))=>{
    const r=rect(element);
    bounds?.include(r.x,r.y,r.width,r.height);
    context.save();context.globalAlpha=alpha(element);
    const radius=Math.min(parseFloat(style.borderTopLeftRadius)||0,r.width/2,r.height/2);
    context.beginPath();context.roundRect(r.x,r.y,r.width,r.height,radius);
    context.fillStyle=style.backgroundColor;context.fill();
    const border=parseFloat(style.borderTopWidth)||0;
    if(border>0&&style.borderTopStyle!=='none'){
      context.strokeStyle=style.borderTopColor;context.lineWidth=border;context.stroke();
    }
    context.restore();
  };
  const text=(element:HTMLElement,clip:HTMLElement=element,style=getComputedStyle(element),clipStyle=getComputedStyle(clip))=>{
    const r=rect(clip);
    const left=r.x+(parseFloat(clipStyle.borderLeftWidth)||0)+(parseFloat(clipStyle.paddingLeft)||0);
    const right=r.x+r.width-(parseFloat(clipStyle.borderRightWidth)||0)-(parseFloat(clipStyle.paddingRight)||0);
    context.save();context.globalAlpha=alpha(element);
    context.beginPath();context.rect(left,r.y,Math.max(0,right-left),r.height);context.clip();
    context.font=`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.fillStyle=style.color;context.textBaseline='top';
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    let node:Node|null;
    while((node=walker.nextNode())){
      if(!(node.parentElement instanceof HTMLElement)||!isVisible(node.parentElement))continue;
      const content=node.textContent??'';
      // The DOM range starts at the inline font box. Canvas's "top" baseline
      // can sit above that box when a Chinese fallback font is used.
      const ascent=context.measureText(content).fontBoundingBoxAscent;
      const baselineOffset=Number.isFinite(ascent)?ascent:0;
      const range=document.createRange();
      const characters:{character:string;x:number;y:number;right:number}[]=[];
      let offset=0;
      const graphemes=typeof Intl.Segmenter==='function'
        ?[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(content)].map(part=>part.segment)
        :Array.from(content);
      for(const character of graphemes){
        range.setStart(node,offset);offset+=character.length;range.setEnd(node,offset);
        const characterRect=range.getBoundingClientRect();
        if(!characterRect.width||!characterRect.height)continue;
        const x=characterRect.left-origin.left,y=characterRect.top-origin.top;
        characters.push({character,x,y,right:characterRect.right-origin.left});
      }
      const truncated=clipStyle.whiteSpace==='nowrap'&&clipStyle.textOverflow==='ellipsis'&&
        characters.some(character=>character.right>right+.5);
      const ellipsisWidth=context.measureText('…').width;
      for(const character of characters){
        if(!truncated||character.right<=right-ellipsisWidth+.5)context.fillText(character.character,character.x,character.y+baselineOffset);
      }
      if(truncated&&characters.length)context.fillText('…',Math.max(left,right-ellipsisWidth),characters[0]!.y+baselineOffset);
      range.detach();
    }
    context.restore();
  };
  const overlay=(selector:string)=>host.querySelectorAll<HTMLElement>(selector);

  // Relation leaders sit beneath their captions. Their CSS transform rotates
  // around the left centre; include the circular anchor in the crop as well.
  for(const item of overlay('[data-relation-leader]'))if(isVisible(item)){
    const style=getComputedStyle(item),matrix=new DOMMatrixReadOnly(style.transform),parent=item.offsetParent as HTMLElement|null;
    const parentRect=parent?.getBoundingClientRect()??origin,r=rect(item);
    const x=parentRect.left-origin.left+item.offsetLeft,y=parentRect.top-origin.top+item.offsetTop;
    const pivotY=item.offsetHeight/2;
    const anchorX=x+matrix.e+matrix.a*.5+matrix.c*(.5-pivotY);
    const anchorY=y+pivotY+matrix.f+matrix.b*.5+matrix.d*(.5-pivotY);
    bounds?.include(r.x,r.y,r.width,r.height);bounds?.include(anchorX-2.5,anchorY-2.5,5,5);
    context.save();context.globalAlpha=alpha(item);context.fillStyle=style.backgroundColor;
    context.translate(x,y+pivotY);context.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f);
    context.translate(0,-pivotY);context.fillRect(0,0,item.offsetWidth,item.offsetHeight||1);
    context.beginPath();context.arc(.5,.5,2.5,0,Math.PI*2);context.fill();context.restore();
  }
  // Captions sit beneath the title overlay in the UI.
  for(const item of overlay('[data-authored-edge-label]'))if(isVisible(item)){
    if(item.hasAttribute('data-relation-caption')){
      // Resolve the same CSS in its ordinary state, regardless of a hovered,
      // keyboard-focused or selected button at the moment of capture. The
      // original element still supplies each wrapped glyph's live position.
      const sample=item.cloneNode(false) as HTMLElement;
      sample.removeAttribute('aria-pressed');sample.removeAttribute('data-traced');sample.setAttribute('aria-hidden','true');
      Object.assign(sample.style,{position:'fixed',left:'-10000px',top:'-10000px',transform:'none',pointerEvents:'none'});
      item.parentElement!.appendChild(sample);
      const style=getComputedStyle(sample);
      box(item,style);text(item,item,style,style);sample.remove();
    }else{box(item);text(item);}
  }
  for(const item of overlay('.spatial-labels [data-title-leader]'))if(isVisible(item)){
    const style=getComputedStyle(item),matrix=new DOMMatrixReadOnly(style.transform),parent=item.offsetParent as HTMLElement|null;
    const parentRect=parent?.getBoundingClientRect()??origin;
    context.save();context.globalAlpha=alpha(item);context.fillStyle=style.backgroundColor;
    context.translate(parentRect.left-origin.left+item.offsetLeft,parentRect.top-origin.top+item.offsetTop);
    context.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f);
    context.fillRect(0,0,item.offsetWidth,item.offsetHeight||1);context.restore();
  }
  for(const item of overlay('.reading-plane-title'))if(isVisible(item)){
    text(item);
    const style=getComputedStyle(item),r=rect(item),rule=parseFloat(style.getPropertyValue('--rule'))||0;
    if(rule>0){context.save();context.globalAlpha=alpha(item)*.32;context.fillStyle=style.color;context.fillRect(r.x+r.width+7,r.y+r.height/2,rule,1);context.restore();}
  }
  for(const item of overlay('.spatial-labels [data-reading-step]')){
    if(item.hidden||getComputedStyle(item).visibility!=='visible')continue;
    const style=getComputedStyle(item),matrix=new DOMMatrixReadOnly(style.transform),parent=item.offsetParent as HTMLElement|null;
    const parentRect=parent?.getBoundingClientRect()??origin;
    context.save();context.globalAlpha=alpha(item);context.strokeStyle=style.color;context.lineWidth=2;
    context.translate(parentRect.left-origin.left+item.offsetLeft,parentRect.top-origin.top+item.offsetTop);
    context.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f);
    context.translate(-5,-4);context.rotate(Math.PI/4);
    context.beginPath();context.moveTo(0,6);context.lineTo(0,0);context.lineTo(6,0);context.stroke();context.restore();
  }
  for(const item of overlay('.spatial-label'))if(isVisible(item)){
    box(item);
    for(const part of item.querySelectorAll<HTMLElement>('.spatial-label-text,.spatial-label-sub'))if(isVisible(part))text(part,item);
  }
  // Link marks use generated content, which has no DOM text node for the
  // range-based title painter. Draw the badge and its number together.
  for(const item of overlay('[data-authored-edge-labels] [data-link-mark]'))if(isVisible(item)){
    const value=item.getAttribute('data-link-mark');
    if(!value||!/^\d+$/.test(value))continue;
    const r=rect(item);
    let left=Math.max(0,r.x),top=Math.max(0,r.y),right=Math.min(origin.width,r.x+r.width),bottom=Math.min(origin.height,r.y+r.height);
    for(let parent=item.parentElement;parent&&parent!==host;parent=parent.parentElement){
      const style=getComputedStyle(parent),p=parent.getBoundingClientRect();
      if(/^(hidden|clip|auto|scroll)$/.test(style.overflowX)){
        left=Math.max(left,p.left-origin.left+parent.clientLeft);right=Math.min(right,p.left-origin.left+parent.clientLeft+parent.clientWidth);
      }
      if(/^(hidden|clip|auto|scroll)$/.test(style.overflowY)){
        top=Math.max(top,p.top-origin.top+parent.clientTop);bottom=Math.min(bottom,p.top-origin.top+parent.clientTop+parent.clientHeight);
      }
    }
    if(right<=left||bottom<=top||alpha(item)<=0)continue;
    // Sample a caption's ordinary state so its hover and traced rules cannot
    // leak into the generated mark's computed styles.
    const caption=item.closest<HTMLElement>('[data-relation-caption]');
    const sample=item.cloneNode(false) as HTMLElement;
    let sampleParent:HTMLElement=sample;
    if(caption){
      sampleParent=caption.cloneNode(false) as HTMLElement;
      sampleParent.removeAttribute('aria-pressed');sampleParent.removeAttribute('data-traced');
      sampleParent.appendChild(sample);
    }
    sampleParent.setAttribute('aria-hidden','true');
    Object.assign(sampleParent.style,{position:'fixed',left:'-10000px',top:'-10000px',transform:'none',pointerEvents:'none'});
    (caption?.parentElement??item.parentElement)!.appendChild(sampleParent);
    const style=getComputedStyle(sample);
    bounds?.include(left,top,right-left,bottom-top);
    context.save();context.globalAlpha=alpha(item);
    context.beginPath();context.rect(left,top,right-left,bottom-top);context.clip();
    const radius=Math.min(parseFloat(style.borderTopLeftRadius)||0,r.width/2,r.height/2);
    context.beginPath();context.roundRect(r.x,r.y,r.width,r.height,radius);
    context.fillStyle=style.backgroundColor;context.fill();
    context.font=`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.fillStyle=style.color;context.textAlign='center';context.textBaseline='middle';
    const digits=context.font;
    const numberWidth=context.measureText(value).width;
    const prefix=getComputedStyle(sample,'::before');
    context.font=prefix.fontWeight+' '+prefix.fontSize+' '+prefix.fontFamily;
    const prefixWidth=context.measureText('#').width;
    context.fillText('#',r.x+(r.width-numberWidth)/2,r.y+r.height/2);
    context.font=digits;
    context.fillText(value,r.x+(r.width+prefixWidth)/2,r.y+r.height/2);
    context.restore();sampleParent.remove();
  }
}

export function downloadCanvasPng(blob:Blob,projectName:string):void{
  const name=projectName.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/\s+$/,'').slice(0,100)||'画布';
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=`${name}-画布.png`;
  document.body.appendChild(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),60000);
}

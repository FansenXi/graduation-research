/** Copy the rendered scene and its visible content overlays, without workspace controls. */
export async function captureCanvasPng(host:HTMLElement,canvas:HTMLCanvasElement,render:()=>void):Promise<Blob>{
  const width=host.clientWidth,height=host.clientHeight;
  if(!width||!height||!canvas.width||!canvas.height)throw Error('画布尚未准备好');
  const output=document.createElement('canvas');
  output.width=canvas.width;output.height=canvas.height;
  const context=output.getContext('2d');
  if(!context)throw Error('无法创建图片');

  // The drawing buffer is normally discarded after a frame. Render and copy
  // in the same task without changing the renderer's persistent settings.
  render();
  context.drawImage(canvas,0,0);
  context.scale(output.width/width,output.height/height);
  paintOverlays(context,host);
  return new Promise((resolve,reject)=>output.toBlob(blob=>blob?resolve(blob):reject(Error('无法生成 PNG 图片')),'image/png'));
}

/** The titles are HTML over WebGL. Use their live layout and computed styles,
 * including actual wrapped line positions, instead of projecting them again. */
function paintOverlays(context:CanvasRenderingContext2D,host:HTMLElement){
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
  const box=(element:HTMLElement)=>{
    const style=getComputedStyle(element),r=rect(element);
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
  const text=(element:HTMLElement,clip:HTMLElement=element)=>{
    const style=getComputedStyle(element),clipStyle=getComputedStyle(clip),r=rect(clip);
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

  // Captions and semantic counts sit beneath the title overlay in the UI.
  for(const item of overlay('[data-authored-edge-label],.semantic-badge > button'))if(isVisible(item)){box(item);text(item);}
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
}

export function downloadCanvasPng(blob:Blob,projectName:string):void{
  const name=projectName.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/\s+$/,'').slice(0,100)||'画布';
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=`${name}-画布.png`;
  document.body.appendChild(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),60000);
}

import {useLayoutEffect,type RefObject} from 'react';
import './writing-prompt.css';

/** Position the existing form without remounting its input or changing focus.
 * The display id is view-specific: a shared record can appear several times.
 * With no visible target keep the full context and a regular modal instead. */
export function useWritingPrompt(ref:RefObject<HTMLElement|null>,renderId?:string){
  useLayoutEffect(()=>{
    const prompt=ref.current;
    const frame=document.querySelector<HTMLElement>('main.canvas-frame');
    const host=frame?.querySelector<HTMLElement>('.spatial-canvas-host');
    if(!prompt||!frame||!host||!renderId)return;
    const title=host.querySelector<HTMLElement>('.spatial-label[data-render-id="'+CSS.escape(renderId)+'"]');
    if(!title)return;
    const place=()=>{
      const anchor=title.dataset.visible==='true'?title.getBoundingClientRect():undefined;
      const area=host.getBoundingClientRect();
      const left=Math.max(0,area.left)+10,right=Math.min(innerWidth,area.right)-10;
      const top=Math.max(0,area.top,frame.querySelector('.canvas-tool-capsule')?.getBoundingClientRect().bottom??0)+8;
      const bottom=Math.min(innerHeight,area.bottom)-38;
      if(!anchor||!anchor.width||anchor.right<left||anchor.left>right||anchor.top>bottom||anchor.bottom<top||
        right-left<340||bottom-top<155){
        delete prompt.dataset.atTopic;
        return;
      }
      prompt.dataset.atTopic='true';
      prompt.style.setProperty('--writing-width',Math.min(420,Math.floor(right-left))+'px');
      const {width,height}=prompt.getBoundingClientRect();
      const x=Math.min(right-width,Math.max(left,(anchor.left+anchor.right-width)/2));
      // Leave room for the marker either above or below its title.
      const above=anchor.top-42-height,below=anchor.bottom+42;
      const y=below+height<=bottom?below:above>=top?above:
        (anchor.top-top>bottom-anchor.bottom?top:Math.max(top,bottom-height));
      prompt.style.setProperty('--writing-x',Math.round(x)+'px');
      prompt.style.setProperty('--writing-y',Math.round(y)+'px');
    };
    place();
    // Geometry is independent of each keystroke. Reconsider placement when
    // resizing the workspace, adding queued inputs or revealing a warning.
    const observer=new ResizeObserver(place);
    observer.observe(host);observer.observe(prompt);observer.observe(title);
    // The WebGL label can move a frame after its host is resized. Follow
    // only this display's transform, not every label or every style write.
    let previous=title.style.transform,visible=title.dataset.visible;
    const movement=new MutationObserver(()=>{
      if(title.style.transform===previous&&title.dataset.visible===visible)return;
      previous=title.style.transform;visible=title.dataset.visible;place();
    });
    movement.observe(title,{attributes:true,attributeFilter:['style','data-visible']});
    return ()=>{movement.disconnect();observer.disconnect();delete prompt.dataset.atTopic;};
  },[ref,renderId]);
}

import type {LabelRect} from './label-collision.js';
import type {LabelLine} from './edge-label-placement.js';
import {placeRelationPreview} from './relation-preview-placement.js';

interface Scene {
  width:number;
  height:number;
  obstacles:readonly LabelRect[];
  branchButton?:HTMLElement;
  preview?:{rect:LabelRect;text:string};
}

/** Hovering a stroke lights the same path and caption as hovering its
 * name. Only deliberate inspection of the name opens the participant list. */
export function captionTrace(root:HTMLElement,geometry:()=>readonly LabelLine[]){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  const outline=document.createElementNS(ns,'path');
  outline.setAttribute('stroke','#071118');
  outline.setAttribute('stroke-width','5');
  svg.append(outline,path);
  const tip=document.createElement('div');
  tip.dataset.relationEndpoints='';
  tip.setAttribute('aria-hidden','true');
  const positions=new WeakMap<HTMLElement,LabelRect>();
  let scene:Scene|undefined,hovered:HTMLElement|undefined,focused:HTMLElement|undefined,lit:HTMLElement|undefined;
  let measured:{text:string;cap:number;width:number;height:number}|undefined;
  function light(button?:HTMLElement){
    if(lit===button)return;
    if(lit)delete lit.dataset.traced;
    lit=button;
    if(lit)lit.dataset.traced='true';
  }
  function hide(){light();svg.remove();tip.remove();}
  function update(){
    const inspecting=hovered??(focused?.matches(':focus-visible')?focused:undefined);
    if(scene?.preview&&!inspecting){
      light();svg.remove();
      show(scene,scene.preview.rect,scene.preview.text,[],true);
      return;
    }
    const button=inspecting??scene?.branchButton;
    const id=button?.dataset.relationCaption;
    if(!scene||!id||button?.style.visibility==='hidden'||button?.parentNode!==root){
      hide();
      return;
    }
    const lines=geometry().filter(line=>line.displayId===id);
    if(!lines.length){hide();return;}
    let d='';
    for(const {from,to} of lines){
      d+='M'+from.x+' '+from.y+'L'+to.x+' '+to.y+
        'm-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0';
    }
    light(button);
    if(!svg.parentNode)root.prepend(svg);
    svg.dataset.relationTrace=id;
    if(path.getAttribute('d')!==d){path.setAttribute('d',d);outline.setAttribute('d',d);}
    const rect=positions.get(button),text=button.getAttribute('aria-description');
    if(!inspecting||!rect||!text){tip.remove();return;}
    show(scene,rect,text,lines,false);
  }
  function show(scene:Scene,rect:LabelRect,text:string,lines:readonly LabelLine[],topic:boolean){
    tip.toggleAttribute('data-title-preview',topic);
    tip.toggleAttribute('data-relation-endpoints',!topic);
    const {width,height,obstacles}=scene;
    const cap=Math.min(320,width-12);
    if(cap<=0){tip.remove();return;}
    if(!tip.parentNode)root.append(tip);
    // Measure only on new content or a change of wrapping width. Panning
    // reuses the dimensions and the current frame's existing obstacles.
    if(!measured||text!==measured.text||cap!==measured.cap){
      tip.textContent=text;
      tip.style.maxHeight='';
      tip.style.maxWidth=cap+'px';
      measured={text,cap,width:Math.ceil(tip.offsetWidth),height:Math.ceil(tip.offsetHeight)};
    }
    const box=placeRelationPreview(rect,measured,scene,obstacles,lines);
    if(!box){
      // Even a full canvas must leave the caption clickable. Prefer the
      // larger side of the caption and keep the overlay inside the viewport.
      const below=rect.y<height/2,maxHeight=(below?height-rect.y-rect.height:rect.y)-12;
      tip.style.maxHeight=Math.max(0,maxHeight)+'px';
      const x=Math.max(6,Math.min(width-6-measured.width,rect.x+(rect.width-measured.width)/2));
      tip.style.transform='translate('+x+'px,'+(below?rect.y+rect.height+6:Math.max(6,rect.y-measured.height-6))+'px)';
    }else{
      tip.style.maxHeight='';
      tip.style.transform='translate('+box.x+'px,'+box.y+'px)';
    }
  }
  return {
    bind(button:HTMLButtonElement){
      button.onpointerenter=()=>{hovered=button;update();};
      button.onpointerleave=()=>{hovered=undefined;update();};
      button.onfocus=()=>{focused=button;update();};
      button.onblur=()=>{focused=undefined;update();};
    },
    place(element:HTMLElement,rect:LabelRect){positions.set(element,rect);},
    refresh(frame?:Scene){
      scene=frame;
      if(hovered?.parentNode!==root)hovered=undefined;
      if(focused?.parentNode!==root)focused=undefined;
      update();
    },
    remove:hide,
  };
}

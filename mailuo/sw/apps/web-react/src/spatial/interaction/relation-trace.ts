import type {LabelRect} from './label-collision.js';
import type {LabelLine} from './edge-label-placement.js';
import {showHint} from './reading-hint.js';
import type {ScreenPositionTable} from './LabelLayer.js';

/** Keyboard, caption and stroke hover all resolve through the same display.
 * A display may have two branches, even when only one owns the button. */
export function captionTrace(root:HTMLElement,geometry:()=>readonly LabelLine[],positions:{current:ScreenPositionTable}){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.append(path);
  const tip=document.createElement('div');
  tip.dataset.relationEndpoints='';
  tip.setAttribute('aria-hidden','true');
  const placed=new Map<string,{element:HTMLElement;rect:LabelRect;nodes:readonly string[]}>();
  let hovered:HTMLElement|undefined,focused:HTMLElement|undefined,branch:string|null=null;
  let marked:HTMLElement[]=[];
  function clearMarks(){
    for(const item of marked)delete item.dataset.traced;
    marked=[];
  }
  function hide(){clearMarks();svg.remove();tip.remove();}
  function update(){
    if(!hovered&&!focused&&!branch){hide();return;}
    const lines=geometry();
    const id=hovered?.dataset.relationCaption??lines.find(line=>line.renderId===branch)?.displayId??
      (focused?.matches(':focus-visible')?focused.dataset.relationCaption:undefined);
    const current=id&&placed.get(id);
    if(!current){hide();return;}
    const {element,rect,nodes}=current;
    let d='';
    for(const line of lines){
      if(line.displayId!==id)continue;
      const {from,to}=line;
      d+='M'+from.x+' '+from.y+'L'+to.x+' '+to.y+
        'm-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0';
    }
    if(!d){hide();return;}
    if(!svg.parentNode)root.prepend(svg);
    svg.dataset.relationTrace=id;
    if(path.getAttribute('d')!==d)path.setAttribute('d',d);
    clearMarks();
    marked.push(element);
    for(const label of root.parentElement?.querySelectorAll<HTMLElement>('.spatial-label[data-visible="true"]')??[]){
      if(nodes.includes(label.dataset.renderId!))marked.push(label);
    }
    for(const item of marked)item.dataset.traced=id;
    const text=element.getAttribute('aria-description');
    if(text)showHint(root,tip,text,rect,positions.current);
    else tip.remove();
  }
  return {
    bind(button:HTMLButtonElement){
      button.onpointerenter=()=>{hovered=button;update();};
      button.onpointerleave=()=>{hovered=undefined;update();};
      button.onfocus=()=>{focused=button;update();};
      button.onblur=()=>{focused=undefined;update();};
    },
    begin(){placed.clear();},
    place(element:HTMLElement,rect:LabelRect,nodes:readonly string[]){
      placed.set(element.dataset.relationCaption!,{element,rect,nodes});
    },
    refresh(renderId?:string|null){
      branch=renderId??null;
      if(hovered?.parentNode!==root)hovered=undefined;
      if(focused?.parentNode!==root)focused=undefined;
      update();
    },
    remove:hide,
  };
}

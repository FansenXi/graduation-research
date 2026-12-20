import type {LabelRect} from './label-collision.js';
import type {LabelLine} from './edge-label-placement.js';
import {showHint} from './reading-hint.js';
import type {ScreenPositionTable} from './LabelLayer.js';

/** Keyboard, caption and stroke hover all resolve through the same display.
 * A display may have two branches, even when only one owns the button. */
export function captionTrace(root:HTMLElement,geometry:()=>readonly LabelLine[],positions:{current:ScreenPositionTable}){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  const outline=document.createElementNS(ns,'path');
  outline.setAttribute('stroke','#071118');
  outline.setAttribute('stroke-width','5');
  svg.append(outline,path);
  const tip=document.createElement('div');
  tip.dataset.relationEndpoints='';
  tip.setAttribute('aria-hidden','true');
  const placed=new Map<string,{element:HTMLElement;rect?:LabelRect;nodes:readonly string[]}>();
  let hovered:HTMLElement|undefined,focused:HTMLElement|undefined,branch:string|null=null;
  const marked:HTMLElement[]=[];
  function clearMarks(){
    for(const item of marked)delete item.dataset.traced;
    marked.length=0;
  }
  // Trace crossings immediately. Only a deliberate pause on the same
  // relation opens text. Direct caption hover and keyboard focus skip it.
  let dwell:ReturnType<typeof setTimeout>|undefined;
  let pending:string|undefined,ready=false;
  function cancelPreview(){
    clearTimeout(dwell);
    dwell=undefined;pending=undefined;ready=false;
  }
  function hide(){cancelPreview();clearMarks();svg.remove();tip.remove();}
  function update(){
    if(!hovered&&!focused&&!branch){hide();return;}
    const lines=geometry();
    const hit=branch?lines.find(line=>line.renderId===branch):undefined;
    const id=hovered?.dataset.relationCaption??hovered?.dataset.linkCaption??hit?.displayId??
      (focused?.matches(':focus-visible')?focused.dataset.relationCaption:undefined);
    if(!id){hide();return;}
    const current=placed.get(id);
    if(!current?.rect&&hit?.displayId!==id){hide();return;}
    const trace=lines.filter(line=>line.displayId===id);
    let d='';
    for(const line of trace){
      const {from,to}=line;
      d+='M'+from.x+' '+from.y+'L'+to.x+' '+to.y+
        'm-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0';
    }
    if(!d){hide();return;}
    if(!svg.parentNode)root.prepend(svg);
    svg.dataset.relationTrace=id;
    if(path.getAttribute('d')!==d){path.setAttribute('d',d);outline.setAttribute('d',d);}
    clearMarks();
    // The stroke exists even when a many-party junction has no caption.
    if(!current){cancelPreview();tip.remove();return;}
    const {element,rect,nodes}=current;
    marked.push(element);
    const key=element.firstElementChild?.getAttribute('data-link-mark');
    if(key)marked.push(...root.querySelectorAll<HTMLElement>(`[data-link-end][data-link-mark="${key}"]`));
    for(const label of root.parentElement?.querySelectorAll<HTMLElement>('.spatial-label[data-visible="true"]')??[]){
      if(nodes.includes(label.dataset.renderId!))marked.push(label);
    }
    for(const item of marked)item.dataset.traced=id;
    if(!hovered&&hit?.displayId===id&&rect){
      if(pending!==id){
        cancelPreview();
        pending=id;
        dwell=setTimeout(()=>{ready=true;update();},260);
      }
      if(!ready){tip.remove();return;}
    }else cancelPreview();
    const names=element.dataset.semanticNames;
    const bundled=element.dataset.semanticCount!==undefined;
    const text=[names,element.getAttribute('aria-description')].filter(Boolean).join('\n');
    if(bundled){tip.setAttribute('role','tooltip');tip.removeAttribute('aria-hidden');}
    else{tip.removeAttribute('role');tip.setAttribute('aria-hidden','true');}
    if(text&&rect)showHint(root,tip,text,rect,positions.current,trace);
    else if(hit&&text){
      // A completely surrounded name has no button on screen. Tracing the
      // live stroke can still identify the relationship and both people.
      const x=(hit.from.x+hit.to.x)/2,y=(hit.from.y+hit.to.y)/2;
      showHint(root,tip,bundled?text:element.textContent+'\n'+text,{x,y,width:1,height:1},positions.current,trace);
    }
    else tip.remove();
  }
  function bindHover(el:HTMLElement){
    el.onpointerenter=()=>{hovered=el;update();};
    el.onpointerleave=()=>{if(hovered===el){hovered=undefined;update();}};
  }
  return {
    // Alternate pointer targets for the same caption. Keyboard and assistive
    // technology keep a single action with the full title and endpoint names.
    bindEnd(mark:HTMLElement,caption:HTMLButtonElement){
      mark.dataset.spatialUi='1';
      mark.dataset.linkCaption=caption.dataset.relationCaption;
      bindHover(mark);
      mark.onclick=()=>{
        if(mark.parentNode===root&&caption.parentNode===root&&caption.style.visibility==='visible'&&
          mark.dataset.linkCaption===caption.dataset.relationCaption)caption.click();
      };
    },
    bind(button:HTMLButtonElement){
      bindHover(button);
      button.onfocus=()=>{focused=button;update();};
      button.onblur=()=>{focused=undefined;update();};
    },
    begin(){placed.clear();},
    place(element:HTMLElement,rect:LabelRect|undefined,nodes:readonly string[]){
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

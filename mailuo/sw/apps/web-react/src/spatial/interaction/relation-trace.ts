import type {LabelRect} from './label-collision.js';
import type {LabelLine} from './edge-label-placement.js';

/** One transient SVG for the whole canvas. Geometry is read on demand, so
 * neither pointer movement nor keyboard navigation changes graph selection. */
export function captionTrace(root:HTMLElement,geometry:()=>readonly LabelLine[]){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.append(path);
  const tip=document.createElement('div');
  tip.dataset.relationEndpoints='';
  tip.setAttribute('aria-hidden','true');
  const positions=new WeakMap<HTMLElement,{rect:LabelRect;width:number;height:number}>();
  function hide(){svg.remove();tip.remove();}
  let hovered:HTMLElement|undefined,focused:HTMLElement|undefined;
  function update(){
    const button=hovered??(focused?.matches(':focus-visible')?focused:undefined);
    const id=button?.dataset.relationCaption;
    if(!id||button?.style.visibility==='hidden'||button?.parentNode!==root){
      hide();
      return;
    }
    let d='';
    for(const line of geometry()){
      if(line.displayId!==id)continue;
      const {from,to}=line;
      d+='M'+from.x+' '+from.y+'L'+to.x+' '+to.y+
        'm-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0';
    }
    if(!d){hide();return;}
    if(!svg.parentNode)root.prepend(svg);
    svg.dataset.relationTrace=id;
    if(path.getAttribute('d')!==d)path.setAttribute('d',d);
    const position=positions.get(button),text=button.getAttribute('aria-description');
    if(!position||!text){tip.remove();return;}
    const {rect,width,height}=position;
    const below=rect.y<height/2;
    const center=Math.min(width-8,Math.max(8,rect.x+rect.width/2));
    const cap=Math.min(320,width-16);
    const x=Math.max(8,Math.min(width-8-cap,center-cap/2));
    if(tip.textContent!==text)tip.textContent=text;
    tip.style.width=cap+'px';
    tip.style.maxHeight=(height/2-rect.height-16)+'px';
    tip.style.transform='translate('+x+'px,'+(below?rect.y+rect.height+6:rect.y-6)+'px)'+(below?'':' translateY(-100%)');
    if(!tip.parentNode)root.append(tip);
  }
  return {
    bind(button:HTMLButtonElement){
      button.onpointerenter=()=>{hovered=button;update();};
      button.onpointerleave=()=>{hovered=undefined;update();};
      button.onfocus=()=>{focused=button;update();};
      button.onblur=()=>{focused=undefined;update();};
    },
    place(element:HTMLElement,rect:LabelRect,width:number,height:number){
      positions.set(element,{rect,width,height});
    },
    refresh(){
      if(hovered?.parentNode!==root)hovered=undefined;
      if(focused?.parentNode!==root)focused=undefined;
      update();
    },
    remove:hide,
  };
}

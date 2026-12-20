import {markColor,markWidth} from './relation-pairs.js';
import type {placeLinkEnds} from './relation-marks.js';

function makeMark(key:number){
  const el=document.createElement('span');
  el.setAttribute('aria-hidden','true');
  el.dataset.linkMark=String(key);
  el.style.width=markWidth(key)+'px';
  el.style.backgroundColor=markColor(key);
  return el;
}

export function markCaption(element:HTMLElement,key:number|undefined){
  const previous=element.firstElementChild;
  if(key&&previous?.getAttribute('data-link-mark')===String(key))return;
  if(!key&&!previous&&!element.style.getPropertyValue('--link-inset'))return;
  previous?.remove();
  if(key){
    element.style.setProperty('--link-inset',markWidth(key)+8+'px');
    element.style.setProperty('--link-color',markColor(key));
    element.prepend(makeMark(key));
  }else{
    element.style.removeProperty('--link-inset');
    element.style.removeProperty('--link-color');
  }
}

/** Reuse nodes across camera ticks. A missing caption clears both marks
 * even when the two record titles themselves remain on screen. */
export function linkMarkLayer(root:HTMLElement,bindEnd:(mark:HTMLElement,caption:HTMLButtonElement)=>void){
  const elements=new Map<number,{caption:HTMLElement;ends:HTMLElement[]}>();
  return {
    update(pairs:ReturnType<typeof placeLinkEnds>,shown:Map<number,HTMLElement>){
      for(const [key,{ends}] of elements)if(!shown.has(key)){
        for(const el of ends)el.remove();
        elements.delete(key);
      }
      for(const [key,caption] of shown){
        const marks=pairs.get(key)!;
        let group=elements.get(key);
        // A number is local to the current projection. Rebind even if a
        // different caption has just inherited the same number.
        if(group?.caption!==caption){
          for(const el of group?.ends??[])el.remove();
          const ends=marks.map(()=>makeMark(key));
          if(caption instanceof HTMLButtonElement)for(const el of ends)bindEnd(el,caption);
          root.append(...ends);
          group={caption,ends};elements.set(key,group);
        }
        const title=`#${key} · ${caption.getAttribute('aria-label')||caption.title}`;
        for(const [i,mark] of marks.entries()){
          const el=group.ends[i]!;
          if(el.dataset.linkEnd!==mark.end)el.dataset.linkEnd=mark.end;
          if(el.title!==title)el.title=title;
          el.style.opacity=caption.style.opacity;
          el.style.transform='translate('+mark.x+'px,'+mark.y+'px)';
        }
      }
    },
    clear(){for(const {ends} of elements.values())for(const el of ends)el.remove();elements.clear();},
  };
}

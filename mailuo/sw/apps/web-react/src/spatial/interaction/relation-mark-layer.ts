import {markWidth,type placeLinkEnds} from './relation-marks.js';

const colors=['#93cbe6','#eaca91','#83cebb','#c6b6eb','#e9abaa','#b8d28e','#a3b9f0'];
function makeMark(key:number){
  const el=document.createElement('span');
  el.setAttribute('aria-hidden','true');
  el.dataset.linkMark=String(key);
  el.style.width=markWidth(key)+'px';
  el.style.backgroundColor=colors[(key-1)%colors.length]!;
  return el;
}

export function markCaption(element:HTMLElement,key:number|undefined){
  const previous=element.firstElementChild;
  if(key&&previous?.getAttribute('data-link-mark')===String(key))return;
  if(!key&&!previous&&!element.style.getPropertyValue('--link-inset'))return;
  previous?.remove();
  if(key){
    element.style.setProperty('--link-inset',markWidth(key)+8+'px');
    element.prepend(makeMark(key));
  }else element.style.removeProperty('--link-inset');
}

/** Reuse nodes across camera ticks. A missing caption clears both marks
 * even when the two record titles themselves remain on screen. */
export function linkMarkLayer(root:HTMLElement){
  const elements=new Map<number,HTMLElement[]>();
  return {
    update(pairs:ReturnType<typeof placeLinkEnds>,shown:Map<number,number>){
      for(const [key,ends] of elements)if(!shown.has(key)){
        for(const el of ends)el.remove();
        elements.delete(key);
      }
      for(const [key,opacity] of shown){
        const marks=pairs.get(key)!;
        let ends=elements.get(key);
        if(!ends){
          ends=marks.map(()=>makeMark(key));
          root.append(...ends);
          elements.set(key,ends);
        }
        for(const [i,mark] of marks.entries()){
          const el=ends[i]!;
          if(el.dataset.linkEnd!==mark.end)el.dataset.linkEnd=mark.end;
          el.style.opacity=String(opacity);
          el.style.transform='translate('+mark.x+'px,'+mark.y+'px)';
        }
      }
    },
    clear(){for(const ends of elements.values())for(const el of ends)el.remove();elements.clear();},
  };
}

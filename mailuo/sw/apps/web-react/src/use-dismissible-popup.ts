import {useEffect,useRef,type RefObject} from 'react';

// The file panel, snapshot viewer and transient menus share one popup owner.
// A command menu also relinquishes keyboard focus when its owner loses focus.
// Panels with an active form or a native file-picker handoff keep their data.
const closers=new Map<symbol,()=>void>();

export function useDismissiblePopup<T extends HTMLElement>(open:boolean,onClose:()=>void,
  anchor?:RefObject<HTMLElement|null>,kind:'panel'|'menu'='panel'):RefObject<T|null>{
  const ref=useRef<T>(null);
  const id=useRef(Symbol('popup'));
  const closeRef=useRef(onClose);
  closeRef.current=onClose;
  useEffect(()=>{
    if(!open)return;
    const self=id.current;
    for(const [other,close] of [...closers]){
      if(other!==self)close();
    }
    const close=()=>{
      if(closers.delete(self))closeRef.current();
    };
    closers.set(self,close);
    const inside=(target:EventTarget|null)=>target instanceof Node&&
      (ref.current?.contains(target)||anchor?.current?.contains(target));
    const leave=(event:Event)=>{if(!inside(event.target))close();};
    // Pointer-down on a scrollbar, a heading or padding moves focus to the
    // document body before the click. The gesture still belongs to this menu.
    let holding=false;
    const press=(event:PointerEvent)=>{holding=!!inside(event.target);leave(event);};
    const release=()=>{holding=false;};
    const blur=(event:FocusEvent)=>{
      if(!inside(event.target)||inside(event.relatedTarget))return;
      // Buttons may be replaced during a command, or a filter may remove
      // a result. Wait for the actual next focus before dismissing a menu.
      if(event.relatedTarget){close();return;}
      if(holding)return;
      const from=event.target;
      queueMicrotask(()=>{
        if(from instanceof HTMLElement&&from.isConnected&&!from.matches(':disabled')&&!inside(document.activeElement))close();
      });
    };
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.keyCode===229)return;
      event.stopPropagation();
      if(kind==='menu'){
        event.preventDefault();
        anchor?.current?.focus({preventScroll:true});
      }
      close();
    };
    document.addEventListener('pointerdown',press,true);
    document.addEventListener('pointerup',release,true);
    document.addEventListener('pointercancel',release,true);
    document.addEventListener('keydown',onKey,true);
    if(kind==='menu'){
      document.addEventListener('focusin',leave,true);
      document.addEventListener('focusout',blur,true);
      window.addEventListener('blur',close);
    }
    return ()=>{
      closers.delete(self);
      document.removeEventListener('pointerdown',press,true);
      document.removeEventListener('pointerup',release,true);
      document.removeEventListener('pointercancel',release,true);
      document.removeEventListener('keydown',onKey,true);
      document.removeEventListener('focusin',leave,true);
      document.removeEventListener('focusout',blur,true);
      window.removeEventListener('blur',close);
    };
  },[open,anchor,kind]);
  return ref;
}

import {useEffect,useRef,type RefObject} from 'react';

/**
 * One lightweight popup at a time: opening a popup closes the previously open one, and a popup
 * closes on an outside pointer press or on Escape. Non-modal popups (project files, version
 * snapshots, shelf categories, relation finders) share this so they can never hang over the
 * workbench or stack on top of each other.
 */
const closers=new Map<symbol,()=>void>();

export function useDismissiblePopup<T extends HTMLElement>(open:boolean,onClose:()=>void,
  anchor?:RefObject<HTMLElement|null>):RefObject<T|null>{
  const ref=useRef<T>(null);
  const id=useRef(Symbol('popup'));
  const closeRef=useRef(onClose);
  closeRef.current=onClose;
  useEffect(()=>{
    if(!open)return;
    const self=id.current;
    for(const [other,close] of [...closers]){
      if(other===self)continue;
      closers.delete(other);
      close();
    }
    closers.set(self,()=>closeRef.current());
    const onPointer=(event:PointerEvent)=>{
      const target=event.target;
      if(!(target instanceof Node))return;
      if(ref.current?.contains(target))return;
      if(anchor?.current?.contains(target))return;
      closeRef.current();
    };
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented)return;
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('pointerdown',onPointer,true);
    document.addEventListener('keydown',onKey,true);
    return ()=>{
      closers.delete(self);
      document.removeEventListener('pointerdown',onPointer,true);
      document.removeEventListener('keydown',onKey,true);
    };
  },[open,anchor]);
  return ref;
}

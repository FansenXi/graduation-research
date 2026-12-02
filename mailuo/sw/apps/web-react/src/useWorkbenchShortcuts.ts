import {useEffect,useRef} from 'react';

/** Use the visible controls so keyboard and pointer commands have identical availability. */
export function useWorkbenchShortcuts(active:boolean) {
  const save=useRef<HTMLButtonElement>(null);
  const undo=useRef<HTMLButtonElement>(null);
  const redo=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!active)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229||
        !(event.ctrlKey||event.metaKey)||event.altKey)return;
      const key=event.key.toLowerCase();
      const action=key==='s'&&!event.shiftKey?save:
        key==='z'?(event.shiftKey?redo:undo):key==='y'&&!event.shiftKey?redo:undefined;
      if(!action?.current)return;
      const target=event.target instanceof Element?event.target:null;
      if(action!==save&&target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))return;
      if([...document.querySelectorAll('[role="dialog"]')].some(item=>item.getClientRects().length))return;
      event.preventDefault();
      if(!action.current.disabled&&!action.current.closest('[inert]'))action.current.click();
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[active]);
  return {save,undo,redo};
}

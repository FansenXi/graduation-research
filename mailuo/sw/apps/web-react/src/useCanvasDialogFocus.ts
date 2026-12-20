import {useLayoutEffect,useRef} from 'react';

/** A canvas confirmation temporarily owns its originating keyboard target.
 * Returning focus on unmount also covers cancellation and failed commits.
 * A sidebar field or another window the user has since chosen wins. */
export function useCanvasDialogFocus(open:boolean){
  const element=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const dialog=element.current,origin=document.activeElement;
    if(!open||!dialog||!(origin instanceof HTMLButtonElement||
      origin instanceof HTMLCanvasElement&&origin.closest('.spatial-canvas-host')))return;
    dialog.focus({preventScroll:true});
    return ()=>{
      if(!origin.isConnected||origin.closest('[inert]')||
        document.activeElement!==document.body&&!dialog.contains(document.activeElement))return;
      origin.focus({preventScroll:true});
    };
  },[open]);
  return element;
}

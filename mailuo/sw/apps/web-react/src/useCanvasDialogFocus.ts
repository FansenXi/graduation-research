import {useLayoutEffect,useRef} from 'react';

/** A canvas confirmation temporarily owns its originating keyboard target.
 * Returning focus on unmount also covers cancellation and failed commits.
 * A sidebar field or another window the user has since chosen wins. */
export function useCanvasDialogFocus(open:boolean){
  const element=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const dialog=element.current,canvas=document.activeElement;
    if(!open||!dialog||!(canvas instanceof HTMLCanvasElement)||!canvas.closest('.spatial-canvas-host'))return;
    dialog.focus({preventScroll:true});
    return ()=>{
      if(!canvas.isConnected||canvas.closest('[inert]')||
        document.activeElement!==document.body&&!dialog.contains(document.activeElement))return;
      canvas.focus({preventScroll:true});
    };
  },[open]);
  return element;
}

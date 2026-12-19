/** Watches the new document from the start of an asynchronous session resume.
 * Once the author interacts or another control takes focus, ownership cannot
 * silently return to the canvas even if focus later falls back to the body. */
export function watchEditResumeFocus(){
  let cancelled=document.visibilityState!=='visible'||!document.hasFocus(),disposed=false,focusing=false;
  function cancel(){cancelled=true;dispose();}
  function input(event:Event){if(event.isTrusted)cancel();}
  function focus(event:FocusEvent){
    if(!focusing&&event.target!==document.body&&event.target!==document.documentElement)cancel();
  }
  function hidden(){if(document.visibilityState!=='visible')cancel();}
  const inputEvents=['pointerdown','keydown','beforeinput','input','compositionstart','wheel'] as const;
  for(const type of inputEvents)document.addEventListener(type,input,true);
  document.addEventListener('focusin',focus,true);
  document.addEventListener('visibilitychange',hidden);
  window.addEventListener('blur',cancel);
  function dispose(){
    if(disposed)return;disposed=true;
    for(const type of inputEvents)document.removeEventListener(type,input,true);
    document.removeEventListener('focusin',focus,true);
    document.removeEventListener('visibilitychange',hidden);
    window.removeEventListener('blur',cancel);
  }
  if(cancelled)dispose();
  return {
    cancelled:()=>cancelled||disposed,
    cancel,
    dispose,
    focus(canvas:HTMLCanvasElement){
      if(cancelled||disposed||document.activeElement!==document.body||!canvas.isConnected||canvas.closest('[inert]'))return false;
      focusing=true;
      try{canvas.tabIndex=0;canvas.focus({preventScroll:true});}finally{focusing=false;}
      if(document.activeElement!==canvas)return false;
      dispose();return true;
    },
  };
}

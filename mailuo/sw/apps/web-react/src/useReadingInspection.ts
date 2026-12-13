import {useCallback,useLayoutEffect,useRef,useState} from 'react';

type Panel={kind:'connection';renderId:string}|{kind:'time'}|
  {kind:'compare';partner?:{recordId:string;renderId:string}};

/** Inspection is local to one concrete display. Only explicit travel changes the selection.
 * The canvas already renders its own transient hover, so never feed it back as a pinned target. */
export function useReadingInspection(scope:string,reading:boolean){
  const [panel,setPanel]=useState<Panel>();
  const [dockTarget,highlight]=useState<string>();
  const [canvasTarget,fromCanvas]=useState<string>();
  const opener=useRef<HTMLElement|null>(null);
  const restore=useRef(false);
  const position=useRef(0);
  const reset=useCallback(()=>{
    setPanel(undefined);highlight(undefined);fromCanvas(undefined);
  },[]);
  useLayoutEffect(()=>{
    reset();opener.current=null;restore.current=false;
  },[scope,reset]);
  // Leaving the reader discards its tools. Re-entry can itself be a direct
  // click on a thread while a relation is open, so preserve that new request.
  useLayoutEffect(()=>{if(!reading)reset();},[reading,reset]);
  useLayoutEffect(()=>{
    if(!panel&&restore.current){
      restore.current=false;
      const dock=opener.current?.closest('.properties-dock');
      if(dock)dock.scrollTop=position.current;
      opener.current?.focus({preventScroll:true});
    }
  },[panel]);
  function open(next:Panel,trigger?:HTMLElement){
    if(!panel){
      opener.current=trigger??null;
      position.current=trigger?.closest('.properties-dock')?.scrollTop??0;
    }
    highlight(undefined);fromCanvas(undefined);setPanel(next);
  }
  const close=useCallback(()=>{
    restore.current=true;reset();
  },[reset]);
  return {panel,open,close,reset,highlight,fromCanvas,
    dockTarget,active:dockTarget??canvasTarget};
}

import {useEffect,useState,type MouseEvent,type ReactNode} from 'react';

/** Keep native navigation, including middle-click and modifier keys.
 * A cross-origin tab cannot report whether the remote document was readable. */
export function SourceLink({href,id,children}:{href:string;id?:string;children:ReactNode}){
  const [requested,setRequested]=useState<string>();
  const active=requested===href;
  useEffect(()=>{
    if(!requested)return;
    const timer=window.setTimeout(()=>setRequested(undefined),2600);
    return ()=>window.clearTimeout(timer);
  },[requested]);
  function indicate(event:MouseEvent<HTMLAnchorElement>){
    if(event.defaultPrevented||event.altKey||event.shiftKey||event.button>1)return;
    setRequested(href);
  }
  return <>
    <a id={id} href={href} target="_blank" rel="noreferrer" data-source-requested={active||undefined}
      onClick={indicate} onAuxClick={indicate}>{children}</a>
    {active&&<span className="toast source-open-status" role="status">↗ 已请求在新标签页打开</span>}
  </>;
}

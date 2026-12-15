import {useLayoutEffect,useRef} from 'react';
import type {ProjectService} from './project-service';

interface RevisionHost {
  session?:string;
  busy:()=>boolean;
  canRefresh:boolean;
  refresh:()=>Promise<void>;
  onChange:(changed:boolean)=>void;
  onUnavailable:(unavailable:boolean)=>void;
}

/** The timer belongs to the live session. Drafts only gate adoption of a
 * remote read. Restarting the timer for each draft issues a request per
 * keystroke and can also discard replies indefinitely while typing. */
export function useSessionRevision(service:ProjectService,host:RevisionHost){
  const {session,canRefresh}=host;
  const latest=useRef(host),deferred=useRef<(()=>void)|undefined>(undefined);
  useLayoutEffect(()=>{latest.current=host;});
  useLayoutEffect(()=>{
    if(!session)return;
    let active=true,checking=false;
    const check=async()=>{
      if(!active||checking||latest.current.busy())return;
      const revision=service.historyState()?.revision;
      // Ignore stale replies, including errors, after a local commit.
      const current=()=>active&&!latest.current.busy()&&revision===service.historyState()?.revision;
      checking=true;
      try{
        const changed=await service.hasNewRevision();
        if(!current())return;
        const target=latest.current;
        target.onUnavailable(false);
        target.onChange(changed);
        deferred.current=changed&&!target.canRefresh?check:undefined;
        if(changed&&target.canRefresh)await target.refresh();
      }catch{if(current())latest.current.onUnavailable(true);}
      finally{checking=false;}
    };
    void check();
    const timer=window.setInterval(check,3000);
    return ()=>{active=false;deferred.current=undefined;window.clearInterval(timer);};
  },[session,service]);
  // A known external edit need not wait another interval. Read its current
  // revision again as the draft may have been committed or cancelled.
  useLayoutEffect(()=>{if(canRefresh)deferred.current?.();},[canRefresh]);
}

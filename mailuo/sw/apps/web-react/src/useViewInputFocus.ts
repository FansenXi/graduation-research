import {useCallback,useEffect,useRef} from 'react';
import type {InputGroupOwner} from './live-view-input';

/** Closing the panel can unmount a focused control without dispatching blur. */
export function useViewInputFocus<T extends {id:string}>(owner?:InputGroupOwner){
  const focus=useRef<T|undefined>(undefined);
  const close=useCallback(()=>{
    if(focus.current)owner?.close(focus.current.id);
    focus.current=undefined;
  },[owner]);
  useEffect(()=>close,[close]);
  return {focus,close};
}

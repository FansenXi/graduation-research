import {useCallback,useEffect,useRef,useState} from 'react';

type Capture={paint:()=>void;cancel:()=>void};

/** Synchronize a one-frame, unselected illustration with the WebGL commit.
 * The application selection and workspace never change. Do not use a timer to
 * guess when the new scene and its HTML overlays have both been published. */
export function useIllustration(){
  const [capture,setCapture]=useState<Capture>();
  const current=useRef<Capture|undefined>(undefined);
  useEffect(()=>()=>current.current?.cancel(),[]);
  const request=useCallback((copy:()=>Promise<Blob>)=>new Promise<Blob>((resolve,reject)=>{
    if(current.current){reject(Error('正在导出图片'));return;}
    const end=()=>{
      window.clearTimeout(timeout);
      current.current=undefined;
      setCapture(undefined);
    };
    const job:Capture={
      paint:()=>{
        if(current.current!==job)return;
        try{resolve(copy());}catch(error){reject(error);}finally{end();}
      },
      cancel:()=>{
        if(current.current!==job)return;
        end();reject(Error('画布已变化，请重新导出'));
      },
    };
    const timeout=window.setTimeout(job.cancel,8000);
    current.current=job;
    setCapture(job);
  }),[]);
  return {capture,request};
}

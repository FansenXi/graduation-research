import type {SpatialHandle} from './contracts';

export type CanvasRef={current:SpatialHandle|null};

// The control ref lives with the canvas host. Its handle can be replaced
// on a WebGL retry while a creation request is still in flight. Only
// mounted markers own listeners, and no frames are requested here.
const listeners=new WeakMap<CanvasRef,Set<()=>void>>();
export function onCanvasFrame(canvas:CanvasRef,listener:()=>void){
  let set=listeners.get(canvas);
  if(!set){set=new Set();listeners.set(canvas,set);}
  set.add(listener);
  return ()=>{
    if(set.delete(listener)&&!set.size)listeners.delete(canvas);
  };
}

export function publishCanvasFrame(canvas:CanvasRef){
  const set=listeners.get(canvas);
  if(set)for(const listener of set)listener();
}

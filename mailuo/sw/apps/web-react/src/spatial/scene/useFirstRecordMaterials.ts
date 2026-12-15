import {useEffect,useLayoutEffect,useState} from 'react';
import {useThree} from '@react-three/fiber';

// A browser idle callback can run between opening the form and focusing
// the name field. Yield to the whole burst of input before preparing.
const inputQuietMs=180;
const driverDelayMs=100;

export function useFirstRecordMaterials(requested:boolean){
  const {gl,scene,camera}=useThree();
  const [mounted,setMounted]=useState(false);
  useEffect(()=>{
    if(!requested){setMounted(false);return;}
    if(mounted||!window.requestIdleCallback)return;
    let delay:number,job:number|undefined;
    const cancel=()=>{
      window.clearTimeout(delay);
      if(job!==undefined)window.cancelIdleCallback(job);
      job=undefined;
    };
    const defer=()=>{
      cancel();
      delay=window.setTimeout(()=>{
        job=window.requestIdleCallback(()=>setMounted(true));
      },inputQuietMs);
    };
    const events=['pointerdown','keydown','input'];
    for(const event of events)window.addEventListener(event,defer,true);
    defer();
    return ()=>{
      cancel();
      for(const event of events)window.removeEventListener(event,defer,true);
    };
  },[requested,mounted]);
  const preparing=requested&&mounted;
  useLayoutEffect(()=>{
    if(!preparing||gl.getContext().isContextLost())return;
    const known=new Set(gl.info.programs);
    gl.compile(scene,camera);
    const added=gl.info.programs?.filter(program=>!known.has(program));
    if(!added?.length)return;
    const context=gl.getContext();
    const parallel=context.getExtension('KHR_parallel_shader_compile');
    // Some drivers expose only WebGL 2 fences. A fence can tell us that
    // the earlier command queue drained, not that a uniform query is free.
    // Never wait for it on the input thread.
    const gpu='fenceSync'in context?context:undefined;
    const fence=!parallel&&gpu?gpu.fenceSync(gpu.SYNC_GPU_COMMANDS_COMPLETE,0):null;
    if(!parallel&&!fence)return;
    if(fence)context.flush();
    let idle:number|undefined;
    const prepareOne=(deadline:IdleDeadline)=>{
      if(context.isContextLost()||gl.getContext()!==context)return;
      const program=added.shift();
      // Check one program per idle callback. Skip disposed or unfinished
      // programs instead of polling while the author types.
      if(program&&deadline.timeRemaining()>2&&gl.info.programs?.includes(program)){
        if(parallel){
          if(program.program instanceof WebGLProgram&&context.getProgramParameter(program.program,parallel.COMPLETION_STATUS_KHR))
            program.getUniforms();
        }else if(fence&&gpu){
          const state=gpu.clientWaitSync(fence,0,0);
          if(state===gpu.ALREADY_SIGNALED||state===gpu.CONDITION_SATISFIED)program.getUniforms();
        }
      }
      if(added.length)idle=window.requestIdleCallback(prepareOne);
    };
    const later=window.setTimeout(()=>{idle=window.requestIdleCallback(prepareOne);},driverDelayMs);
    return ()=>{
      window.clearTimeout(later);
      if(idle!==undefined)window.cancelIdleCallback(idle);
      if(fence&&gpu&&!gpu.isContextLost()&&gl.getContext()===gpu)gpu.deleteSync(fence);
    };
  },[preparing,gl,scene,camera]);
  return preparing;
}

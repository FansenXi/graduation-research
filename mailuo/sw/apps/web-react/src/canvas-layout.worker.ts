import type {AuthoredDisplayLayout} from '../../../packages/layout-engine/src/authored-layout.js';
import {solveAuthoredLayout} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import type {LayoutRequest,LayoutResponse} from './canvas-layout-channel';

// ELK also supports running as a standalone worker. Its lazy import claims
// self.onmessage, so only the initial port hand-off uses the global channel.
self.addEventListener('message',({ports:[port]}:MessageEvent)=>{
  // The last layout is the weak key for reusable raw solver layers. It
  // holds no chain of earlier revisions. This port runs one job at a time.
  let previous:AuthoredDisplayLayout|undefined;
  port.onmessage=async({data:{id,task}}:MessageEvent<LayoutRequest>)=>{
    try{
      const layout=await solveAuthoredLayout(task,previous);
      port.postMessage({id,layout} satisfies LayoutResponse);
      previous=layout;
    }catch(error){
      port.postMessage({id,error:error instanceof Error?error.message:String(error)} satisfies LayoutResponse);
    }
  };
},{once:true});

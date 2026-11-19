import type {FrameStats} from '../contracts.js';
import {emptyStats} from '../quality.js';

const clamp=(value:number,min:number,max:number)=>value<min?min:value>max?max:value;

/**
 * Small rolling frame-time meter. Lives outside React state: the HUD, the debug API and the quality
 * auto-downgrade hook read `compute()` on their own throttles instead of forcing a render each frame.
 */
export class FrameMeter {
  private readonly samples=new Float64Array(240);
  private count=0;
  private cursor=0;
  private frames=0;
  private windowStartedAt=0;
  private longTasks=0;
  private lastFrameAt=0;

  constructor(){
    this.reset();
  }

  reset():void{
    this.count=0;
    this.cursor=0;
    this.frames=0;
    this.longTasks=0;
    this.lastFrameAt=performance.now();
    this.windowStartedAt=this.lastFrameAt;
  }

  /** Record one animation frame with its delta in milliseconds. */
  mark(deltaMs:number):void{
    const dt=clamp(Number.isFinite(deltaMs)?deltaMs:16.7,0,500);
    this.samples[this.cursor]=dt;
    this.cursor=(this.cursor+1)%this.samples.length;
    if(this.count<this.samples.length)this.count++;
    this.frames++;
    this.lastFrameAt=performance.now();
  }

  /** Long tasks observed by a PerformanceObserver (cumulative). */
  recordLongTask():void{this.longTasks++;}

  get frameCount():number{return this.frames;}

  compute():FrameStats{
    if(this.count===0)return emptyStats();
    const values:number[]=[];
    for(let index=0;index<this.count;index++)values.push(this.samples[index]!);
    values.sort((a,b)=>a-b);
    const pick=(ratio:number)=>values[Math.min(values.length-1,Math.max(0,Math.round((values.length-1)*ratio)))]!;
    let total=0;
    for(const value of values)total+=value;
    const mean=total/values.length;
    const now=performance.now();
    return {
      fps:mean>0?1000/mean:0,
      p50:pick(.5),
      p95:pick(.95),
      max:values[values.length-1]!,
      longTasks:this.longTasks,
      frames:this.frames,
      sampleMs:Math.max(0,now-this.windowStartedAt),
    };
  }
}

/** Optional long-task observer; returns a disposer. Safe where the API is missing (Safari / old Edge). */
export function observeLongTasks(meter:FrameMeter):()=>void{
  if(typeof PerformanceObserver==='undefined')return()=>{};
  let observer:PerformanceObserver|null=null;
  try{
    observer=new PerformanceObserver(list=>{for(const _entry of list.getEntries())meter.recordLongTask();});
    observer.observe({entryTypes:['longtask']});
  }catch{
    try{observer?.disconnect();}catch{/* ignore */}
    observer=null;
  }
  return ()=>{try{observer?.disconnect();}catch{/* ignore */}};
}

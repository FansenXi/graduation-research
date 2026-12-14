export interface TransitionTargets {
  /** renderId → target weight 0..1. Missing entries keep their previous target. */
  nodes?:ReadonlyMap<string,number>;
  /** layerId → target weight 0..1. */
  layers?:ReadonlyMap<string,number>;
}

interface Channel {value:number;target:number;from:number;started:number;fade?:Fade;}
interface TransitionOptions {
  tauMs?:number;
  /** Limit the next fades to a finite duration. Unspecified by default. */
  durationMs?:number;
  reducedMotion?:boolean;
}

/** One profile can serve all channels with the same timing. The envelope
 * 1 - smoothstep(t) keeps the initial exponential slope and ends with zero
 * slope. Channels started together share the last exponential evaluation. */
class Fade {
  private elapsed=-1;
  private remaining=1;
  constructor(readonly tau:number,readonly duration:number){}
  error(dt:number){
    if(dt>=this.duration)return 0;
    if(dt<=0)return 1;
    if(dt!==this.elapsed){
      const t=dt/this.duration;
      this.remaining=Math.exp(-dt/this.tau)*(1-t)*(1-t)*(1+2*t);
      this.elapsed=dt;
    }
    return this.remaining;
  }
}

function target(channels:Map<string,Channel>,id:string,weight:number,started:number,fade?:Fade){
  const channel=channels.get(id),next=clamp(weight);
  if(!channel)channels.set(id,{value:0,target:next,from:0,started,fade});
  else if(channel.target!==next){
    channel.from=channel.value;
    channel.target=next;
    channel.started=started;
    channel.fade=fade;
  }
}

function advance(channel:Channel,now:number,alpha:number,reducedMotion:boolean){
  if(channel.value===channel.target)return;
  if(reducedMotion)channel.value=channel.target;
  else if(channel.fade){
    const remaining=channel.fade.error(now-channel.started);
    channel.value=remaining===1?channel.from:channel.target+(channel.from-channel.target)*remaining;
  }else channel.value+=(channel.target-channel.value)*alpha;
}

/**
 * Frame-rate independent exponential approach for layer and node expansion weights.
 * Every step starts from the current rendered value, so new input can interrupt a transition
 * and reverse it without jumping back to a previous start state.
 */
export class TransitionCoordinator {
  private nodes=new Map<string,Channel>();
  private layers=new Map<string,Channel>();
  private tau=180;
  private fade?:Fade;
  private now=0;
  private reducedMotion=false;
  constructor(options:TransitionOptions={}){this.setOptions(options);}
  setOptions(options:TransitionOptions):void{
    if(options.tauMs!==undefined)this.tau=Math.max(1,options.tauMs);
    const duration=options.durationMs??this.fade?.duration;
    if(duration===undefined||!Number.isFinite(duration))this.fade=undefined;
    else if(this.fade?.duration!==duration||this.fade.tau!==this.tau)
      this.fade=new Fade(this.tau,Math.max(0,duration));
    if(options.reducedMotion!==undefined)this.reducedMotion=options.reducedMotion;
  }
  setNodeTarget(renderId:string,weight:number,atMs=this.now):void{
    target(this.nodes,renderId,weight,Number.isFinite(atMs)?atMs:this.now,this.fade);
  }
  setLayerTarget(layerId:string,weight:number,atMs=this.now):void{
    target(this.layers,layerId,weight,Number.isFinite(atMs)?atMs:this.now,this.fade);
  }
  /** Only a complete projection can retire a layer. Partial targets passed
   * to step() still leave all unspecified weights unchanged. */
  retainLayers(active:ReadonlySet<string>):void{
    for(const id of this.layers.keys())if(!active.has(id))this.layers.delete(id);
  }
  step(dtMs:number,targets?:TransitionTargets):void{
    if(targets?.nodes)for(const [renderId,weight] of targets.nodes)this.setNodeTarget(renderId,weight);
    if(targets?.layers)for(const [layerId,weight] of targets.layers)this.setLayerTarget(layerId,weight);
    this.stepTo(this.now+dtMs);
  }
  /** Use the same monotonic clock for target publication and frame delivery.
   * A long frame before a new input is not part of its transition. */
  stepTo(atMs:number):void{
    const next=Number.isFinite(atMs)?Math.max(this.now,atMs):this.now;
    const dt=Math.min(100,next-this.now);
    this.now=next;
    const alpha=this.reducedMotion?1:clamp(1-Math.exp(-dt/this.tau));
    for(const [key,channel] of this.nodes){
      advance(channel,next,alpha,this.reducedMotion);
      if(channel.target===0&&channel.value<.002)this.nodes.delete(key);
    }
    for(const channel of this.layers.values())advance(channel,next,alpha,this.reducedMotion);
  }
  nodeWeight(renderId:string):number{return this.nodes.get(renderId)?.value??0;}
  layerWeight(layerId:string):number{return this.layers.get(layerId)?.value??0;}
  nodeWeights():Map<string,number>{const output=new Map<string,number>();for(const [key,channel] of this.nodes)output.set(key,channel.value);return output;}
  layerWeights():Map<string,number>{const output=new Map<string,number>();for(const [key,channel] of this.layers)output.set(key,channel.value);return output;}
  has(renderId:string):boolean{return this.nodes.has(renderId);}
  reset():void{this.nodes.clear();this.layers.clear();}
}

const clamp=(value:number)=>Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;

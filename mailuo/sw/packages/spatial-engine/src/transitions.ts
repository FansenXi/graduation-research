export interface TransitionTargets {
  /** renderId → target weight 0..1. Missing entries keep their previous target. */
  nodes?:ReadonlyMap<string,number>;
  /** layerId → target weight 0..1. */
  layers?:ReadonlyMap<string,number>;
}

interface Channel {value:number;target:number;}

/**
 * Frame-rate independent exponential approach for layer and node expansion weights.
 * Every step starts from the current rendered value, so new input can interrupt a transition
 * and reverse it without jumping back to a previous start state.
 */
export class TransitionCoordinator {
  private nodes=new Map<string,Channel>();
  private layers=new Map<string,Channel>();
  private tau:number;
  private reducedMotion:boolean;
  constructor(options:{tauMs?:number;reducedMotion?:boolean}={}){
    this.tau=Math.max(1,options.tauMs??180);
    this.reducedMotion=options.reducedMotion??false;
  }
  setOptions(options:{tauMs?:number;reducedMotion?:boolean}):void{
    if(options.tauMs!==undefined)this.tau=Math.max(1,options.tauMs);
    if(options.reducedMotion!==undefined)this.reducedMotion=options.reducedMotion;
  }
  setNodeTarget(renderId:string,weight:number):void{
    const channel=this.nodes.get(renderId);
    if(channel)channel.target=clamp(weight);else this.nodes.set(renderId,{value:0,target:clamp(weight)});
  }
  setLayerTarget(layerId:string,weight:number):void{
    const channel=this.layers.get(layerId);
    if(channel)channel.target=clamp(weight);else this.layers.set(layerId,{value:0,target:clamp(weight)});
  }
  step(dtMs:number,targets?:TransitionTargets):void{
    if(targets?.nodes)for(const [renderId,weight] of targets.nodes)this.setNodeTarget(renderId,weight);
    if(targets?.layers)for(const [layerId,weight] of targets.layers)this.setLayerTarget(layerId,weight);
    const dt=Math.max(0,Math.min(100,dtMs));
    const alpha=this.reducedMotion?1:clamp(1-Math.exp(-dt/this.tau));
    for(const [key,channel] of this.nodes){channel.value+= (channel.target-channel.value)*alpha;if(channel.target===0&&channel.value<.002)this.nodes.delete(key);}
    for(const channel of this.layers.values())channel.value+=(channel.target-channel.value)*alpha;
  }
  nodeWeight(renderId:string):number{return this.nodes.get(renderId)?.value??0;}
  layerWeight(layerId:string):number{return this.layers.get(layerId)?.value??0;}
  nodeWeights():Map<string,number>{const output=new Map<string,number>();for(const [key,channel] of this.nodes)output.set(key,channel.value);return output;}
  layerWeights():Map<string,number>{const output=new Map<string,number>();for(const [key,channel] of this.layers)output.set(key,channel.value);return output;}
  has(renderId:string):boolean{return this.nodes.has(renderId);}
  reset():void{this.nodes.clear();this.layers.clear();}
}

const clamp=(value:number)=>Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;

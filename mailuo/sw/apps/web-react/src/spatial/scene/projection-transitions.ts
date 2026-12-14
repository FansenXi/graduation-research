import {TransitionCoordinator,type SpatialProjection} from '../../../../../packages/spatial-engine/src/index.js';
import type {MotionConfig} from '../contracts.js';

// A fixed authored position is already at its anchor. A new edit therefore
// has no semantic expansion to animate. Publish its exact weights with its
// picking frame. Keep the final values as the start of the next reading move.
export class ProjectionTransitions {
  private readonly nodes=new TransitionCoordinator();
  private readonly layers=new TransitionCoordinator();
  private level='';
  // GraphScene already owns an immutable membership set per projection.
  // Fixed geometry needs only membership, not a channel per visible node.
  private fixed?:ReadonlySet<string>;
  setProjection(projection:SpatialProjection,visible:ReadonlySet<string>,previous:Iterable<string>,
    motion:MotionConfig,directEdit:boolean,reducedMotion:boolean,atMs?:number){
    const immediate=directEdit||reducedMotion;
    const leaving=projection.level!==this.level&&projection.level==='overview'&&this.level!=='';
    if(immediate){
      if(!this.fixed)this.nodes.reset();
      this.fixed=visible;
      this.layers.reset();
    }else if(this.fixed){
      // Only an actual transition needs weights for departing nodes.
      this.nodes.setOptions({reducedMotion:true});
      for(const id of this.fixed)this.nodes.setNodeTarget(id,1);
      this.nodes.step(0);
      this.fixed=undefined;
    }
    const durationMs=leaving?motion.detailExitMs:motion.detailEnterMs;
    this.nodes.setOptions({tauMs:durationMs*(leaving ? .22 : .45),durationMs,reducedMotion:immediate});
    this.layers.setOptions({tauMs:motion.layerFadeMs,durationMs:motion.layerFadeMs,reducedMotion:immediate});
    this.level=projection.level;
    if(!immediate){
      this.layers.retainLayers(new Set(projection.layers.map(layer=>layer.id)));
      for(const id of previous)if(!visible.has(id))this.nodes.setNodeTarget(id,0,atMs);
      for(const id of visible)this.nodes.setNodeTarget(id,1,atMs);
    }
    for(const layer of projection.layers)this.layers.setLayerTarget(layer.id,layer.weightTarget,atMs);
    if(immediate)this.layers.step(0);
  }
  step(dtMs:number){
    if(this.fixed)return;
    this.nodes.step(dtMs);
    this.layers.step(dtMs);
  }
  stepTo(atMs:number){
    if(this.fixed)return;
    this.nodes.stepTo(atMs);
    this.layers.stepTo(atMs);
  }
  nodeWeight(id:string){return this.fixed?Number(this.fixed.has(id)):this.nodes.nodeWeight(id);}
  layerWeight(id:string){return this.layers.layerWeight(id);}
}

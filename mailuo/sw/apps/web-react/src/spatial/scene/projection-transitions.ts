import {TransitionCoordinator,type SpatialProjection} from '../../../../../packages/spatial-engine/src/index.js';
import type {MotionConfig} from '../contracts.js';

// A fixed authored position is already at its anchor. A new edit therefore
// has no semantic expansion to animate. Publish its exact weights with its
// picking frame. Keep the final values as the start of the next reading move.
export class ProjectionTransitions {
  private readonly nodes=new TransitionCoordinator();
  private readonly layers=new TransitionCoordinator();
  private level='';
  private immediate=false;
  setProjection(projection:SpatialProjection,visible:ReadonlySet<string>,previous:Iterable<string>,
    motion:MotionConfig,directEdit:boolean,reducedMotion:boolean){
    this.immediate=directEdit||reducedMotion;
    const leaving=projection.level!==this.level&&projection.level==='overview'&&this.level!=='';
    this.nodes.setOptions({tauMs:leaving?motion.detailExitMs*.22:motion.detailEnterMs*.45,reducedMotion:this.immediate});
    this.layers.setOptions({tauMs:motion.layerFadeMs,reducedMotion:this.immediate});
    this.level=projection.level;
    if(this.immediate){
      this.nodes.reset();
      this.layers.reset();
    }else{
      for(const id of previous)if(!visible.has(id))this.nodes.setNodeTarget(id,0);
    }
    for(const node of projection.nodes)this.nodes.setNodeTarget(node.renderId,1);
    for(const layer of projection.layers)this.layers.setLayerTarget(layer.id,layer.weightTarget);
    if(this.immediate){
      this.nodes.step(0);
      this.layers.step(0);
    }
  }
  step(dtMs:number){
    if(this.immediate)return;
    this.nodes.step(dtMs);
    this.layers.step(dtMs);
  }
  nodeWeight(id:string){return this.nodes.nodeWeight(id);}
  layerWeight(id:string){return this.layers.layerWeight(id);}
}

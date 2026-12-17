import type {AuthoredLayer,AuthoredViewNodeDisplay as Display} from '../../core-model/src/index.js';
import {authoredLayerLayoutMode} from './authored-layer-layout.js';
import {topicChildren} from './topic-hierarchy.js';

/** Preserve the old automatic tree's sides across a structural edit. This is called
 * while building the same transaction as the edit, so undo restores both together. */
export function preserveTopicSides(before:readonly Display[],after:readonly Display[],layers?:readonly AuthoredLayer[]):Display[]{
  const oldChildren=topicChildren(before),newChildren=topicChildren(after);
  const oldById=new Map(before.map(node=>[node.id,node]));
  const newById=new Map(after.map(node=>[node.id,node]));
  const sides=new Map<string,'left'|'right'>();
  const modes=new Map(layers?.map(layer=>[layer.id,authoredLayerLayoutMode(layer,before.filter(node=>node.layerId===layer.id))])??[]);
  for(const root of after){
    if(root.mailuoParentDisplayId||!newChildren.has(root.id))continue;
    if(layers&&modes.get(root.layerId)!=='auto')continue;
    const oldRoot=oldById.get(root.id);
    if(!oldRoot||oldRoot.mailuoParentDisplayId||oldRoot.layerId!==root.layerId)continue;
    const old=oldChildren.get(root.id)??[],next=newChildren.get(root.id)!;
    if(old.length===next.length&&old.every((id,i)=>id===next[i]))continue;
    const nextSet=new Set(next);
    let right=0,left=0;
    old.forEach((id,i)=>{
      if(!nextSet.has(id))return;
      const node=oldById.get(id)!;
      const side=node.mailuoTopicSide??(i%2?'left':'right');
      sides.set(id,side);if(side==='right')right++;else left++;
    });
    for(const id of next){
      if(sides.has(id))continue;
      const node=newById.get(id)!;
      const side=node.mailuoTopicSide??(right<=left?'right':'left');
      sides.set(id,side);if(side==='right')right++;else left++;
    }
  }
  return after.map(node=>{
    const side=sides.get(node.id);
    return side&&node.mailuoTopicSide!==side?{...node,mailuoTopicSide:side}:node;
  });
}

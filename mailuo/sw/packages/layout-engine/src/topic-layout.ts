import type {AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import {TOPIC_COLUMN as column,TOPIC_ROW as row} from '../../view-engine/src/authored-layer-layout.js';
import {topicChildren} from '../../view-engine/src/topic-hierarchy.js';
import type {Position} from './index.js';


/** Give each subtree a run of leaf rows. First-level branches use their saved side, or alternate
 * right/left in authored order when no side is saved; descendants stay on that same side. The root
 * anchors the first tree even as new rows appear. No dependence on UUIDs,
 * relations, visibility, or collapsed state. */
export function layoutTopicForest(nodes:readonly AuthoredViewNodeDisplay[]):Map<string,Position>{
  const result=new Map<string,Position>();
  const children=topicChildren(nodes);
  const byId=new Map(nodes.map(node=>[node.id,node]));
  if(!children.size)return result;
  const roots=nodes.filter(n=>!n.mailuoParentDisplayId&&children.has(n.id));

  // Compute spans bottom-up without growing the JS call stack on deep trees.
  const order=roots.map(n=>n.id);
  for(let i=0;i<order.length;i++)for(const id of children.get(order[i]!)??[])order.push(id);
  const spans=new Map<string,number>();
  for(let i=order.length-1;i>=0;i--){
    const id=order[i]!;
    const count=children.get(id)?.reduce((sum,child)=>sum+spans.get(child)!,0);
    spans.set(id,count||1);
  }
  const queue:{id:string;x:number;top:number;step:number}[]=[];
  let bottom:number|undefined;
  for(const root of roots){
    const sides=[[] as string[],[] as string[]];
    children.get(root.id)!.forEach((id,i)=>{
      const node=byId.get(id)!;
      sides[node.mailuoTopicSide==='right'?0:node.mailuoTopicSide==='left'?1:i%2]!.push(id);
    });
    const heights=sides.map(side=>side.reduce((sum,id)=>sum+spans.get(id)!,0));
    const radius=(Math.max(...heights)-1)*row/2;
    const center:number=bottom===undefined?0:bottom+row*1.5+radius;
    result.set(root.id,{x:0,y:center});
    bottom=center+radius;
    for(const [i,side] of sides.entries()){
      const step=i===0?column:-column;
      let top=center-(heights[i]!-1)*row/2;
      for(const id of side){
        queue.push({id,x:step,top,step});
        top+=spans.get(id)!*row;
      }
    }
  }
  for(let i=0;i<queue.length;i++){
    const {id,x,top,step}=queue[i]!;
    result.set(id,{x,y:top+(spans.get(id)!-1)*row/2});
    let next=top;
    for(const child of children.get(id)??[]){
      queue.push({id:child,x:x+step,top:next,step});
      next+=spans.get(child)!*row;
    }
  }
  return result;
}

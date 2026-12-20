import type {AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import {TOPIC_COLUMN as column,TOPIC_ROW as minimumRow} from '../../view-engine/src/authored-layer-layout.js';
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
  const spans=new Map<string,number>(),paths=new Map<string,number>(),depths=new Map<string,number>();
  for(let i=order.length-1;i>=0;i--){
    const id=order[i]!;
    let count=0,length=0,depth=0;
    for(const child of children.get(id)??[]){
      const rows=spans.get(child)!;
      count+=rows;
      depth=Math.max(depth,1+depths.get(child)!);
      length+=paths.get(child)!+rows;
    }
    spans.set(id,count||1);
    paths.set(id,length);
    depths.set(id,depth);
  }
  const queue:{id:string;x:number;top:number;step:number;row:number}[]=[];
  let bottom:number|undefined;
  for(const root of roots){
    const sides=[[] as string[],[] as string[]];
    children.get(root.id)!.forEach((id,i)=>{
      const node=byId.get(id)!;
      sides[node.mailuoTopicSide==='right'?0:node.mailuoTopicSide==='left'?1:i%2]!.push(id);
    });
    const heights=sides.map(side=>side.reduce((sum,id)=>sum+spans.get(id)!,0));
    // Deep arms determine the width of a tree at fit. Reuse the spare
    // vertical space between their rows, without stretching tall fans.
    const across=sides.reduce((sum,side)=>sum+side.reduce((n,id)=>Math.max(n,depths.get(id)!+1),0),0);
    const intervals=Math.max(...heights)-1;
    const row=Math.max(minimumRow,Math.min(column*.85,Math.round(column*across/Math.max(1,intervals))));
    const radius=intervals*row/2;
    const center:number=bottom===undefined?0:bottom+row*1.5+radius;
    result.set(root.id,{x:0,y:center});
    bottom=center+radius;
    // Leave a central lane for titles on a tall fan. Each leaf row
    // contributes its depth so extending one twig cannot move every other
    // branch by a whole column. Only the gap at the root grows.
    const depth=paths.get(root.id)!/spans.get(root.id)!;
    const firstColumn=Math.max(column,radius*.6-(depth-1)*column);
    for(const [i,side] of sides.entries()){
      const sign=i===0?1:-1;
      let top=center-(heights[i]!-1)*row/2;
      for(const id of side){
        queue.push({id,x:sign*firstColumn,top,step:sign*column,row});
        top+=spans.get(id)!*row;
      }
    }
  }
  for(let i=0;i<queue.length;i++){
    const {id,x,top,step,row}=queue[i]!;
    result.set(id,{x,y:top+(spans.get(id)!-1)*row/2});
    let next=top;
    for(const child of children.get(id)??[]){
      queue.push({id:child,x:x+step,top:next,step,row});
      next+=spans.get(child)!*row;
    }
  }
  return result;
}

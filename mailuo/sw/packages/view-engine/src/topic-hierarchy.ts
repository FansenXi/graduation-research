import type {AuthoredViewNodeDisplay} from '../../core-model/src/index.js';

/** The forest belongs to one view. Display order, including duplicate records,
 * defines sibling order. Relation endpoints and transition routes are unrelated. */
export function topicChildren(nodes:readonly AuthoredViewNodeDisplay[]){
  const children=new Map<string,string[]>();
  for(const node of nodes){
    const parent=node.mailuoParentDisplayId;
    if(!parent)continue;
    const group=children.get(parent);
    if(group)group.push(node.id);
    else children.set(parent,[node.id]);
  }
  return children;
}

/** A search hit temporarily opens its ancestor path. It does not open a folded
 * hit itself or clear another branch's saved fold. Iterative for deep outlines. */
export function collapsedTopicDisplays(nodes:readonly AuthoredViewNodeDisplay[],
  revealedNodeDisplayIds?:ReadonlySet<string>,children=topicChildren(nodes)):ReadonlySet<string>{
  const hidden=new Set<string>();
  if(!children.size)return hidden;
  const opened=new Set<string>();
  if(revealedNodeDisplayIds?.size){
    const parent=new Map(nodes.map(n=>[n.id,n.mailuoParentDisplayId]));
    for(const id of revealedNodeDisplayIds){
      let ancestor=parent.get(id);
      while(ancestor&&!opened.has(ancestor)){
        opened.add(ancestor);
        ancestor=parent.get(ancestor);
      }
    }
  }
  const queue=nodes.filter(n=>n.mailuoCollapsed&&!opened.has(n.id)).map(n=>n.id);
  for(let i=0;i<queue.length;i++)for(const id of children.get(queue[i]!)??[]){
    if(hidden.has(id))continue;
    hidden.add(id);queue.push(id);
  }
  return hidden;
}

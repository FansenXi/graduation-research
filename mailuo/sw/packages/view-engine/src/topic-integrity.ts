import type {AuthoredViewNodeDisplay as Display} from '../../core-model/src/index.js';

/** Follow display IDs, never record IDs. Use an iterative walk so deep trees
 * loaded from a project cost linear time and do not consume the call stack. */
export function checkTopicParents(nodes:readonly Display[]):void{
  const byId=new Map(nodes.map(node=>[node.id,node]));
  const done=new Set<string>();
  for(const node of nodes){
    if(!node.mailuoParentDisplayId||done.has(node.id))continue;
    const path=new Set<string>();
    let current=node;
    while(current.mailuoParentDisplayId&&!done.has(current.id)){
      if(path.has(current.id))throw Error('主题不能归入自身或自己的下级。');
      path.add(current.id);
      const parent=byId.get(current.mailuoParentDisplayId);
      if(!parent)throw Error('父主题不在当前视图。');
      if(parent.layerId!==current.layerId)throw Error('父主题必须在同一图层。');
      current=parent;
    }
    for(const id of path)done.add(id);
  }
}

/** Structural commands can remove displays or separate a parent and its
 * children. Keep only links whose endpoints still travel together. For copies,
 * use the supplied ID map exclusively, even if an original ID is present at
 * the destination. A parent that loses its last child no longer folds. */
export function retainTopicParents(nodes:Display[],mapping?:ReadonlyMap<string,string>,existing:readonly Display[]=[]):Display[]{
  if(!nodes.some(node=>node.mailuoParentDisplayId||node.mailuoCollapsed))return nodes;
  const layers=new Map(existing.map(node=>[node.id,node.layerId]));
  for(const node of nodes)layers.set(node.id,node.layerId);
  const parents=new Set<string>();
  const next=nodes.map(node=>{
    const previous=node.mailuoParentDisplayId;
    if(!previous)return node;
    const parent=mapping?mapping.get(previous):previous;
    if(parent&&parent!==node.id&&layers.get(parent)===node.layerId){
      parents.add(parent);
      return previous===parent?node:{...node,mailuoParentDisplayId:parent};
    }
    const {mailuoParentDisplayId,...root}=node;
    return root;
  });
  return next.map(node=>{
    if(!node.mailuoCollapsed||parents.has(node.id))return node;
    const {mailuoCollapsed,...leaf}=node;
    return leaf;
  });
}

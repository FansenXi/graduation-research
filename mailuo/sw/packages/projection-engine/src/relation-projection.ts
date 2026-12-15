import type {ID,ProjectedEdge,ProjectedNode,RelationEntity} from '../../core-model/src/index.js';

// Keep the starting set separate. A neighbor found earlier in the list
// must never open a second hop. Collect endpoints only for matching relations.
export function addNeighbors(relations:readonly RelationEntity[],seeds:ReadonlySet<ID>,visible:Set<ID>){
  if(!seeds.size)return;
  for(const {roles} of relations){
    let touches=false;
    search:for(const role in roles){
      if(!Object.hasOwn(roles,role))continue;
      for(const id of roles[role]!)if(seeds.has(id)){touches=true;break search;}
    }
    if(!touches)continue;
    for(const role in roles){
      if(Object.hasOwn(roles,role))for(const id of roles[role]!)visible.add(id);
    }
  }
}

// Use the hub's output array itself for small groups. Bound the scan for
// high arity roles and index the remaining members when needed.
const linearMemberLimit=12;

// Both projections render a direct edge for two distinct visible records
// and a hub for three or more. Preserve the order of first occurrence even
// when one participant fills several roles.
export function projectRelations(relations:readonly RelationEntity[],shown:ReadonlySet<ID>,nodes:ProjectedNode[]){
  const edges:ProjectedEdge[]=[];
  if(shown.size<2)return edges;
  for(const relation of relations){
    let first:ID|undefined,second:ID|undefined,members:ID[]|undefined,seen:Set<ID>|undefined;
    const {roles}=relation;
    for(const role in roles){
      if(!Object.hasOwn(roles,role))continue;
      for(const id of roles[role]!){
        if(id===first||id===second||!shown.has(id))continue;
        if(first===undefined)first=id;
        else if(second===undefined)second=id;
        else if(!members)members=[first,second,id];
        else if(members.length<linearMemberLimit){
          if(!members.includes(id))members.push(id);
        }else{
          seen??=new Set(members);
          if(!seen.has(id)){seen.add(id);members.push(id);}
        }
      }
    }
    if(second===undefined)continue;
    const relationId=relation.id;
    if(!members){
      edges.push({renderId:`relation:${relationId}`,relationId,source:`record:${first}`,target:`record:${second}`});
      continue;
    }
    const hub=`relation-hub:${relationId}`,prefix=`relation-spoke:${relationId}:`;
    nodes.push({renderId:hub,kind:'aggregate',memberIds:members});
    for(const id of members)edges.push({renderId:prefix+id,relationId,source:hub,target:`record:${id}`});
  }
  return edges;
}

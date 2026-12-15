import type {RelationEntity} from '../../core-model/src/index.js';

/**
 * Canvas endpoints identify distinct records. A form also specifies how
 * many times each record participates, including participation across roles.
 * Preserve relation order, all semantics and all fields of every match.
 */
export function relationCandidatesFor(relations:readonly RelationEntity[],participants:readonly string[],canvas:boolean):RelationEntity[]{
  const wanted=[...participants].sort();
  if(canvas&&(wanted.length!==2||wanted[0]===wanted[1]))return [];
  return relations.filter(relation=>{
    const entries=Object.values(relation.roles).flat();
    const ids=canvas?[...new Set(entries)]:entries;
    return ids.length===wanted.length&&ids.sort().every((id,i)=>id===wanted[i]);
  });
}

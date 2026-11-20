/** Scan the planned result, including unknown keys, for identities that would be removed. */
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** These are immutable recovery resources. References inside them describe their original state. */
function archived(path:readonly string[]):boolean{
  if(path[0]==='contextVersions')return true;
  if(path[0]==='exchange'&&['origin','directory','displacedRoot'].includes(path[1]??''))return true;
  // Source text and quoted excerpts are historical content, not live identity references.
  if(path[0]==='sourceVersions'&&path[2]==='pages'&&path[4]==='text')return true;
  if(path[0]==='citations'&&path.at(-1)==='excerpt'&&
    ['locator','originalLocator','history'].includes(path[2]??''))return true;
  return false;
}

/** A branch ID is scoped to a display. A role name or another branch may have the same spelling. */
function knownBranchName(path:readonly string[],keyOccurrence:boolean):boolean{
  const s=path.join('/');
  if(keyOccurrence&&/^schema\/relationTypes\/\d+\/roles\/[^/]+$/.test(s))return true;
  if(keyOccurrence&&/^relations\/\d+\/roles\/[^/]+$/.test(s))return true;
  if(!keyOccurrence&&/^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/(?:recordTypes|relationTypes)\/\d+\/(?:id|label)$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/(?:id|label|dataType)$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/relationTypes\/\d+\/roles\/[^/]+\/(?:label|allowedTypes\/\d+)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/(?:id|role)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredDisplay\/(?:layers|nodeDisplays|relationDisplays|transitions)\/\d+\/(?:id|name)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/displays\/\d+\/branches\/\d+\/branchId$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/.+\/direction\/(?:fromRole|toRole)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/semanticProjection\/rules\/\d+\/id$/.test(s))return true;
  return false;
}

/**
 * The candidate is assembled from the proposed operations before publication. Its known live
 * references are also checked by assertDeletionReferences; this scan additionally catches
 * arbitrary extension keys and values without predicting every possible extension structure.
 */
export function opaqueDeletionReferences(input:Record<string,unknown>,candidate:Record<string,unknown>,
  entityIds:ReadonlySet<string>,viewIds:ReadonlyMap<string,ReadonlySet<string>>,
  branchIds:ReadonlySet<string>,nonBranchIds:ReadonlySet<string>):string[]{
  const paths=new Set<string>(),allIds=new Set([...entityIds,...nonBranchIds,...branchIds]);
  if(object(input.mailuoLocalSnapshot)&&input.mailuoLocalSnapshot.format==='mailuo-local-snapshot-session')
    paths.add('workspace.mailuoLocalSnapshot');
  function check(id:string,path:string[],isKey:boolean,ids:ReadonlySet<string>){
    if(!ids.has(id))return;
    if(branchIds.has(id)&&!entityIds.has(id)&&!nonBranchIds.has(id)&&knownBranchName(path,isKey))return;
    paths.add('workspace.'+path.join('.'));
  }
  function walk(value:unknown,path:string[],ids:ReadonlySet<string>){
    if(archived(path))return;
    if(typeof value==='string'){check(value,path,false,ids);return;}
    if(Array.isArray(value)){
      for(const [index,item] of value.entries()){
        let scope=ids;
        if(path.length===1&&path[0]==='views'&&object(item)&&typeof item.id==='string')
          scope=new Set([...entityIds,...viewIds.get(item.id)??[]]);
        walk(item,[...path,String(index)],scope);
      }
      return;
    }
    if(!object(value))return;
    for(const [key,item] of Object.entries(value)){
      const next=[...path,key];if(archived(next))continue;
      check(key,next,true,ids);walk(item,next,ids);
    }
  }
  walk(candidate,[],allIds);
  return [...paths];
}

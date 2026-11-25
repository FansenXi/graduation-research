import {readFieldSources} from '../../core-model/src/field-sources.js';
/** Scan the planned result, including unknown keys, for identities that would be removed. */
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Arrays of declared ordinary values carry no reference semantics. Objects within
 * them remain opaque, so only those unknown structures need conservative inspection. */
export function opaqueFieldContainsIdentity(value:unknown,ids:readonly string[]):boolean{
  const contains=(item:unknown):boolean=>typeof item==='string'?ids.includes(item):Array.isArray(item)?item.some(contains):
    object(item)&&Object.entries(item).some(([key,child])=>ids.includes(key)||contains(child));
  const inspect=(item:unknown):boolean=>Array.isArray(item)?item.some(inspect):object(item)?contains(item):false;
  return inspect(value);
}

/** Citation targets and locators have their own identity domains; only unknown
 * metadata can carry an unrecognised link to the changing object or display. */
export function opaqueCitationContainsIdentity(citation:Record<string,unknown>,ids:readonly string[]):boolean{
  const contains=(item:unknown):boolean=>typeof item==='string'?ids.includes(item):Array.isArray(item)?item.some(contains):
    object(item)&&Object.entries(item).some(([key,child])=>ids.includes(key)||contains(child));
  const extra=(value:unknown,known:readonly string[])=>object(value)&&Object.entries(value).some(([key,item])=>!known.includes(key)&&(ids.includes(key)||contains(item)));
  if(extra(citation,['id','target','locator','originalLocator','history','status'])||extra(citation.target,['kind','id']))return true;
  return [citation.locator,citation.originalLocator,...(Array.isArray(citation.history)?citation.history:[])].some(locator=>object(locator)&&
    (extra(locator,['sourceId','versionId','pageId','range','excerpt'])||extra(locator.range,['start','end'])));
}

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
  if(keyOccurrence&&/^citations\/\d+\/target$/.test(s))return true;
  if(!keyOccurrence&&/^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s))return true;
  if(!keyOccurrence&&/^relations\/\d+\/mailuoRelationCompletion\/missing\/\d+\/role$/.test(s))return true;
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
  branchIds:ReadonlySet<string>,nonBranchIds:ReadonlySet<string>,deletedRecordId:string,removedCitationIds:ReadonlySet<string>=new Set(),
  segments?:string[][]):string[]{
  const paths=new Set<string>(),segmentKeys=new Set<string>(),allIds=new Set([...entityIds,...nonBranchIds,...branchIds]);
  const recordPath=(parts:string[])=>{const path='workspace.'+parts.join('.'),key=JSON.stringify(parts);if(!segmentKeys.has(key))segments?.push(['workspace',...parts]);segmentKeys.add(key);paths.add(path);};
  if(object(input.mailuoLocalSnapshot)&&input.mailuoLocalSnapshot.format==='mailuo-local-snapshot-session')
    recordPath(['mailuoLocalSnapshot']);
  function declaredField(path:readonly string[]):string|undefined{
    if(path.length!==4||!['records','relations'].includes(path[0]??'')||path[2]!=='fields')return;
    const owners=candidate[path[0]!];if(!Array.isArray(owners))return;
    const owner=owners[Number(path[1])];if(!object(owner)||typeof owner.typeId!=='string'||!object(candidate.schema))return;
    const definitions=candidate.schema[path[0]==='records'?'recordTypes':'relationTypes'];
    if(!Array.isArray(definitions))return;
    const type=definitions.find(item=>object(item)&&item.id===owner.typeId);
    if(!object(type)||!Array.isArray(type.fields))return;
    const field=type.fields.find(item=>object(item)&&item.id===path[3]);
    return object(field)&&typeof field.dataType==='string'?field.dataType:undefined;
  }
  function isArrayElementPath(path:readonly string[]):boolean{
    const owners=candidate[path[0]!];if(!Array.isArray(owners))return false;
    const owner=owners[Number(path[1])];if(!object(owner)||!object(owner.fields))return false;
    let value:unknown=owner.fields[path[3]!];
    for(const part of path.slice(4)){
      if(!Array.isArray(value)||!/^(0|[1-9]\d*)$/.test(part))return false;
      value=value[Number(part)];
    }
    return true;
  }
  function knownTextOrScopedIdentity(path:readonly string[],isKey:boolean,id:string):boolean{
    if(!isKey&&/^records\/\d+\/mailuoFieldSources\/fields\/\d+\/(fieldId|sourceIds\/\d+)$/.test(path.join('/'))&&Array.isArray(candidate.records)&&object(candidate.schema)&&Array.isArray(candidate.schema.recordTypes)){
      const record=candidate.records[Number(path[1])];
      const type=object(record)?candidate.schema.recordTypes.find(item=>object(item)&&item.id===record.typeId):undefined;
      if(object(record)&&object(type)&&Array.isArray(type.fields)&&readFieldSources(record.mailuoFieldSources,type.fields as any))return true;
    }
    if(!isKey&&path.length>=5&&['records','relations'].includes(path[0]??'')&&path[2]==='fields'&&
      isArrayElementPath(path)&&
      ['array','source-reference-list'].includes(declaredField(path.slice(0,4))??''))return true;
    const field=declaredField(path);
    if(field){
      if(isKey)return true; // This is a declared field name, not an object reference.
      if(['string','text','enum','source-reference'].includes(field))return true;
      if(field==='record-reference')return id!==deletedRecordId;
    }
    const s=path.join('/');
    if(isKey&&/^schema\/relationTypes\/\d+\/roles\/[^/]+$/.test(s))return true;
    if(isKey&&/^relations\/\d+\/roles\/[^/]+$/.test(s))return true;
    if(isKey&&/^contexts\/\d+\/context\/(?:label|description|author)$/.test(s))return true;
    if(isKey&&/^views\/\d+\/positions\/[^/]+$/.test(s)&&id!==deletedRecordId)return true;
    if(isKey)return false;
    // These positions refer to records even if an unrelated relation or display has the same ID.
    if(id!==deletedRecordId&&(/^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s)||
      /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/entityId$/.test(s)||
      /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/participantId$/.test(s)||
      /^organization\/lineages\/\d+\/(?:skeletonIds\/\d+|steps\/\d+\/recordId)$/.test(s)||
      /^contexts\/\d+\/(?:context\/(?:focusRecordIds|activityRecordIds|macroAnchorIds)\/\d+|claims\/\d+\/(?:subjectIds|activityIds)\/\d+|anchors\/\d+\/(?:macroRecordId|subject\/id)|memberships\/\d+\/subject\/id)$/.test(s)))return true;
    if(/^contexts\/\d+\/(?:context\/sourceIds|claims\/\d+\/evidence\/sourceIds)\/\d+$/.test(s))return true;
    if(/^citations\/\d+\/target\/id$/.test(s)&&Array.isArray(candidate.citations)){
      const citation=candidate.citations[Number(path[1])];
      if(object(citation)&&object(citation.target)){
        if(citation.target.kind==='record'&&id!==deletedRecordId)return true;
        if(citation.target.kind==='relation'&&Array.isArray(candidate.relations)&&
          candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
      }
    }
    if(/^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/relationId$/.test(s)&&Array.isArray(candidate.relations)&&
      candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
    if(/^contexts\/\d+\/(?:anchors\/\d+\/relationIds|claims\/\d+\/evidence\/relationIds)\/\d+$/.test(s)&&
      Array.isArray(candidate.relations)&&candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
    if(/^contexts\/\d+\/(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/id$/.test(s)){
      let entry:unknown=candidate;
      for(const part of path.slice(0,-1))entry=Array.isArray(entry)?entry[Number(part)]:object(entry)?entry[part]:undefined;
      if(object(entry)&&entry.kind==='relation'&&Array.isArray(candidate.relations)&&
        candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
      if(object(entry)&&entry.kind==='source'&&Array.isArray(candidate.sources)&&
        candidate.sources.some(source=>object(source)&&source.id===id))return true;
    }
    if(/^views\/\d+\/authoredDisplay\/(?:transitions\/\d+\/(?:upperNodeDisplayId|lowerNodeDisplayId)|relationDisplays\/\d+\/branches\/\d+\/nodeDisplayId)$/.test(s)&&
      Array.isArray(candidate.views)){
      const view=candidate.views[Number(path[1])];
      if(object(view)&&object(view.authoredDisplay)&&Array.isArray(view.authoredDisplay.nodeDisplays)&&
        view.authoredDisplay.nodeDisplays.some(node=>object(node)&&node.id===id))return true;
    }
    if(/^citations\/\d+\/id$/.test(s)&&!removedCitationIds.has(id))return true;
    return /^sources\/\d+\/(?:title|note|date|evidence_level|url|uri|archive_id)$/.test(s)||
      /^sources\/\d+\/id$/.test(s)||/^sourceVersions\/\d+\/(?:sourceId|versionId|pages\/\d+\/pageId)$/.test(s)||
      /^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/(?:sourceId|versionId|pageId)$/.test(s)||
      /^views\/\d+\/authoredStyles\/edge\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style|displays\/\d+\/branches\/\d+\/style)\/name$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/(?:id|label)$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/(?:id|label|dataType)$/.test(s)||
      /^schema\/relationTypes\/\d+\/roles\/[^/]+\/(?:label|allowedTypes\/\d+)$/.test(s)||
      /^(?:records|relations)\/\d+\/id$/.test(s)||/^views\/\d+\/(?:id|label)$/.test(s)||
      /^organization\/lineages\/\d+\/label$/.test(s)||
      /^contexts\/\d+\/context\/(?:label|description|author)$/.test(s)||
      /^contexts\/\d+\/(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+\/(?:label|description|reason|statement|interpretation|question)$/.test(s)||
      /^sourceVersions\/\d+\/label$/.test(s)||
      /^contexts\/\d+\/(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/note$/.test(s)||
      /^contexts\/\d+\/paths\/\d+\/steps\/\d+\/note$/.test(s)||
      /^views\/\d+\/authoredDisplay\/(?:layers|nodeDisplays|relationDisplays|transitions)\/\d+\/(?:id|name)$/.test(s)||
      /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/(?:id|role)$/.test(s);
  }
  function check(id:string,path:string[],isKey:boolean,ids:ReadonlySet<string>){
    if(!ids.has(id))return;
    if(knownTextOrScopedIdentity(path,isKey,id))return;
    // A citation ID and a live record/source ID may legitimately have the same spelling.
    // These schema-defined positions refer to those other resources, not to citations.
    if(removedCitationIds.has(id)&&!entityIds.has(id)){
      const s=path.join('/');
      if(isKey&&/^views\/\d+\/positions\/[^/]+$/.test(s))return;
      if(!isKey&&(/^(?:records|relations|sources)\/\d+\/id$/.test(s)||
        /^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s)||/^sourceVersions\/\d+\/sourceId$/.test(s)||
        /^citations\/\d+\/target\/id$/.test(s)||/^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/sourceId$/.test(s)||
        /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/entityId$/.test(s)||
        /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/(?:relationId|branches\/\d+\/participantId)$/.test(s)))return;
    }
    if(branchIds.has(id)&&!entityIds.has(id)&&!nonBranchIds.has(id)&&knownBranchName(path,isKey))return;
    recordPath(path);
  }
  // These are structural boundaries, not assumptions about fields inside an extension.
  // Unknown children are scanned as whole subtrees, so references split across
  // nested objects or arrays are considered together without joining local displays.
  const index=(value:string|undefined)=>value!==undefined&&/^(0|[1-9]\d*)$/.test(value);
  function styleContainer(tail:string[]):boolean{
    if(!tail.length)return true;
    if(tail.length===1&&['widthPx','direction','labels'].includes(tail[0]!))return true;
    if(tail[0]!=='labels'||!['overview','detail','selected'].includes(tail[1]??''))return false;
    return tail.length===2||tail.length===3&&tail[2]==='fields'||
      tail.length===4&&tail[2]==='fields'&&index(tail[3]);
  }
  function viewContainer(view:Record<string,unknown>,tail:string[]):boolean{
    if(!tail.length)return true;
    if(tail[0]==='positions')return tail.length<=2;
    if(tail[0]==='authoredDisplay'){
      const config=view.authoredDisplay;
      if(!object(config)||config.format!=='mailuo-authored-display'||config.version!==1)return false;
      if(tail.length===1)return true;
      if(!['layers','nodeDisplays','relationDisplays','transitions'].includes(tail[1]??''))return false;
      if(tail.length===2||tail.length===3&&index(tail[2]))return true;
      if(tail[1]==='nodeDisplays'&&index(tail[2])&&tail.length===4&&tail[3]==='position')return true;
      return tail[1]==='relationDisplays'&&index(tail[2])&&tail[3]==='branches'&&
        (tail.length===4||tail.length===5&&index(tail[4]));
    }
    if(tail[0]!=='authoredStyles')return false;
    const styles=view.authoredStyles;
    if(!object(styles)||styles.format!=='mailuo-authored-styles'||styles.version!==1)return false;
    if(tail.length===1)return true;
    if(!['node','edge'].includes(tail[1]??''))return false;
    if(tail.length===2)return true;
    if(tail[2]==='defaults')return styleContainer(tail.slice(3));
    if(!['layers','rules','displays'].includes(tail[2]??''))return false;
    if(tail.length===3)return true;
    if(!index(tail[3]))return false;
    if(tail.length===4)return true;
    if(tail[4]==='style')return styleContainer(tail.slice(5));
    if(tail[2]==='rules'&&tail[4]==='match')return tail.length===5||tail.length===6&&tail[5]==='field';
    if(tail[2]!=='displays'||tail[4]!=='branches')return false;
    if(tail.length===5)return true;
    if(!index(tail[5]))return false;
    return tail.length===6||tail[6]==='style'&&styleContainer(tail.slice(7));
  }
  function scanForeignViewExtensions(view:Record<string,unknown>,viewIndex:number){
    if(typeof view.id!=='string')return;
    function inspect(value:unknown,path:string[],propertyKey?:string){
      const occurrences=new Map<string,number>();
      const add=(text:string)=>occurrences.set(text,(occurrences.get(text)??0)+1);
      if(propertyKey!==undefined)add(propertyKey);
      function collect(item:unknown):void{
        if(typeof item==='string'){add(item);return;}
        if(Array.isArray(item)){for(const child of item)collect(child);return;}
        if(object(item))for(const [key,child] of Object.entries(item)){add(key);collect(child);}
      }
      collect(value);
      for(const [target,removed] of viewIds){
        if(target===view.id||!occurrences.has(target))continue;
        if([...removed].some(id=>occurrences.has(id)&&(id!==target||(occurrences.get(id)??0)>1))){
          recordPath(path);return;
        }
      }
    }
    function visit(value:unknown,tail:string[],propertyKey?:string):void{
      const path=['views',String(viewIndex),...tail];
      if(!viewContainer(view,tail)){inspect(value,path,propertyKey);return;}
      if(Array.isArray(value))value.forEach((item,i)=>visit(item,[...tail,String(i)]));
      else if(object(value)){
        // Direct opaque fields on a known object can jointly describe a link;
        // declared text and typed identities do not participate in that match.
        const direct=Object.fromEntries(Object.entries(value).filter(([key,item])=>typeof item==='string'&&
          !knownTextOrScopedIdentity([...path,key],false,item)));
        inspect(direct,path);
        for(const [key,item] of Object.entries(value))visit(item,[...tail,key],key);
      }
    }
    visit(view,[]);
  }
  function walk(value:unknown,path:string[],ids:ReadonlySet<string>){
    if(archived(path))return;
    if(typeof value==='string'){check(value,path,false,ids);return;}
    if(Array.isArray(value)){
      for(const [index,item] of value.entries()){
        let scope=ids;
        if(path.length===1&&path[0]==='views'&&object(item)&&typeof item.id==='string'){
          scanForeignViewExtensions(item,index);
          scope=new Set([...entityIds,...removedCitationIds,...viewIds.get(item.id)??[]]);
        }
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

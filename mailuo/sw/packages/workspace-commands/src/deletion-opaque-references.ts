import {classifyWorkspaceOccurrence,type IdentityDomain,type IdentityOccurrence} from './workspace-identity-classification.js';
/** Scan the planned result, including unknown keys, for identities that would be removed. */
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Arrays of declared ordinary values carry no reference semantics. Objects within
 * them remain opaque, so only those unknown structures need conservative inspection. */
export function opaqueFieldContainsIdentity(value:unknown,ids:readonly string[]):boolean{
  const workspace={schema:{recordTypes:[{id:'type',fields:[{id:'field',dataType:'array'}]}]},records:[{typeId:'type',fields:{field:value}}]};
  return opaqueDeletionReferences(workspace,workspace,new Set(ids),new Map(),new Set(),new Set(),'',new Set(),undefined,{domain:'other'}).length>0;
}

/** Citation targets and locators have their own identity domains; only unknown
 * metadata can carry an unrecognised link to the changing object or display. */
export function opaqueCitationContainsIdentity(citation:Record<string,unknown>,ids:readonly string[]):boolean{
  const workspace={citations:[citation]};
  return opaqueDeletionReferences(workspace,workspace,new Set(ids),new Map(),new Set(),new Set(),'',new Set(),undefined,{domain:'other'}).length>0;
}

/** These are immutable recovery resources. References inside them describe their original state. */
function archived(path:readonly string[],includeContextVersions=false):boolean{
  if(path[0]==='contextVersions'&&!includeContextVersions)return true;
  if(path[0]==='exchange'&&['origin','directory','displacedRoot'].includes(path[1]??''))return true;
  // Source text and quoted excerpts are historical content, not live identity references.
  if(path[0]==='sourceVersions'&&path[2]==='pages'&&path[4]==='text')return true;
  if(path[0]==='citations'&&path.at(-1)==='excerpt'&&
    ['locator','originalLocator','history'].includes(path[2]??''))return true;
  return false;
}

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

/**
 * The candidate is assembled from the proposed operations before publication. Its known live
 * references are also checked by assertDeletionReferences; this scan additionally catches
 * arbitrary extension keys and values without predicting every possible extension structure.
 */
export interface IdentityAllocationQuery {domain:IdentityDomain;viewId?:string;displayId?:string;}
/** Build once per planning snapshot; all planners use the same occurrence
 * classifier and the same foreign-view extension boundaries as deletion. */
export function indexWorkspaceIdentityOccurrences(workspace:Record<string,unknown>){
  const ordinary=new Map<string,IdentityOccurrence[]>(),unknownGlobal=new Set<string>(),unknownAllViews=new Set<string>(),unknownByView=new Map<string,Set<string>>(),foreignByView=new Map<string,Set<string>>();
  const views=Array.isArray(workspace.views)?workspace.views:[],viewIds=new Set(views.flatMap(v=>object(v)&&typeof v.id==='string'?[v.id]:[]));
  const addScoped=(map:Map<string,Set<string>>,viewId:string,value:string)=>{let set=map.get(viewId);if(!set)map.set(viewId,set=new Set());set.add(value);};
  const add=(text:string,path:string[],isKey:boolean,viewId?:string)=>{
    const occ=classifyWorkspaceOccurrence(workspace,path,isKey);if(occ.kind==='value')return;
    if(occ.kind==='opaque'){if(viewId){addScoped(unknownByView,viewId,text);unknownAllViews.add(text);}else unknownGlobal.add(text);return;}
    const insert=(id:string)=>{let found=ordinary.get(id);if(!found)ordinary.set(id,found=[]);found.push(occ);};
    insert(text);if(occ.domain==='relation'&&text.startsWith('relation:'))insert(text.slice('relation:'.length));
  };
  function walk(value:unknown,path:string[],viewId?:string):void{
    if(archived(path,true))return;
    if(typeof value==='string'){add(value,path,false,viewId);return;}
    if(Array.isArray(value)){value.forEach((item,i)=>walk(item,[...path,String(i)],path.length===1&&path[0]==='views'&&object(item)&&typeof item.id==='string'?item.id:viewId));return;}
    if(object(value))for(const [key,item] of Object.entries(value)){const next=[...path,key];if(!archived(next,true)){add(key,next,true,viewId);walk(item,next,viewId);}}
  }
  walk(workspace,[]);
  // Opaque subtrees in another view can jointly identify a view and its target.
  // Group them at the same boundaries used by scanForeignViewExtensions below.
  views.forEach((v,i)=>{if(!object(v)||typeof v.id!=='string')return;const owner=v.id;
    function inspect(value:unknown,key?:string){const occurrences=new Map<string,number>();const add=(s:string)=>occurrences.set(s,(occurrences.get(s)??0)+1);if(key!==undefined)add(key);
      function collect(x:unknown):void{if(typeof x==='string')add(x);else if(Array.isArray(x))x.forEach(collect);else if(object(x))for(const [k,y] of Object.entries(x)){add(k);collect(y);}}
      collect(value);for(const target of occurrences.keys())if(target!==owner&&viewIds.has(target))for(const [id,count] of occurrences)if(id!==target||count>1)addScoped(foreignByView,target,id);
    }
    function visit(value:unknown,tail:string[],key?:string):void{
      if(!viewContainer(v,tail)){inspect(value,key);return;}
      if(Array.isArray(value))value.forEach((x,j)=>visit(x,[...tail,String(j)]));
      else if(object(value)){const path=['views',String(i),...tail],direct=Object.fromEntries(Object.entries(value).filter(([k,x])=>typeof x==='string'&&classifyWorkspaceOccurrence(workspace,[...path,k],false).kind==='opaque'));inspect(direct);for(const [k,x] of Object.entries(value))visit(x,[...tail,k],k);}
    }visit(v,[]);
  });
  return {has(id:string,query:IdentityAllocationQuery):boolean{
    if(unknownGlobal.has(id))return true;
    if(query.viewId?(unknownByView.get(query.viewId)?.has(id)||foreignByView.get(query.viewId)?.has(id)):unknownAllViews.has(id))return true;
    return (ordinary.get(id)??[]).some(occ=>occ.domain===query.domain&&(!query.viewId||occ.viewId===query.viewId)&&(!query.displayId||occ.domain!=='branch'||occ.displayId===query.displayId));
  }};
}
export function opaqueDeletionReferences(input:Record<string,unknown>,candidate:Record<string,unknown>,
  entityIds:ReadonlySet<string>,viewIds:ReadonlyMap<string,ReadonlySet<string>>,
  branchIds:ReadonlySet<string>,nonBranchIds:ReadonlySet<string>,deletedRecordId:string,removedCitationIds:ReadonlySet<string>=new Set(),
  segments?:string[][],allocation?:IdentityAllocationQuery):string[]{
  const paths=new Set<string>(),segmentKeys=new Set<string>();
  scanReferences(input,candidate,entityIds,viewIds,branchIds,nonBranchIds,deletedRecordId,removedCitationIds,allocation,parts=>{
    paths.add('workspace.'+parts.join('.'));
    if(segments){
      const key=JSON.stringify(parts);
      if(!segmentKeys.has(key)){segments.push(['workspace',...parts]);segmentKeys.add(key);}
    }
  });
  return [...paths];
}

/** A binding change needs individual paths for several related identities.
 * Scan each scope once, even when several branches share a participant.
 * Branch and display IDs both have view scope. The same text used for a
 * record must keep its own global result, including in unrelated views. */
export function indexBindingReferences(input:Record<string,unknown>,candidate:Record<string,unknown>,viewId:string,
  entities:ReadonlySet<string>,local:ReadonlySet<string>){
  const empty=new Set<string>();
  function collect(ids:ReadonlySet<string>,scoped:boolean){
    const hits=new Map<string,string[][]>(),seen=new Map<string,Set<string>>();
    if(!ids.size)return hits;
    scanReferences(input,candidate,scoped?empty:ids,new Map([[viewId,scoped?ids:empty]]),
      empty,scoped?ids:empty,'',empty,undefined,(path,id)=>{
        // A local snapshot marker applies to all queries. Keep exact path
        // segments: 'a.b' and the nested keys 'a', 'b' are not equivalent.
        const key=JSON.stringify(path);
        const add=(target:string)=>{
          let paths=hits.get(target),keys=seen.get(target);
          if(!keys||!paths){hits.set(target,paths=[]);seen.set(target,keys=new Set());}
          if(!keys.has(key)){paths.push(['workspace',...path]);keys.add(key);}
        };
        if(id===undefined)ids.forEach(add);else add(id);
      });
    return hits;
  }
  return {entities:collect(entities,false),local:collect(local,true)};
}

function scanReferences(input:Record<string,unknown>,candidate:Record<string,unknown>,
  entityIds:ReadonlySet<string>,viewIds:ReadonlyMap<string,ReadonlySet<string>>,
  branchIds:ReadonlySet<string>,nonBranchIds:ReadonlySet<string>,deletedRecordId:string,removedCitationIds:ReadonlySet<string>,
  allocation:IdentityAllocationQuery|undefined,recordPath:(parts:string[],id?:string)=>void):void{
  const allIds=new Set([...entityIds,...nonBranchIds,...branchIds,...removedCitationIds]);
  if(!allocation&&object(input.mailuoLocalSnapshot)&&input.mailuoLocalSnapshot.format==='mailuo-local-snapshot-session')
    recordPath(['mailuoLocalSnapshot']);
  const exists=(workspace:Record<string,unknown>,occ:IdentityOccurrence,id:string)=>{
    const values=(v:unknown):any[]=>Array.isArray(v)?v:[];
    if(occ.domain==='record'||occ.domain==='relation'||occ.domain==='source'||occ.domain==='citation')return values(workspace[`${occ.domain}s`]).some(x=>x?.id===id);
    const view=values(workspace.views).find(v=>v?.id===occ.viewId),config=view?.authoredDisplay,styles=view?.authoredStyles;
    if(occ.domain==='layer')return values(config?.layers).some(x=>x?.id===id);
    if(occ.domain==='node-display')return values(config?.nodeDisplays).some(x=>x?.id===id);
    if(occ.domain==='relation-display')return values(config?.relationDisplays).some(x=>x?.id===id);
    if(occ.domain==='transition')return values(config?.transitions).some(x=>x?.id===id);
    if(occ.domain==='branch')return values(config?.relationDisplays).some(x=>x?.id===occ.displayId&&values(x.branches).some(b=>b?.id===id));
    if(occ.domain==='node-style-rule'||occ.domain==='edge-style-rule')return values(styles?.[occ.domain==='node-style-rule'?'node':'edge']?.rules).some(x=>x?.id===id);
    return false;
  };
  function check(id:string,path:string[],isKey:boolean,ids:ReadonlySet<string>){
    if(!ids.has(id))return;
    const occurrence=classifyWorkspaceOccurrence(candidate,path,isKey);
    if(occurrence.kind==='value')return;
    if(allocation){
      if(occurrence.kind==='opaque'){recordPath(path,id);return;}
      if(occurrence.domain!==allocation.domain)return;
      if(allocation.viewId&&occurrence.viewId!==allocation.viewId)return;
      if(allocation.displayId&&occurrence.domain==='branch'&&occurrence.displayId!==allocation.displayId)return;
      recordPath(path,id);return;
    }
    if(occurrence.kind==='identity')return;
    if(occurrence.kind==='reference'){
      if(occurrence.domain==='record'){if(id!==deletedRecordId)return;}
      else if(occurrence.domain==='relation'){if(!entityIds.has(id)||exists(candidate,occurrence,id))return;}
      else if(occurrence.domain==='citation'){if(!removedCitationIds.has(id))return;}
      else if(occurrence.domain==='source'||occurrence.domain==='view'||occurrence.domain==='other')return;
      else if(!occurrence.viewId||!viewIds.get(occurrence.viewId)?.has(id)||!exists(input,occurrence,id)||exists(candidate,occurrence,id))return;
    }
    recordPath(path,id);
  }
  // These are structural boundaries, not assumptions about fields inside an extension.
  // Unknown children are scanned as whole subtrees, so references split across
  // nested objects or arrays are considered together without joining local displays.
  function scanForeignViewExtensions(view:Record<string,unknown>,viewIndex:number){
    if(typeof view.id!=='string')return;
    const foreign=[...viewIds].filter(([target,removed])=>target!==view.id&&removed.size);
    if(!foreign.length)return;
    // A foreign link needs an exact target view ID, either in a key or a
    // string value. Reject absent targets without constructing paths or
    // classifying the whole view. A hit still requires the full group test.
    const targets=new Set(foreign.map(([target])=>target));
    function mentionsTarget(value:unknown):boolean{
      if(typeof value==='string')return targets.has(value);
      if(Array.isArray(value))return value.some(mentionsTarget);
      if(object(value))for(const key of Object.keys(value)){
        if(targets.has(key)||mentionsTarget(value[key]))return true;
      }
      return false;
    }
    if(!mentionsTarget(view))return;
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
      for(const [target,removed] of foreign){
        if(!occurrences.has(target))continue;
        for(const [id,count] of occurrences)
          if(removed.has(id)&&(id!==target||count>1))recordPath(path,id);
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
          classifyWorkspaceOccurrence(candidate,[...path,key],false).kind==='opaque'));
        inspect(direct,path);
        for(const [key,item] of Object.entries(value))visit(item,[...tail,key],key);
      }
    }
    visit(view,[]);
  }
  function walk(value:unknown,path:string[],ids:ReadonlySet<string>){
    if(archived(path,!!allocation))return;
    if(typeof value==='string'){
      if(allocation?.domain==='relation'&&value.startsWith('relation:')&&classifyWorkspaceOccurrence(candidate,path,false).domain==='relation')
        check(value.slice('relation:'.length),path,false,ids);
      check(value,path,false,ids);return;
    }
    if(Array.isArray(value)){
      for(const [index,item] of value.entries()){
        let scope=ids;
        if(path.length===1&&path[0]==='views'&&object(item)&&typeof item.id==='string'){
          scanForeignViewExtensions(item,index);
          scope=new Set([...entityIds,...removedCitationIds,...viewIds.get(item.id)??[]]);
        }
        if(!scope.size)continue;
        path.push(String(index));walk(item,path,scope);path.pop();
      }
      return;
    }
    if(!object(value))return;
    // Only matches need a durable path. Both the classifier and the
    // collectors consume this stack synchronously before it is unwound.
    for(const key of Object.keys(value)){
      path.push(key);
      if(!archived(path,!!allocation)){
        check(key,path,true,ids);walk(value[key],path,ids);
      }
      path.pop();
    }
  }
  walk(candidate,[],allIds);
}

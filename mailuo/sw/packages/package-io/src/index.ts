import {decodeBase64} from './base64.js';
import {assertFrozenJsonData} from './json-data.js';
import {encodeZip,decodeZip} from '../../archive-engine/src/index.js';
import type {GraphSnapshot,RecordEntity,RelationEntity,SourceEntity,DomainSchema,ViewDefinition,DataOrganization,ID,AuthoredDisplayConfig} from '../../core-model/src/index.js';
import {SchemaRegistry} from '../../schema-engine/src/index.js';
import {WorkspaceEditor,validateGraphFieldReferences,validateRowFieldReferences} from '../../command-engine/src/index.js';
import {completeSemanticBindings} from '../../view-engine/src/semantic-display.js';
import {AUTHORED_LAYER_DEPTH_KEY,inspectAuthoredDisplay,inspectAuthoredLayerDepths,validateDetachedView,isAuthoredDisplayMarker} from '../../view-engine/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion} from '../../context-engine/src/index.js';
import {assertSemanticIds,fuseDuplicateRelations,hasAllSemantics,relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
import {sourceReferenceIssues,declaredSourceIds} from '../../core-model/src/source-references.js';
export interface PortablePack {format:'mailuo-workspace';formatVersion:'0.5.1';id:string;schema:DomainSchema;records:RecordEntity[];relations:RelationEntity[];sources:SourceEntity[];views:ViewDefinition[];/** Raw research-context resources; validated by context-engine on import. */contexts?:unknown[];contextVersions?:unknown[];/** Immutable source-text versions and citations; structure is validated by the workspace layer, exchange only preserves them. */sourceVersions?:unknown[];citations?:unknown[];organization?:DataOrganization;mailuoRelationFusion?:{format:'mailuo-relation-fusion';version:1;seed:number;groups:{canonicalId:string;sourceIds:string[]}[];displayConflicts?:unknown[];branchConflicts?:unknown[]};}
export function exportPack(id:string,s:GraphSnapshot,schema:SchemaRegistry,views:ViewDefinition[]=[],contexts:unknown[]=[]):PortablePack{
 return {format:'mailuo-workspace',formatVersion:'0.5.1',id,schema:schema.toJSON(),records:[...s.records.values()],relations:[...s.relations.values()],sources:[...s.sources.values()],views:structuredClone(views),contexts:structuredClone(contexts)};
}
export function importPack(pack:PortablePack):{id:string;editor:WorkspaceEditor;views:ViewDefinition[];contexts?:unknown[];contextVersions?:unknown[];organization?:DataOrganization}{
 if(pack.format!=='mailuo-workspace'||pack.formatVersion!=='0.5.1')throw Error('unsupported package');
 return importPackData(pack,false);
}
function importPackData(pack:Omit<PortablePack,'formatVersion'>,allowIncomplete:boolean):ReturnType<typeof importPack>{
 const graph=validatePackData(pack,allowIncomplete,true);
 return editablePack(pack,graph,allowIncomplete);
}
// The normal decoder owns one registry and field index for its private JSON.
// Only a traversal of fully frozen snapshots may reuse them across revisions.
// Each graph is still checked against its own records, relations and sources.
interface ValidationPass {
  registry?:{definition:DomainSchema;value:SchemaRegistry;fields:ReturnType<typeof registeredFields>;
    checked?:{snapshot:GraphSnapshot;collections:Pick<PortablePackV3,'records'|'sources'|'relations'|'views'>;
      contexts?:unknown[];contextVersions?:unknown[]}};
  views:WeakSet<ViewDefinition>;
  exchanges?:WeakSet<WorkspaceExchange>;
}
// Called only after registration has checked every definition and enforced
// increasing versions. The last definition per ID is active. These references
// are confined to synchronous checks on the decoder's own JSON or frozen data.
function registeredFields(schema:DomainSchema){
  if(!Array.isArray(schema?.recordTypes)||!Array.isArray(schema.relationTypes))return;
  const records=new Map(schema.recordTypes.map(t=>[t.id,t]));
  const relations=new Map(schema.relationTypes.map(t=>[t.id,t]));
  return {
    getRecordType:(id:string)=>records.get(id),
    getRelationType:(id:string)=>relations.get(id)
  };
}
function validatePackData(pack:Omit<PortablePack,'formatVersion'>,allowIncomplete:boolean,detachViews:boolean,checks?:ValidationPass){
 if(typeof pack.id!=='string'||!pack.id.trim())throw Error('workspace id is required');
 if(!Array.isArray(pack.views))throw Error('workspace views must be an array');
 const organization=pack.organization;
 if(organization!==undefined&&(!organization||typeof organization.version!=='number'||!Array.isArray(organization.lineages)
   ||organization.lineages.some(lineage=>!lineage||typeof lineage.id!=='string'||!Array.isArray(lineage.skeletonIds)
     ||!Array.isArray(lineage.steps)||lineage.steps.some(step=>!step||typeof step.recordId!=='string')))){
   throw Error('invalid package organization');
 }
 const prior=checks?.registry;
 const schema=prior&&prior.definition===pack.schema?prior.value:SchemaRegistry.fromWorkspace(pack.schema);
 if(checks&&prior?.value!==schema)checks.registry={definition:pack.schema,value:schema,fields:registeredFields(pack.schema)};
 const fields=checks?.registry?.fields??schema;
 const unique=<T extends {id:string}>(items:T[],label:string):Map<string,T>=>{const m=new Map<string,T>();for(const item of items){if(m.has(item.id))throw Error(`duplicate ${label} ${item.id}`);m.set(item.id,item);}return m;};
 // The maps belong to the validator. No editor can mutate them. A new
 // array, even with the same length or row IDs, still needs a unique index.
 const previous=checks?.registry?.checked;
 const checked=previous?.snapshot;
 const snapshot:GraphSnapshot={
   records:previous&&previous.collections.records===pack.records?previous.snapshot.records:unique(pack.records,'record'),
   relations:previous&&previous.collections.relations===pack.relations?previous.snapshot.relations:unique(pack.relations,'relation'),
   sources:previous&&previous.collections.sources===pack.sources?previous.snapshot.sources:unique(pack.sources,'source'),
   revision:0
 };
 // Only a pass over frozen V3 snapshots installs this proof. Record field
 // validation is local to a row and its schema. A relation additionally
 // reads participant IDs and types, and semantic links can read sources.
 const changed=checked?{records:[] as RecordEntity[],relations:[] as RelationEntity[]}:undefined;
 let sameParticipants=checked?.records.size===snapshot.records.size;
 if(checked?.records!==snapshot.records)for(const record of snapshot.records.values()){
   const old=checked?.records.get(record.id);
   if(old===record)continue;
   changed?.records.push(record);
   if(!old||old.typeId!==record.typeId)sameParticipants=false;
   const valid=schema.validateRecord(record);if(!valid.ok)throw Error(`record ${record.id}: ${valid.errors}`);
 }
 let sameSources=checked?.sources.size===snapshot.sources.size;
 if(checked&&sameSources&&checked.sources!==snapshot.sources)for(const [id,source] of snapshot.sources){
   if(checked.sources.get(id)!==source){sameSources=false;break;}
 }
 let sameTargets=sameParticipants&&sameSources&&checked?.relations.size===snapshot.relations.size;
 if(!sameParticipants||!sameSources||checked?.relations!==snapshot.relations)for(const relation of snapshot.relations.values()){
   const old=checked?.relations.get(relation.id);
   if(!old)sameTargets=false;
   if(sameParticipants&&sameSources&&old===relation)continue;
   changed?.relations.push(relation);
   const valid=schema.validateRelation(relation,snapshot.records,{allowIncomplete});
   if(!valid.ok)throw Error(`relation ${relation.id}: ${valid.errors}`);
   const semantics=relation.mailuoSemantics;
   if(semantics!==undefined){
     if(semantics.format!=='mailuo-relation-semantics'||semantics.version!==1||!Array.isArray(semantics.items)||
       !Array.isArray(semantics.sourceRelationIds)||!Number.isSafeInteger(semantics.fusionSeed)||semantics.fusionSeed<0||semantics.fusionSeed>0xffffffff||
       !semantics.sourceRelationIds.includes(relation.id)||new Set(semantics.sourceRelationIds).size!==semantics.sourceRelationIds.length)
       throw Error(`relation ${relation.id}: invalid multi-semantic extension`);
     const semanticIds=new Set<string>();
     for(const item of semantics.items){
       if(!item||typeof item.id!=='string'||!item.id.trim()||semanticIds.has(item.id))throw Error(`relation ${relation.id}: duplicate or invalid semantic ID`);
       semanticIds.add(item.id);
       if(item.sourceIds!==undefined&&(!Array.isArray(item.sourceIds)||item.sourceIds.some(id=>!snapshot.sources.has(id))||
         new Set(item.sourceIds).size!==item.sourceIds.length))throw Error(`relation ${relation.id} semantic ${item.id}: invalid or missing source IDs`);
       const type=fields.getRelationType(item.relationTypeId);
       if(!type||type.version!==item.schemaVersion)throw Error(`relation ${relation.id}: missing semantic relation schema ${item.relationTypeId}@${item.schemaVersion}`);
       const semantic={id:relation.id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,roles:item.roles,fields:item.fields,mailuoRelationCompletion:item.completion};
       const semanticValidation=schema.validateRelation(semantic,snapshot.records,{allowIncomplete});
       if(!semanticValidation.ok)throw Error(`relation ${relation.id} semantic ${item.id}: ${semanticValidation.errors}`);
       if(relationEndpointUniquenessKey(semantic)!==relationEndpointUniquenessKey(relation))
         throw Error(`relation ${relation.id} semantic ${item.id}: participant mismatch`);
       const sourceIssues=sourceReferenceIssues(item.fields,type.fields??[],snapshot.sources);
       if(sourceIssues.length)throw Error(`relation ${relation.id} semantic ${item.id}: ${sourceIssues.join('; ')}`);
     }
   }
 }
 const views=previous?.collections.views===pack.views?pack.views:[...unique(pack.views,'view').values()].map(value=>{
   const view=detachViews?structuredClone(value):value;
   if(!checks?.views.has(view)){
     validateDetachedView(view);
     checks?.views.add(view);
   }
   return view;
 });
 // All maps were built with unique IDs. Equal sizes and presence of every
 // ID prove that unchanged fields and contexts still resolve to valid IDs.
 return {snapshot,schema,views,referenceRows:sameTargets?changed:undefined};
}

// Only callers that need to edit receive a detached editor and view copies.
// Complete graph checks above and below work against the same parsed data.
function editablePack(pack:Omit<PortablePack,'formatVersion'>,{snapshot,schema,views}:ReturnType<typeof validatePackData>,allowIncomplete:boolean):ReturnType<typeof importPack>{
 return {id:pack.id,editor:new WorkspaceEditor(snapshot,schema,{allowIncompleteRelations:allowIncomplete}),views,contexts:structuredClone(pack.contexts),contextVersions:structuredClone(pack.contextVersions),organization:structuredClone(pack.organization)};
}

/** Accept a domain schema or a workspace JSON file. Authored views are optional on text input. */
export function importWorkspaceJson(textValue:string,localId:string):ReturnType<typeof importPack>{
  const value=JSON.parse(textValue) as unknown;
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('workspace JSON must be an object');
  const object=value as Record<string,unknown>;
  if(object.format===undefined&&Array.isArray(object.recordTypes)&&Array.isArray(object.relationTypes)){
    return importPack({
      format:'mailuo-workspace',formatVersion:'0.5.1',id:localId,
      schema:object as unknown as DomainSchema,records:[],relations:[],sources:[],views:[],
    });
  }
  const pack=value as PortablePack;
  return importPack({...pack,views:pack.views===undefined?[]:pack.views});
}

export function joinPack(base:PortablePack,extension:PortablePack):PortablePack{
 const records=new Map(base.records.map(r=>[r.id,r]));const relations=new Map(base.relations.map(r=>[r.id,r]));const sources=new Map(base.sources.map(r=>[r.id,r]));
 const add=<T extends {id:ID}>(dest:Map<ID,T>,items:T[])=>{for(const item of items){if(dest.has(item.id)&&JSON.stringify(dest.get(item.id))!==JSON.stringify(item))throw Error(`conflicting ID ${item.id}`);dest.set(item.id,item);}};
 add(records,extension.records);add(relations,extension.relations);add(sources,extension.sources);
 const recordTypes=new Map(base.schema.recordTypes.map(s=>[s.id,s]));const relationTypes=new Map(base.schema.relationTypes.map(s=>[s.id,s]));
 for(const type of extension.schema.recordTypes){const old=recordTypes.get(type.id);if(old&&JSON.stringify(old)!==JSON.stringify(type))throw Error(`type conflict: ${type.id}`);recordTypes.set(type.id,type);}
 for(const type of extension.schema.relationTypes){const old=relationTypes.get(type.id);if(old&&JSON.stringify(old)!==JSON.stringify(type))throw Error(`relation type conflict: ${type.id}`);relationTypes.set(type.id,type);}
 for(const view of extension.views){const existing=base.views.find(v=>v.id===view.id);if(existing&&JSON.stringify(existing)!==JSON.stringify(view))throw Error(`view conflict: ${view.id}`);}
 const contextIds=new Set((base.contexts??[]).map(item=>typeof item==='object'&&item&&'context' in item?String((item as {context?:{id?:string}}).context?.id??''):''));
 const joinedContexts=[...(base.contexts??[]),...(extension.contexts??[]).filter(item=>{const id=typeof item==='object'&&item&&'context' in item?String((item as {context?:{id?:string}}).context?.id??''):'';if(contextIds.has(id))return false;contextIds.add(id);return true;})];
 const joined:PortablePack={...base,records:[...records.values()],relations:[...relations.values()],sources:[...sources.values()],schema:{...base.schema,recordTypes:[...recordTypes.values()],relationTypes:[...relationTypes.values()]},views:[...base.views,...extension.views.filter(v=>!base.views.some(x=>x.id===v.id))],contexts:joinedContexts};
 importPack(joined);return joined;
}


/** Rebuild legacy packs into canonical multi-semantic relations before validation/export. */
type RebuildablePortablePack={format:'mailuo-workspace';formatVersion:string;id:string;schema:DomainSchema;
  records:RecordEntity[];relations:RelationEntity[];sources:SourceEntity[];views:ViewDefinition[];};
/** Rebuild both legacy 0.5.1 and current V2/V3 workspaces without dropping opaque root resources. */
export async function rebuildPortablePackRelations<T extends RebuildablePortablePack>(pack:T,seed:number):Promise<T>{
  if(!pack||pack.format!=='mailuo-workspace'||!['0.5.1','0.5.2','0.5.3'].includes(pack.formatVersion))
    throw Error('unsupported workspace format for relation rebuild');
  // Validate the source before fusion to avoid hiding an invalid assertion inside an absorbed relation.
  importPackData(pack,pack.formatVersion==='0.5.3');
  const fusion=fuseDuplicateRelations(pack.relations,seed),map=fusion.relationIdMap;
  const originalRelations=new Map(pack.relations.map(relation=>[relation.id,relation]));
  const mergedOwners=new Set(fusion.groups.map(group=>group.canonicalId));
  const rebuiltRelations=new Map(fusion.relations.map(relation=>[relation.id,relation]));
  const semanticIdFor=(relationId:string)=>`legacy-relation:${relationId}`;
  // Source fields belong to each assertion's own schema, even after the original relation is absorbed.
  const types=new Map(pack.schema.relationTypes.map(type=>[type.id,type]));
  for(const relation of fusion.relations){
    for(const item of relation.mailuoSemantics?.items??[]){
      const definition=types.get(item.relationTypeId);
      item.sourceIds=[...new Set([...(item.sourceIds??[]),...declaredSourceIds(item.fields,definition?.fields??[])])].sort();
    }
  }
  const previousFusion=(pack as PortablePack).mailuoRelationFusion;
  if(previousFusion!==undefined&&(previousFusion?.format!=='mailuo-relation-fusion'||previousFusion.version!==1))
    throw Error('unsupported relation fusion metadata');
  const displayConflicts:unknown[]=[...(previousFusion?.displayConflicts??[])],branchConflicts:unknown[]=[...(previousFusion?.branchConflicts??[])];
  const byId=(a:{id:string},b:{id:string})=>a.id<b.id?-1:a.id>b.id?1:0;
  const rebuildView=(view:ViewDefinition):ViewDefinition=>{
    const displayMaps=new Map<string,string>(),branchMaps=new Map<string,Map<string,string>>();
    const result=structuredClone(view) as ViewDefinition & Record<string,any>;
    const authored=result.authoredDisplay;
    if(!authored||typeof authored!=='object'||authored.format!=='mailuo-authored-display'||authored.version!==1||
      !Array.isArray(authored.relationDisplays))return result;
    const grouped=new Map<string,any[]>();
    for(const raw of authored.relationDisplays){
      const display=structuredClone(raw);
      const originalRelationId=String(display.relationId);
      display.relationId=map.get(originalRelationId)??originalRelationId;
      const fused=map.has(originalRelationId);
      if(Array.isArray(display.branches)&&fused){
        const original=originalRelations.get(originalRelationId);
        display.branches=display.branches.map((branch:any)=>{
          if(branch.semanticId)return branch;
          if(!original?.mailuoSemantics)return {...branch,semanticId:semanticIdFor(originalRelationId)};
          const candidates=original.mailuoSemantics.items.filter(item=>
            Array.isArray(item.roles?.[branch.role])&&item.roles[branch.role].includes(branch.participantId));
          if(candidates.length===1)return {...branch,semanticId:candidates[0]!.id};
          if(candidates.length>1)throw Error(`ambiguous semantic binding for relation display ${display.id} branch ${branch.id}`);
          throw Error(`no semantic assertion matches relation display ${display.id} branch ${branch.id}`);
        });
      }
      // Different chapter selections cannot be collapsed into a single
      // appearance: that would silently reveal or discard an assertion.
      const scope=display.mailuoVisibleSemanticIds;
      if(scope!==undefined){
        assertSemanticIds(scope);
        const original=originalRelations.get(originalRelationId);
        if(!original||!hasAllSemantics(original,scope))throw Error(`unknown assertion in display ${display.id}`);
      }
      // Only a fusion can create redundant appearances. An intentional
      // second copy, including one on the same layer, keeps its own id.
      const endpoints=mergedOwners.has(display.relationId)&&display.branches?.length?
        [...new Set(display.branches.map((branch:any)=>branch.nodeDisplayId))].sort():display.id;
      const key=JSON.stringify([display.layerId,display.relationId,endpoints,scope?[...scope].sort():null]);
      const entries=grouped.get(key)??[];entries.push(display);grouped.set(key,entries);
    }
    const mergedDisplays:any[]=[];
    for(const entries of grouped.values()){
      entries.sort(byId);
      const canonical=structuredClone(entries[0]);
      const branchByKey=new Map<string,any>();
      const branchIdMap=new Map<string,string>();
      const usedBranchIds=new Set<string>();
      for(const display of entries){
        displayMaps.set(display.id,canonical.id);
        const orderedBranches=[...(display.branches??[])].sort(byId);
        for(const branch of orderedBranches){
          const branchKey=JSON.stringify([branch.semanticId??null,branch.role,branch.participantId,branch.nodeDisplayId]);
          const previous=branchByKey.get(branchKey);
          if(previous){
            branchIdMap.set(JSON.stringify([display.id,branch.id]),previous.id);
            for(const [property,value] of Object.entries(branch)){
              if(['id','role','participantId','nodeDisplayId','semanticId'].includes(property))continue;
              if(!Object.hasOwn(previous,property))previous[property]=structuredClone(value);
              else if(JSON.stringify(previous[property])!==JSON.stringify(value))
                branchConflicts.push({viewId:view.id,displayId:canonical.id,keptBranchId:previous.id,
                  mergedBranchId:branch.id,property,kept:structuredClone(previous[property]),preserved:structuredClone(value)});
            }
            if(previous.id!==branch.id)branchConflicts.push({viewId:view.id,displayId:canonical.id,
              keptBranchId:previous.id,mergedBranchId:branch.id,semanticId:branch.semanticId,role:branch.role,
              participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId});
            continue;
          }
          const originalId=String(branch.id);
          let branchId=originalId,suffix=2;
          while(usedBranchIds.has(branchId))branchId=`${originalId}~${suffix++}`;
          const stored={...structuredClone(branch),id:branchId};
          branchByKey.set(branchKey,stored);usedBranchIds.add(branchId);
          branchIdMap.set(JSON.stringify([display.id,branch.id]),branchId);
          if(branchId!==originalId)branchConflicts.push({viewId:view.id,displayId:canonical.id,
            kind:'branch-id-collision',keptBranchId:branchId,mergedBranchId:originalId,semanticId:branch.semanticId,
            role:branch.role,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId});
        }
        for(const [key,value] of Object.entries(display)){
          if(['id','relationId','layerId','branches','mailuoVisibleSemanticIds'].includes(key))continue;
          if(!Object.hasOwn(canonical,key))canonical[key]=structuredClone(value);
          else if(JSON.stringify(canonical[key])!==JSON.stringify(value))
            displayConflicts.push({viewId:view.id,displayId:canonical.id,sourceDisplayId:display.id,
              property:key,kept:structuredClone(canonical[key]),preserved:structuredClone(value)});
        }
      }
      canonical.branches=[...branchByKey.values()].sort(byId);
      branchMaps.set(canonical.id,branchIdMap);
      // A newly fused pair may have lived in separate layers. Keep the
      // full binding on each occurrence so the user can later unpin it.
      const relation=rebuiltRelations.get(canonical.relationId);
      const complete=relation?completeSemanticBindings(canonical,relation):canonical;
      complete.branches.sort(byId);
      mergedDisplays.push(complete);
    }
    authored.relationDisplays=mergedDisplays;
    const styles=result.authoredStyles;
    if(styles&&typeof styles==='object'&&styles.format==='mailuo-authored-styles'&&styles.version===1){
      const edge=styles.edge;
      if(edge&&Array.isArray(edge.displays)){
        const mergedStyles=new Map<string,any>();
        for(const entry of edge.displays){
          const targetDisplayId=displayMaps.get(entry.displayId)??entry.displayId;
          const {displayId,style,branches,...extensions}=entry;
          const scope={viewId:view.id,displayId:targetDisplayId};
          const existing=mergeStyleValue(mergedStyles.get(targetDisplayId)??{displayId:targetDisplayId},extensions,scope) as typeof entry;
          if(style!==undefined)existing.style=mergeStyleValue(existing.style,style,scope);
          for(const branchStyle of entry.branches??[]){
            const mapped=branchMaps.get(targetDisplayId)?.get(JSON.stringify([entry.displayId,branchStyle.branchId]))??branchStyle.branchId;
            existing.branches??=[];
            const previous=existing.branches.find((item:any)=>item.branchId===mapped);
            if(!previous)existing.branches.push({...structuredClone(branchStyle),branchId:mapped});
            else{
              const {branchId,style,...other}=branchStyle;
              const context={...scope,branchId:mapped};
              existing.branches[existing.branches.indexOf(previous)]={...mergeStyleValue(previous,other,context) as object,
                style:mergeStyleValue(previous.style,style,context)};
            }
          }
          mergedStyles.set(targetDisplayId,existing);
        }
        edge.displays=[...mergedStyles.values()];
      }
    }
    return result;
  };
  const mergeStyleValue=(target:unknown,incoming:unknown,context:Record<string,unknown>):unknown=>{
    if(!incoming)return target;if(!target)return structuredClone(incoming);
    if(typeof target!=='object'||target===null||Array.isArray(target)||typeof incoming!=='object'||incoming===null||Array.isArray(incoming)){
      if(JSON.stringify(target)!==JSON.stringify(incoming))displayConflicts.push({...context,kept:structuredClone(target),preserved:structuredClone(incoming)});
      return target;
    }
    const merged={...(target as Record<string,unknown>)};
    for(const [key,value] of Object.entries(incoming as Record<string,unknown>)){
      if(!Object.hasOwn(merged,key))merged[key]=structuredClone(value);
      else if(JSON.stringify(merged[key])!==JSON.stringify(value))
        displayConflicts.push({...context,property:key,kept:structuredClone(merged[key]),preserved:structuredClone(value)});
    }
    return merged;
  };
  const remap=(value:unknown,key=''):unknown=>{
    if(Array.isArray(value)){
      if(key==='relationIds'||key.endsWith('RelationIds'))
        return [...new Set(value.map(item=>typeof item==='string'?(map.get(item)??item):remap(item)))];
      return value.map(item=>remap(item));
    }
    if(!value||typeof value!=='object')
      return (key==='relationId'||key.endsWith('RelationId'))&&typeof value==='string'?(map.get(value)??value):value;
    const source=value as Record<string,unknown>;
    return Object.fromEntries(Object.entries(source).map(([name,child])=>[
      name,remap(child,source.kind==='relation'&&name==='id'?'relationId':name)
    ]));
  };
  const rebuilt=structuredClone(pack);
  // A citation on a single original assertion must not become evidence for every merged assertion.
  const mergedIds=new Set(fusion.groups.map(group=>group.canonicalId));
  for(const citation of (rebuilt as PortablePack).citations??[]){
    const target=(citation as {target?:{kind:string;id:string;semanticId?:string}}|null)?.target;
    if(target?.kind!=='relation'||target.semanticId!==undefined)continue;
    const source=originalRelations.get(target.id),canonicalId=map.get(target.id);
    if(!source||!canonicalId||!mergedIds.has(canonicalId))continue;
    if(!source.mailuoSemantics)target.semanticId=semanticIdFor(source.id);
    else if(source.mailuoSemantics.items.length===1)target.semanticId=source.mailuoSemantics.items[0]!.id;
  }
  rebuilt.relations=fusion.relations;
  rebuilt.views=rebuilt.views.map(view=>remap(rebuildView(view)) as ViewDefinition);
  // Archived versions are historical snapshots. Only rewrite references in active documents.
  for(const key of Object.keys(rebuilt)){
    if(['format','formatVersion','id','schema','records','relations','sources','views','sourceVersions','contextVersions','mailuoRelationFusion'].includes(key))continue;
    (rebuilt as unknown as Record<string,unknown>)[key]=remap((rebuilt as Record<string,unknown>)[key],key);
  }
  (rebuilt as Record<string,unknown>).mailuoRelationFusion={...structuredClone(previousFusion),format:'mailuo-relation-fusion',version:1,seed,
    groups:fusion.relations.flatMap(relation=>{
      const sourceIds=relation.mailuoSemantics?.sourceRelationIds??[relation.id];
      return sourceIds.length>1?[{canonicalId:relation.id,sourceIds:[...sourceIds]}]:[];
    }),
    displayConflicts,branchConflicts};
  if(rebuilt.formatVersion==='0.5.1')importPack(rebuilt as unknown as PortablePack);
  else if(rebuilt.formatVersion==='0.5.2')await decodeWorkspaceV2(JSON.stringify(rebuilt));
  else if(rebuilt.formatVersion==='0.5.3')await decodeWorkspaceV3(JSON.stringify(rebuilt));
  else throw Error(`unsupported workspace format for relation rebuild: ${rebuilt.formatVersion}`);
  return rebuilt;
}

/** Archive is an external transport only; imported content is always schema-validated. */
export function exportPackArchive(pack:PortablePack,options:{preserveEmptyResources?:boolean}={}):Uint8Array {
  importPack(pack);
  const files={
    'manifest.json':JSON.stringify({format:'mailuo-archive',version:1,packId:pack.id}),
    'schema.json':JSON.stringify(pack.schema),
    'records.json':JSON.stringify(pack.records),
    'relations.json':JSON.stringify(pack.relations),
    'sources.json':JSON.stringify(pack.sources),
    'views.json':JSON.stringify(pack.views),
    ...(pack.organization?{'organization.json':JSON.stringify(pack.organization)}:{}),
    ...((pack.contextVersions?.length||options.preserveEmptyResources&&pack.contextVersions!==undefined)?{'context-versions.json':JSON.stringify(pack.contextVersions)}:{}),
    ...((pack.contexts?.length||options.preserveEmptyResources&&pack.contexts!==undefined)?{'contexts.json':JSON.stringify(pack.contexts)}:{})
  };
  return encodeZip(files);
}
export function importPackArchive(bytes:Uint8Array):ReturnType<typeof importPack> {
  const files=decodeZip(bytes);
  const required=['manifest.json','schema.json','records.json','relations.json','sources.json','views.json'];
  if(required.some(p=>!Object.prototype.hasOwnProperty.call(files,p)))throw Error('invalid archive contents');
  if(Object.keys(files).some(p=>!required.includes(p)&&p!=='contexts.json'&&p!=='organization.json'&&p!=='context-versions.json'))throw Error('invalid archive contents');
  const manifest=JSON.parse(files['manifest.json']!);
  if(manifest.format!=='mailuo-archive'||manifest.version!==1||typeof manifest.packId!=='string')throw Error('invalid archive manifest');
  const pack:PortablePack={format:'mailuo-workspace',formatVersion:'0.5.1',id:manifest.packId,schema:JSON.parse(files['schema.json']!),records:JSON.parse(files['records.json']!),relations:JSON.parse(files['relations.json']!),sources:JSON.parse(files['sources.json']!),views:JSON.parse(files['views.json']!),organization:files['organization.json']!==undefined?JSON.parse(files['organization.json']):undefined,contextVersions:files['context-versions.json']!==undefined?JSON.parse(files['context-versions.json']):undefined,contexts:files['contexts.json']?JSON.parse(files['contexts.json']):undefined};
  return importPack(pack);
}

/** V2 carries exchange resources separately from historical records. */
export interface ExchangeFile {path:string;size:number;sha256:string;base64:string;}
export interface ExchangeDirectory {kind:'directory';directories:string[];files:ExchangeFile[];manifestSha256:string;}
export type ExchangeOrigin =
  | ExchangeDirectory
  | {kind:'workspace'|'schema'|'archive';name:string;size:number;sha256:string;base64:string};
export interface WorkspaceExchange {format:'mailuo-exchange';version:1;origin?:ExchangeOrigin;directory?:ExchangeDirectory;displacedRoot?:Record<string,unknown>;[key:string]:unknown;}
export type PortablePackV2=Omit<PortablePack,'formatVersion'> & {formatVersion:'0.5.2';exchange:WorkspaceExchange;[key:string]:unknown};
export type PortablePackV3=Omit<PortablePack,'formatVersion'> & {formatVersion:'0.5.3';exchange:WorkspaceExchange;[key:string]:unknown};
export interface DecodedWorkspaceV2 {
  /** The complete JSON value, including opaque schema and root fields. Persist this, not a reconstructed editor. */
  raw:PortablePackV2;
  id:string;
  editor:WorkspaceEditor;
  views:ViewDefinition[];
  contexts?:unknown[];
  contextVersions?:unknown[];
  organization?:DataOrganization;
}
export interface DecodedWorkspaceV3 extends Omit<DecodedWorkspaceV2,'raw'> {raw:PortablePackV3;}

/** Parse JSON without silently discarding duplicate keys or changing its numeric values. */
export function parseExactJson(text:string,label='JSON'):unknown {
  if(typeof text!=='string')throw Error(`invalid JSON in ${label}: expected text`);
  let parsed:unknown;try{parsed=JSON.parse(text);}catch(error){throw Error(`invalid JSON in ${label}: ${error instanceof Error?error.message:String(error)}`);}
  // Native serialization cannot reproduce duplicate keys or a lossy
  // numeric token. Internally generated JSON and newline-terminated files
  // usually match exactly. All other text follows the full token check.
  const normalized=JSON.stringify(parsed);
  if(text===normalized||text.length===normalized.length+1&&text.endsWith('\n')&&text.startsWith(normalized))return parsed;
  let at=0;
  const whitespace=()=>{while(at<text.length&&/\s/.test(text[at]!))at++;};
  const string=()=>{const start=at++;while(at<text.length){if(text[at]==='\\'){at+=2;continue;}if(text[at++]==='"')break;}return JSON.parse(text.slice(start,at)) as string;};
  function numberValue(token:string):string {
    const match=/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
    if(!match)return token;
    const fraction=match[3]??'',raw=(match[2]!+fraction).replace(/^0+/,'');
    if(!raw)return match[1]?'negative-zero':'zero';
    const digits=raw.replace(/0+$/,''),exponent=BigInt(match[4]??'0')-BigInt(fraction.length)+BigInt(raw.length-digits.length);
    return `${match[1]}${digits}e${exponent}`;
  }
  function value(path:string):void {
    whitespace();const c=text[at];
    if(c==='{'){
      at++;whitespace();const keys=new Set<string>();if(text[at]==='}'){at++;return;}
      while(true){whitespace();const key=string();if(keys.has(key))throw Error(`duplicate JSON key ${JSON.stringify(key)} in ${label} at ${path}`);keys.add(key);whitespace();at++;value(`${path}[${JSON.stringify(key)}]`);whitespace();if(text[at++]==='}')break;}
    }else if(c==='['){
      at++;whitespace();if(text[at]===']'){at++;return;}let index=0;
      while(true){value(`${path}[${index++}]`);whitespace();if(text[at++]===']')break;}
    }else if(c==='"')string();
    else{
      const start=at;while(at<text.length&&!/[\s,\]}]/.test(text[at]!))at++;
      const token=text.slice(start,at);
      if(/^-?\d/.test(token)){
        const number=Number(token),roundtrip=JSON.stringify(number);
        if(!Number.isFinite(number)||numberValue(token)!==numberValue(roundtrip))throw Error(`JSON number cannot be preserved in ${label} at ${path}: ${token}`);
      }
    }
  }
  value('$');return parsed;
}

function checkJsonValue(value:unknown,path:string,seen:Set<object>):void {
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'){if(!Number.isFinite(value)||Object.is(value,-0))throw Error(`${path} contains a non-preservable number`);return;}
  if(typeof value!=='object')throw Error(`${path} is not a JSON value`);
  if(seen.has(value))throw Error(`${path} contains a cycle`);
  if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error(`${path} is not a JSON object`);
  seen.add(value);
  if(Array.isArray(value))for(let i=0;i<value.length;i++){if(!Object.hasOwn(value,i))throw Error(`${path}[${i}] is missing`);checkJsonValue(value[i],`${path}[${i}]`,seen);}
  else for(const [key,item] of Object.entries(value))checkJsonValue(item,`${path}[${JSON.stringify(key)}]`,seen);
  seen.delete(value);
}

export function safeExchangePath(path:unknown):string {
  if(typeof path!=='string'||!path||path.startsWith('/')||path.includes('\\')||/[\x00-\x1f:*?"<>|]/.test(path)||
    path.split('/').some(part=>!part||part==='.'||part==='..'||/[ .]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw Error(`unsafe exchange path: ${String(path)}`);
  return path;
}
function bytesFromBase64(raw:unknown,label:string):Uint8Array {
  return decodeBase64(raw,`invalid base64: ${label}`,`non-canonical base64: ${label}`);
}
export function decodeExchangeBytes(raw:string,label='resource'):Uint8Array{return bytesFromBase64(raw,label);}
async function checkBytes(entry:{size?:unknown;sha256?:unknown;base64?:unknown},label:string):Promise<void>{
  if(!Number.isSafeInteger(entry.size)||Number(entry.size)<0||typeof entry.sha256!=='string'||!/^[0-9a-f]{64}$/.test(entry.sha256))throw Error(`invalid resource descriptor: ${label}`);
  const bytes=bytesFromBase64(entry.base64,label);
  if(bytes.length!==entry.size)throw Error(`resource size mismatch: ${label}`);
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes as Uint8Array<ArrayBuffer>))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if(hash!==entry.sha256)throw Error(`resource checksum mismatch: ${label}`);
}
async function validateExchange(exchange:unknown):Promise<void>{
  if(!exchange||typeof exchange!=='object'||Array.isArray(exchange))throw Error('workspace.exchange must be an object');
  const e=exchange as WorkspaceExchange;
  if(e.format!=='mailuo-exchange'||e.version!==1)throw Error('unsupported workspace.exchange');
  if(e.displacedRoot!==undefined&&(!e.displacedRoot||typeof e.displacedRoot!=='object'||Array.isArray(e.displacedRoot)))throw Error('invalid exchange.displacedRoot');
  if(e.origin!==undefined)await validateOrigin(e.origin);
  if(e.directory!==undefined){if(e.directory.kind!=='directory')throw Error('invalid exchange.directory');await validateOrigin(e.directory);}
}
async function validateOrigin(origin:ExchangeOrigin):Promise<void>{
  if(!origin||typeof origin!=='object'||Array.isArray(origin))throw Error('invalid exchange.origin');
  if(origin.kind==='directory'){
    if(!Array.isArray(origin.directories)||!Array.isArray(origin.files))throw Error('invalid directory origin');
    const names=new Map<string,string>();
    function add(path:unknown,kind:string):string{
      const p=safeExchangePath(path),key=p.normalize('NFC').toLowerCase();
      if(names.has(key))throw Error(`duplicate or colliding exchange path: ${p} and ${names.get(key)}`);
      names.set(key,p);return p;
    }
    for(const path of origin.directories)add(path,'directory');
    for(const file of origin.files){if(!file||typeof file!=='object'||Array.isArray(file))throw Error('invalid directory origin file');add(file.path,'file');await checkBytes(file,file.path);}
    const dirs=new Set(origin.directories.map(p=>p.normalize('NFC').toLowerCase()));
    for(const path of [...origin.directories,...origin.files.map(f=>f.path)]){
      const segments=path.split('/');segments.pop();
      if(segments.length&&!dirs.has(segments.join('/').normalize('NFC').toLowerCase()))throw Error(`missing parent directory in exchange: ${path}`);
    }
    const manifest=origin.files.find(f=>f.path==='manifest.json');
    if(!manifest||typeof origin.manifestSha256!=='string'||origin.manifestSha256!==manifest.sha256)throw Error('missing or mismatched original manifest.json');
  }else if(origin.kind==='workspace'||origin.kind==='schema'||origin.kind==='archive'){
    if(typeof origin.name!=='string'||!origin.name||origin.name.includes('/')||origin.name.includes('\\'))throw Error('invalid source filename');
    await checkBytes(origin,`origin ${origin.name}`);
  }else throw Error('unsupported exchange.origin kind');
}

async function decodeParsedWorkspace<T extends PortablePackV2|PortablePackV3>(raw:T,allowIncomplete:boolean){
  const graph=await validateParsedWorkspace(raw,allowIncomplete,true);
  return {...editablePack(raw,graph,allowIncomplete),raw};
}
/** Validate V2 while preserving the raw JSON alongside the editor projection. */
export async function decodeWorkspaceV2(text:string):Promise<DecodedWorkspaceV2>{
  return decodeParsedWorkspace(parseExactJson(text,'workspace') as PortablePackV2,false);
}
export async function decodeWorkspaceV3(text:string):Promise<DecodedWorkspaceV3>{
  return decodeParsedWorkspace(parseExactJson(text,'workspace') as PortablePackV3,true);
}
/** Read the validated display projection without constructing an editable
 * graph and its history. The raw exchange document stays isolated from all
 * display data, including view extensions and nested relation roles. */
export async function decodeWorkspaceProjectionV3(text:string){
  const raw=parseExactJson(text,'workspace') as PortablePackV3;
  // Reparse the very same checked text to detach the display in one native
  // pass. Bound the extra parse for documents with large embedded resources;
  // the existing selective clones avoid duplicating those resources.
  const display=text.length<=1024*1024?JSON.parse(text) as PortablePackV3:undefined;
  const contexts=display?display.contexts:structuredClone(raw?.contexts);
  const contextVersions=display?display.contextVersions:structuredClone(raw?.contextVersions);
  const graph=await validateParsedWorkspace(raw,true,!display,{contexts,contextVersions});
  const snapshot:GraphSnapshot=display?{records:new Map(display.records.map(item=>[item.id,item])),
    relations:new Map(display.relations.map(item=>[item.id,item])),
    sources:new Map(display.sources.map(item=>[item.id,item])),revision:0}:structuredClone(graph.snapshot);
  return {id:raw.id,raw,views:display?display.views:graph.views,snapshot,schema:graph.schema.toJSON(),
    contexts,contextVersions,organization:display?display.organization:structuredClone(raw.organization),
    validatedContexts:graph.validatedContexts,validatedContextVersions:graph.validatedContextVersions};
}
/** Same V3 domain checks as decodeWorkspaceV3, without creating a new editor. */
export async function validateWorkspaceV3Json(text:string):Promise<void>{
  await validateParsedWorkspace(parseExactJson(text,'workspace') as PortablePackV3,true,false);
}
/**
 * Validate a private, already-frozen JSON value, without turning the whole
 * tree into text and parsing it again. File and public command inputs still
 * go through their own exact-text and capture boundaries.
 */
export async function validateFrozenWorkspaceV3(value:unknown):Promise<void>{
  assertFrozenJsonData(value);
  await validateParsedWorkspace(value as PortablePackV3,true,false);
}
/**
 * A single history traversal owns this validator. Neither the registry nor
 * the proof of a view's shape can pass into an editor or another read.
 */
export function createFrozenWorkspaceValidatorV3(){
  const read=createFrozenReadPass();
  return async (value:unknown):Promise<void>=>{
    await read(value,false);
  };
}

function createFrozenReadPass(){
  const checks:ValidationPass={views:new WeakSet(),exchanges:new WeakSet()};
  return async (value:unknown,project:boolean)=>{
    assertFrozenJsonData(value);
    const raw=value as PortablePackV3;
    const resources=project?{contexts:structuredClone(raw?.contexts),contextVersions:structuredClone(raw?.contextVersions)}:undefined;
    const graph=await validateParsedWorkspace(raw,true,false,resources,checks);
    const {schema,snapshot}=graph;
    // Replace the previous proof only after the whole document passed.
    // A concurrent call may already have installed a different registry.
    if(checks.registry?.value===schema){
      const {records,relations,sources,views,contexts,contextVersions}=value as PortablePackV3;
      checks.registry.checked={snapshot,collections:{records,relations,sources,views},contexts,contextVersions};
    }
    return {graph,resources};
  };
}

/** A session may feed verified immutable revisions to the same decoder.
 * Only row values are shared. Mutable maps, view extensions, presentation
 * inputs, schema and research documents are private to each projection.
 * The raw exchange document stays with the caller, outside this index. */
export function createFrozenWorkspaceProjectionReaderV3(){
  const read=createFrozenReadPass();
  return async (value:unknown)=>{
    const {graph,resources}=await read(value,true);
    const {schema,snapshot,views,validatedContexts,validatedContextVersions}=graph;
    const raw=value as PortablePackV3;
    return {id:raw.id,views:structuredClone(views),schema:schema.toJSON(),
      snapshot:{records:new Map(snapshot.records),relations:new Map(snapshot.relations),
        sources:new Map(snapshot.sources),revision:snapshot.revision},
      contexts:resources?.contexts,contextVersions:resources?.contextVersions,organization:structuredClone(raw.organization),
      validatedContexts,validatedContextVersions};
  };
}
/** Explicit dispatcher for a project container's current workspace resource. */
export async function decodeWorkspaceVersioned(text:string):Promise<DecodedWorkspaceV2|DecodedWorkspaceV3>{
  const value=parseExactJson(text,'workspace');
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('unsupported workspace');
  const version=(value as Record<string,unknown>).formatVersion;
  if(version==='0.5.2')return decodeParsedWorkspace(value as PortablePackV2,false);
  if(version==='0.5.3')return decodeParsedWorkspace(value as PortablePackV3,true);
  throw Error('unsupported workspace version');
}
// Private to the exact-text decoders above. JSON.parse creates a fresh,
// acyclic tree of plain data. parseExactJson also rejects duplicate keys,
// -0 and numbers that cannot round-trip. Keep the recursive JS value check
// on object/encoder entry points, where the caller supplies the tree.
async function validateParsedWorkspace(raw:PortablePackV2|PortablePackV3,allowIncomplete:boolean,detachViews:boolean,
  contextCopy?:{contexts?:unknown[];contextVersions?:unknown[]},checks:ValidationPass={views:new WeakSet()}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.format!=='mailuo-workspace'||raw.formatVersion!==(allowIncomplete?'0.5.3':'0.5.2'))
    throw Error(allowIncomplete?'unsupported V3 workspace':'unsupported V2 workspace');
  for(const key of ['records','relations','sources','views'] as const){
    if(!Array.isArray(raw[key]))throw Error(`workspace.${key} must be an array`);
    if(checks.registry?.checked?.collections[key]===raw[key])continue;
    for(const [i,item] of raw[key].entries())if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.id!=='string'||!item.id.trim())throw Error(`workspace.${key}[${i}].id must be a non-empty string`);
  }
  // Research resources stay opaque to exchange: only the container type is checked here,
  // their structure belongs to the workspace layer. The raw JSON keeps them verbatim.
  for(const key of ['contexts','contextVersions','sourceVersions','citations'] as const)if(raw[key]!==undefined&&!Array.isArray(raw[key]))throw Error(`workspace.${key} must be an array`);
  // Exchange checks are local to the resource tree. A frozen read pass
  // never needs to decode and hash identical attachments a second time.
  if(!checks.exchanges?.has(raw.exchange)){
    await validateExchange(raw.exchange);
    checks.exchanges?.add(raw.exchange);
  }
  // Existing graph validation is used without changing the old importer's version contract.
  const graph=validatePackData(raw,allowIncomplete,detachViews,checks);
  if(allowIncomplete&&checks.registry?.checked?.collections.views!==raw.views)for(const view of graph.views){
    const display=view.authoredDisplay;
    // validatePackData already checked every authored display on these same
    // views. Only test the marker again before inspecting layer depth.
    if(Object.hasOwn(view,'authoredDisplay')&&isAuthoredDisplayMarker(display)){
      const issues=inspectAuthoredLayerDepths(display as unknown as AuthoredDisplayConfig).issues;
      if(issues.length)throw Error(`view ${view.id}: invalid authored layer depth: ${JSON.stringify(issues)}`);
    }
  }
  const {snapshot,schema,referenceRows}=graph;
  const fields=checks.registry?.fields??schema,prior=checks.registry?.checked;
  if(referenceRows){
    if(referenceRows.records.length||referenceRows.relations.length)validateRowFieldReferences(snapshot,fields,referenceRows);
  }else validateGraphFieldReferences(snapshot,fields);
  const contexts=contextCopy?contextCopy.contexts:raw.contexts;
  const contextVersions=contextCopy?contextCopy.contextVersions:raw.contextVersions;
  // A display decoder always needs its own parsed copies. A history pass
  // only verifies the private document and may carry forward a valid check.
  let validatedContexts:ReturnType<typeof parseResearchContextDocuments>|undefined;
  if(contexts!==undefined&&(contextCopy||!referenceRows||prior?.contexts!==contexts)){
    const refs={recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys())};
    validatedContexts=parseResearchContextDocuments(contexts,refs);
  }
  let validatedContextVersions:ReturnType<typeof parseResearchContextVersion>[]|undefined;
  if(raw.contextVersions!==undefined&&(contextCopy||prior?.contextVersions!==raw.contextVersions)){
    const seen=new Set<string>();
    if(contextCopy)validatedContextVersions=[];
    for(const doc of contextVersions!){const item=parseResearchContextVersion(doc),key=JSON.stringify([item.context.id,item.context.version]);if(seen.has(key))throw Error(`duplicate context version: ${key}`);seen.add(key);validatedContextVersions?.push(item);}
  }
  return {...graph,validatedContexts,validatedContextVersions};
}

export async function encodePackArchiveV2(raw:PortablePackV2):Promise<Uint8Array>{
  checkJsonValue(raw,'workspace',new Set());
  const text=JSON.stringify(raw);
  const decoded=await decodeWorkspaceV2(text);
  const bytes=encodeZip({'manifest.json':JSON.stringify({format:'mailuo-archive',version:2,packId:decoded.raw.id}),'workspace.json':text});
  // Re-read under the same limits as the decoder before returning an archive.
  await decodePackArchiveV2(bytes);
  return bytes;
}
export async function decodePackArchiveV2(bytes:Uint8Array):Promise<DecodedWorkspaceV2>{
  const files=decodeZip(bytes);
  const count=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint16(bytes.byteLength-12,true);
  if(Object.keys(files).length!==count)throw Error('archive contains an entry that cannot be represented safely');
  for(const key of Object.keys(files))if(!['manifest.json','workspace.json'].includes(key))throw Error(`unsupported archive resource: ${key}`);
  if(files['manifest.json']===undefined||files['workspace.json']===undefined)throw Error('missing V2 archive manifest.json or workspace.json');
  const manifest=parseExactJson(files['manifest.json'],'archive manifest.json') as Record<string,unknown>;
  if(!manifest||manifest.format!=='mailuo-archive'||manifest.version!==2||typeof manifest.packId!=='string')throw Error('unsupported V2 archive manifest');
  for(const key of Object.keys(manifest))if(!['format','version','packId'].includes(key))throw Error(`unsupported archive manifest field: ${key}`);
  const result=await decodeWorkspaceV2(files['workspace.json']);
  if(result.raw.id!==manifest.packId)throw Error('archive packId does not match workspace.id');
  return result;
}

/** Explicit copy migration: the source object, exchange origin and attachments remain unchanged. */
export async function migrateWorkspaceV2ToV3(value:unknown):Promise<PortablePackV3>{
  checkJsonValue(value,'workspace',new Set());
  const {raw}=await decodeWorkspaceV2(JSON.stringify(value));
  const snapshot=raw.mailuoLocalSnapshot;
  if(snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot)&&(snapshot as Record<string,unknown>).format==='mailuo-local-snapshot-session')
    throw Error('named snapshot must be restored by the browser before migration');
  for(const relation of raw.relations)if(Object.hasOwn(relation,'mailuoRelationCompletion'))
    throw Error(`relation ${relation.id}: completion marker field is occupied by legacy data`);
  for(const view of raw.views){
    const display=inspectAuthoredDisplay(view);
    if(display.status==='authored')for(const layer of display.config.layers)
      if(Object.hasOwn(layer,AUTHORED_LAYER_DEPTH_KEY))throw Error(`view ${view.id}, layer ${layer.id}: depth field is occupied by legacy data`);
  }
  const next={...structuredClone(raw),formatVersion:'0.5.3' as const};
  return (await decodeWorkspaceV3(JSON.stringify(next))).raw;
}
/** Downgrade is allowed only when no V3 completion state would be lost. */
export async function migrateWorkspaceV3ToV2(value:unknown):Promise<PortablePackV2>{
  checkJsonValue(value,'workspace',new Set());
  const {raw}=await decodeWorkspaceV3(JSON.stringify(value));
  const snapshot=raw.mailuoLocalSnapshot;
  if(snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot)&&(snapshot as Record<string,unknown>).format==='mailuo-local-snapshot-session')
    throw Error('named snapshot must be restored by the browser before migration');
  if(raw.relations.some(relation=>Object.hasOwn(relation,'mailuoRelationCompletion')))
    throw Error('incomplete relations cannot be downgraded to V2');
  for(const view of raw.views){
    const display=inspectAuthoredDisplay(view);
    if(display.status==='authored'&&display.config.layers.some(layer=>Object.hasOwn(layer,AUTHORED_LAYER_DEPTH_KEY)))
      throw Error(`view ${view.id}: authored layer depth cannot be downgraded to V2`);
  }
  const next={...structuredClone(raw),formatVersion:'0.5.2' as const};
  return (await decodeWorkspaceV2(JSON.stringify(next))).raw;
}

/** V3 keeps the existing archive family and gives old archive readers an explicit version boundary. */
export async function encodePackArchiveV3(raw:PortablePackV3):Promise<Uint8Array>{
  checkJsonValue(raw,'workspace',new Set());
  const text=JSON.stringify(raw),decoded=await decodeWorkspaceV3(text);
  const bytes=encodeZip({'manifest.json':JSON.stringify({format:'mailuo-archive',version:3,packId:decoded.raw.id}),'workspace.json':text});
  await decodePackArchiveV3(bytes);return bytes;
}
export async function decodePackArchiveV3(bytes:Uint8Array):Promise<DecodedWorkspaceV3>{
  const files=decodeZip(bytes);
  const count=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint16(bytes.byteLength-12,true);
  if(Object.keys(files).length!==count)throw Error('archive contains an entry that cannot be represented safely');
  for(const key of Object.keys(files))if(!['manifest.json','workspace.json'].includes(key))throw Error(`unsupported archive resource: ${key}`);
  if(files['manifest.json']===undefined||files['workspace.json']===undefined)throw Error('missing V3 archive manifest.json or workspace.json');
  const manifest=parseExactJson(files['manifest.json'],'archive manifest.json') as Record<string,unknown>;
  if(!manifest||manifest.format!=='mailuo-archive'||manifest.version!==3||typeof manifest.packId!=='string')throw Error('unsupported V3 archive manifest');
  for(const key of Object.keys(manifest))if(!['format','version','packId'].includes(key))throw Error(`unsupported archive manifest field: ${key}`);
  const result=await decodeWorkspaceV3(files['workspace.json']);
  if(result.raw.id!==manifest.packId)throw Error('archive packId does not match workspace.id');
  return result;
}

/** Version dispatch suitable for a ProjectBytesValidator; older archive support stays available. */
export async function decodePackArchiveVersioned(bytes:Uint8Array){
  const files=decodeZip(bytes),manifest=files['manifest.json']===undefined?undefined:parseExactJson(files['manifest.json'],'archive manifest.json');
  if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw Error('invalid archive manifest');
  const version=(manifest as Record<string,unknown>).version;
  if(version===1)return {version:1 as const,...importPackArchive(bytes)};
  if(version===2)return {version:2 as const,...await decodePackArchiveV2(bytes)};
  if(version===3)return {version:3 as const,...await decodePackArchiveV3(bytes)};
  throw Error('unsupported archive version');
}

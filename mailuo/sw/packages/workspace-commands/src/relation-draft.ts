import type {EditOperation} from '../../command-engine/src/index.js';
import type {RelationEntity} from '../../core-model/src/index.js';
import {sameValue} from './value-equality.js';

type RelationUpsert=Extract<EditOperation,{type:'relation.upsert'}>;
type Group='fields'|'roles';
export type DraftValue={present:false}|{present:true;value:unknown};
export interface RelationDraftDifference {
  group:Group;
  key:string;
  baseline:DraftValue;
  latest:DraftValue;
  draft:DraftValue;
  externalChanged:boolean;
  draftChanged:boolean;
  conflict:boolean;
}
export interface RelationDraftChoice {
  group:Group;
  key:string;
  use:'latest'|'draft';
  seenLatest:DraftValue;
  seenDraft:DraftValue;
}
export type RelationDraftPlan=
  | {status:'unavailable';reason:'deleted'|'type-changed'}
  | {status:'conflict';differences:RelationDraftDifference[];unresolved:RelationDraftDifference[]}
  | {status:'ready';differences:RelationDraftDifference[];operation?:RelationUpsert};

function read(resource:Record<string,unknown>,key:string):DraftValue{
  return Object.hasOwn(resource,key)?{present:true,value:resource[key]}:{present:false};
}

/** Plan a reapply against the latest saved relation. Choices only apply to the values shown to the author. */
export function prepareRelationDraft(
  baseline:RelationEntity,
  latest:RelationEntity|undefined,
  draft:RelationEntity,
  choices:readonly RelationDraftChoice[]=[],
):RelationDraftPlan{
  if(draft.id!==baseline.id||latest&&latest.id!==baseline.id)throw Error('relation draft ID does not match its baseline');
  if(!latest)return {status:'unavailable',reason:'deleted'};
  if([latest,draft].some(relation=>relation.typeId!==baseline.typeId||relation.schemaVersion!==baseline.schemaVersion))
    return {status:'unavailable',reason:'type-changed'};

  const choicesByKey=new Map(choices.map(choice=>[JSON.stringify([choice.group,choice.key]),choice]));
  if(choicesByKey.size!==choices.length)throw Error('duplicate relation draft choice');
  const differences:RelationDraftDifference[]=[];
  const unresolved:RelationDraftDifference[]=[];

  function merge<T>(group:Group,baseValues:Record<string,T>,savedValues:Record<string,T>,draftValues:Record<string,T>):Record<string,T>{
    const keys=new Set([...Object.keys(savedValues),...Object.keys(baseValues),...Object.keys(draftValues)]);
    const entries:[string,T][]=[];
    for(const key of keys){
      const base=read(baseValues,key),saved=read(savedValues,key),edited=read(draftValues,key);
      const externalChanged=!sameValue(saved,base),draftChanged=!sameValue(edited,base);
      const conflict=externalChanged&&draftChanged&&!sameValue(saved,edited);
      let result=draftChanged?edited:saved;
      if(externalChanged||draftChanged){
        const difference={group,key,baseline:base,latest:saved,draft:edited,externalChanged,draftChanged,conflict};
        differences.push(difference);
        if(conflict){
          const choice=choicesByKey.get(JSON.stringify([group,key]));
          if(!choice||(choice.use!=='latest'&&choice.use!=='draft')||!sameValue(choice.seenLatest,saved)||!sameValue(choice.seenDraft,edited))unresolved.push(difference);
          else result=choice.use==='draft'?edited:saved;
        }
      }
      if(result.present)entries.push([key,result.value as T]);
    }
    return Object.fromEntries(entries);
  }

  const fields=merge('fields',baseline.fields,latest.fields,draft.fields);
  const roles=merge('roles',baseline.roles,latest.roles,draft.roles);
  if(unresolved.length)return structuredClone({status:'conflict',differences,unresolved});
  if(sameValue(fields,latest.fields)&&sameValue(roles,latest.roles))return structuredClone({status:'ready',differences});
  return structuredClone({
    status:'ready',
    differences,
    operation:{type:'relation.upsert',expectedRevision:latest.revision??0,value:{...latest,fields,roles}},
  });
}

import type {ID, RecordEntity, RelationEntity, RelationTypeDefinition} from '../../core-model/src/index.js';
import {declaredSourceIds} from '../../core-model/src/source-references.js';
import type {ActivityIndex, HistoricalActivity} from './types.js';

/**
 * Historical activities are existing records of schema-declared activity types. This index derives
 * participants/inputs/outputs from multi-role relations and fields without copying any record.
 */
export function buildActivityIndex(
  records:ReadonlyMap<ID,RecordEntity>,
  relations:readonly RelationEntity[],
  activityTypeIds:Iterable<string>,
  fieldRoles:{dateField?:string;inputField?:string;outputField?:string;sourceField?:string}={},
  relationTypes:readonly RelationTypeDefinition[]=[],
):ActivityIndex{
  const activityTypes=new Set(activityTypeIds);
  const byRecordId=new Map<ID,HistoricalActivity>();
  for(const record of records.values()){
    if(!activityTypes.has(record.typeId))continue;
    byRecordId.set(record.id,{
      recordId:record.id,typeId:record.typeId,participants:[],inputs:[],outputs:[],sourceIds:[],
      timeHint:typeof record.fields[fieldRoles.dateField??'date_hint']==='string'?String(record.fields[fieldRoles.dateField??'date_hint']):undefined,
    });
  }
  for(const relation of relations){
    const roles=Object.entries(relation.roles);
    for(const [role,ids] of roles){
      for(const id of ids){
        const activity=byRecordId.get(id);
        if(!activity)continue;
        const others:ID[]=[];
        for(const [otherRole,otherIds] of roles){
          if(otherRole===role)continue;
          others.push(...otherIds);
        }
        const existing=activity.participants.find(item=>item.role===role);
        if(existing)existing.recordIds.push(...others);
        else activity.participants.push({role,recordIds:[...new Set(others)]});
      }
    }
    for(const id of Object.values(relation.roles).flat()){
      const activity=byRecordId.get(id);
      if(!activity)continue;
      const type=relationTypes.find(item=>item.id===relation.typeId);
      activity.sourceIds.push(...declaredSourceIds(relation.fields,type?.fields??[],relation.typeId));
    }
  }
  // Stable deduplication and deterministic ordering.
  for(const activity of byRecordId.values()){
    activity.participants=activity.participants.map(item=>({role:item.role,recordIds:[...new Set(item.recordIds)]})).sort((left,right)=>left.role.localeCompare(right.role));
    activity.sourceIds=[...new Set(activity.sourceIds)];
  }
  return {activityTypeIds:activityTypes,byRecordId};
}

export function activityOf(index:ActivityIndex,id:ID):HistoricalActivity|undefined{
  return index.byRecordId.get(id);
}

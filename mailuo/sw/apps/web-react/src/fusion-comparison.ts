import type {AuthoredViewNodeDisplay, RelationEntity, RelationSemantic, RelationSemantics, RelationTypeDefinition, TypeDefinition} from '../../../packages/core-model/src/index.js';
import {declaredSourceIds} from '../../../packages/core-model/src/source-references.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';

const commonFields=new Map([
  ['name','名称'],['title','标题'],['description','说明'],['note','备注'],['friend','好友'],['date_hint','时间'],
  ['date','日期'],['alias','别名'],['source_id','来源'],['source_ids','来源']
]);

/** Keep field identities untouched. Disambiguate the final labels, including fallback labels. */
export function fusionRecordTypes(types:TypeDefinition[],labelField:string):TypeDefinition[]{
  return types.map(type=>{
    const names=type.fields.map((field,index)=>field.label?.trim()||commonFields.get(field.id)||
      (field.id===labelField?'名称':/^(field\.|[a-f\d]{8}-)/i.test(field.id)?`字段 ${index+1}`:field.id));
    return {...type,fields:type.fields.map((field,index)=>{
      const label=names[index];
      if(names.indexOf(label)===names.lastIndexOf(label))return {...field,label};
      const number=names.slice(0,index+1).filter(name=>name===label).length;
      return {...field,label:`${label}（同名字段第 ${number} 项）`};
    })};
  });
}

const shapes=new Map([['circle','圆形'],['square','方形'],['diamond','菱形'],['triangle','三角形']]);
export const shapeName=(shape:string)=>shapes.get(shape)??shape;

const commonRoles=new Map([['member','成员'],['left','左侧'],['right','右侧']]);
export const fusionRole=(role:string,label?:string)=>roleLabel(role,label?.trim()||commonRoles.get(role));

export function fusionPosition(node:AuthoredViewNodeDisplay){
  const {position,fixed}=node;
  if(!position)return '未指定坐标';
  return `(${position.x}, ${position.y})${fixed?' · 固定':''}`;
}

export type RelationChange={
  id:string;relation:RelationEntity;
  before:RelationEntity['roles'];after:RelationEntity['roles'];
  semanticsBefore?:RelationSemantics;semanticsAfter?:RelationSemantics;
};

function assertions(relation:RelationEntity,roles=relation.roles,semantics=relation.mailuoSemantics):RelationSemantic[]{
  if(semantics?.items.length)return semantics.items;
  return [{id:relation.id,relationTypeId:relation.typeId,schemaVersion:relation.schemaVersion,roles,fields:relation.fields}];
}

/** A relation is one link. Each assertion owns its own type, roles and sources. */
export function fusionMeanings(relation:RelationEntity,types:ReadonlyMap<string,RelationTypeDefinition>,change?:RelationChange){
  const original=assertions(relation,change?.before,change?.semanticsBefore);
  return assertions(relation,change?.after,change?.semanticsAfter).map(item=>{
    const type=types.get(item.relationTypeId);
    const prior=original.find(x=>x.id===item.id);
    const fields=type?.fields??[];
    const sources=[...new Set([...(item.sourceIds??[]),...declaredSourceIds(item.fields,fields)])];
    const description=[item.fields.alias,item.fields.description].find(value=>typeof value==='string'&&value.trim()) as string|undefined;
    const roles=[...new Set([...Object.keys(type?.roles??{}),...Object.keys(item.roles)])]
      .filter(role=>item.roles[role]?.length||prior?.roles[role]?.length)
      .map(role=>({
        role,label:fusionRole(role,type?.roles[role]?.label),
        before:prior?.roles[role]??[],after:item.roles[role]??[]
      }));
    return {id:item.id,name:type?.label?.trim()||description||'关系',description,sources,roles};
  });
}

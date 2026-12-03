import type {FieldDefinition,GraphSnapshot,RecordEntity,TypeDefinition} from '../../../packages/core-model/src/index.js';
import {readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {declaredSourceIds,sourceReferenceKind} from '../../../packages/core-model/src/source-references.js';

function usableUrl(value:unknown):string|undefined{
  if(typeof value!=='string'||!value.trim())return;
  try{const url=new URL(value.trim());return url.protocol==='https:'||url.protocol==='http:'?url.href:undefined;}catch{return;}
}
function fieldValue(field:FieldDefinition,value:unknown,recordName:(id:string)=>string):string{
  if(field.dataType==='record-reference'&&typeof value==='string')return recordName(value);
  if(typeof value==='boolean')return value?'是':'否';
  if(typeof value==='string'||typeof value==='number')return String(value);
  return JSON.stringify(value);
}

export function RecordReading({record,type,snapshot,labelField,recordName,sourceName}:{
  record:RecordEntity;type?:TypeDefinition;snapshot:GraphSnapshot;labelField:string;
  recordName:(id:string)=>string;sourceName:(id:string)=>string;
}){
  const definitions=type?.fields??[],fieldSources=record.mailuoFieldSources===undefined?undefined:readFieldSources(record.mailuoFieldSources,definitions);
  const fields=definitions.filter(field=>field.id!==labelField&&!sourceReferenceKind(field)).flatMap(field=>{
    if(!Object.hasOwn(record.fields,field.id))return [];
    const value=record.fields[field.id];if(value===undefined||value===null||typeof value==='string'&&!value.trim())return [];
    return [{field,value:fieldValue(field,value,recordName)}];
  });
  const recordSources=[...new Set(declaredSourceIds(record.fields,definitions))];
  const references=new Map<string,{fields:string[];record:boolean}>();
  for(const entry of fieldSources?.fields??[]){
    const field=definitions.find(item=>item.id===entry.fieldId),base=field?.label?.trim()||entry.fieldId;
    const label=definitions.filter(item=>(item.label?.trim()||item.id)===base).length>1?`${base}（${entry.fieldId}）`:base;
    for(const id of entry.sourceIds){const item=references.get(id)??{fields:[],record:false};if(!item.fields.includes(label))item.fields.push(label);references.set(id,item);}
  }
  for(const id of recordSources){const item=references.get(id)??{fields:[],record:false};item.record=true;references.set(id,item);}
  function sources(){
    return <ul className="record-reading__sources">{[...references].map(([id,usage])=>{
      const source=snapshot.sources.get(id),url=usableUrl(source?.url)??usableUrl(source?.uri);
      return <li key={id}>{source?(url?<a href={url} target="_blank" rel="noreferrer">{sourceName(id)} ↗</a>:<span>{sourceName(id)} · 无网址</span>):<span>找不到来源：{id}</span>}
        <small>{[usage.fields.length?`依据字段：${usage.fields.join('、')}`:'',usage.record?'记录来源':''].filter(Boolean).join(' · ')}</small>
        {typeof source?.archive_id==='string'&&source.archive_id.trim()&&<small>{source.archive_id}</small>}
        {typeof source?.note==='string'&&source.note.trim()&&<small>{source.note}</small>}
      </li>;
    })}</ul>;
  }
  return <section className="record-reading" aria-label="记录内容">
    {fields.map(({field,value})=><div className="record-reading__field" key={field.id}>
      <h3>{field.label?.trim()||field.id}</h3><p>{value}</p>
    </div>)}
    {!!references.size&&<div className="record-reading__field"><h3>来源</h3>{sources()}</div>}
    {record.mailuoFieldSources!==undefined&&!fieldSources&&<p role="status">字段来源信息无法读取。</p>}
  </section>;
}

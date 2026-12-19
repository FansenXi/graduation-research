import {useState} from 'react';
import type {RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {completeFields,FieldDefinitionEditor,type EditableField} from './FieldDefinitionEditor';
import type {ReferenceOption} from './ReferenceSelect';
import './relation-schema.css';

type RoleDraft={key:number;id:string;name:string;min:string;max:string;allowedTypes:string[]};
const newRole=(key:number,id=`role.${crypto.randomUUID()}`,name=''):RoleDraft=>({key,id,name,min:'1',max:'1',allowedTypes:[]});

export function RelationSchemaPanel({recordTypes,onPublish,onStructureChange}:{
  onStructureChange:()=>void;
  recordTypes:readonly ReferenceOption[];
  onPublish:(type:RelationTypeDefinition)=>void|Promise<void>;
}){
  const [label,setLabel]=useState('');
  const [roles,setRoles]=useState(()=>[newRole(0,'source','起点'),newRole(1,'target','终点')]);
  const [fields,setFields]=useState<EditableField[]>([]);
  const [error,setError]=useState('');
  const [publishing,setPublishing]=useState(false);
  function change(key:number,fields:Partial<RoleDraft>){
    setRoles(current=>current.map(role=>role.key===key?{...role,...fields}:role));
  }
  async function publish(){
    if(publishing)return;
    setPublishing(true);
    try{
      const title=label.trim();
      if(!title)throw Error('请填写关系类型名称。');
      if(!roles.length)throw Error('请添加至少一个角色。');
      const values=new Map<string,RelationTypeDefinition['roles'][string]>();
      const names=new Set<string>();
      for(const role of roles){
        const key=role.name.trim();
        if(!key||names.has(key))throw Error('请给每个角色填写不同的名称。');
        names.add(key);
        const min=Number(role.min);
        const max=role.max.trim()?Number(role.max):undefined;
        if(!role.min.trim()||!Number.isInteger(min)||min<0||(max!==undefined&&(!Number.isInteger(max)||max<min))){
          throw Error(`「${key}」的端点数量无效`);
        }
        values.set(role.id,{min,...(max!==undefined?{max}:{}),allowedTypes:role.allowedTypes,label:key});
      }
      await onPublish({id:`relation.${crypto.randomUUID()}`,label:title,version:1,roles:Object.fromEntries(values),fields:completeFields(fields)});
      setError('');
    }catch(problem){setError(String(problem));}finally{setPublishing(false);}
  }
  return <>
    <label className="field">关系类型名称<input value={label} onChange={event=>setLabel(event.target.value)}/></label>
    {roles.map((role,index)=>{
      const selected=new Set(role.allowedTypes);
      const allowed=recordTypes.filter(type=>selected.has(type.id)).map(type=>type.label).join('、');
      return <fieldset key={role.key} className="schema-role" aria-label={'角色 '+(index+1)}>
        <div className="schema-role-title">
          <label className="field">角色 {index+1} 名称<input value={role.name} onChange={event=>change(role.key,{name:event.target.value})}/></label>
          <button type="button" disabled={roles.length===1} aria-label={'移除角色 '+(index+1)} title="移除此角色"
            onClick={()=>{onStructureChange();setRoles(current=>current.filter(item=>item.key!==role.key));}}>×</button>
        </div>
        <label className="field">最少端点<input type="number" min="0" value={role.min} onChange={event=>change(role.key,{min:event.target.value})}/></label>
        <label className="field">最多端点<input type="number" min="0" value={role.max} placeholder="不限" onChange={event=>change(role.key,{max:event.target.value})}/></label>
        {!!recordTypes.length&&<details>
          <summary>允许的记录类型<span title={allowed||undefined}>{allowed||'不限'}</span></summary>
          <div className="schema-role-options">
            {recordTypes.map(type=><label key={type.id}>
              <input type="checkbox" checked={selected.has(type.id)} onChange={event=>{
                // Preserve the published type order used by a native multi-select.
                const enabled=event.target.checked;
                change(role.key,{allowedTypes:recordTypes.filter(option=>
                  option.id===type.id?enabled:selected.has(option.id)).map(option=>option.id)});
              }}/>{type.label}</label>)}
          </div>
        </details>}
      </fieldset>;
    })}
    <button type="button" onClick={()=>{onStructureChange();setRoles(current=>[...current,newRole(Math.max(...current.map(role=>role.key))+1)]);}}>添加角色</button>
    <FieldDefinitionEditor title="关系字段" addLabel="添加关系字段" fields={fields} onChange={next=>{
      if(next.length!==fields.length)onStructureChange();
      setFields(next);
    }}/>
    <button type="button" className="primary" disabled={publishing} onClick={()=>void publish()}>发布关系类型</button>
    {error&&<p role="alert">{error}</p>}
  </>;
}

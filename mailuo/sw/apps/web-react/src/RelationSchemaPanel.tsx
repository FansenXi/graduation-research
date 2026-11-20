import {useState} from 'react';
import type {RelationTypeDefinition,TypeDefinition} from '../../../packages/core-model/src/index.js';
import {completeFields,FieldDefinitionEditor,type EditableField} from './FieldDefinitionEditor';

type RoleDraft={key:number;name:string;min:string;max:string;allowedTypes:string[]};
const newRole=(key:number,name=''):RoleDraft=>({key,name,min:'1',max:'1',allowedTypes:[]});

export function RelationSchemaPanel({recordTypes,onPublish}:{
  recordTypes:TypeDefinition[];
  onPublish:(type:RelationTypeDefinition)=>void;
}){
  const [id,setId]=useState('');
  const [label,setLabel]=useState('');
  const [roles,setRoles]=useState([newRole(0,'source'),newRole(1,'target')]);
  const [fields,setFields]=useState<EditableField[]>([]);
  const [error,setError]=useState('');
  function change(key:number,fields:Partial<RoleDraft>){
    setRoles(current=>current.map(role=>role.key===key?{...role,...fields}:role));
  }
  function publish(){
    try{
      const title=label.trim();
      if(!id.trim()&&!title)throw Error('请填写关系类型名称。');
      const name=id.trim()||`relation.${crypto.randomUUID()}`;
      if(!roles.length)throw Error('请添加至少一个角色。');
      const values=new Map<string,RelationTypeDefinition['roles'][string]>();
      for(const role of roles){
        const key=role.name.trim();
        if(!key||values.has(key))throw Error('每个角色都需要唯一的 ID');
        const min=Number(role.min);
        const max=role.max.trim()?Number(role.max):undefined;
        if(!role.min.trim()||!Number.isInteger(min)||min<0||(max!==undefined&&(!Number.isInteger(max)||max<min))){
          throw Error(`角色 ${key} 的端点数量无效`);
        }
        values.set(key,{min,max,allowedTypes:role.allowedTypes});
      }
      onPublish({id:name,label:title||name,version:1,roles:Object.fromEntries(values),fields:completeFields(fields)});
      setError('');
    }catch(problem){setError(String(problem));}
  }
  return <details>
    <summary>自定义关系类型</summary>
    <label className="field">关系类型名称<input value={label} onChange={event=>setLabel(event.target.value)}/></label>
    <label className="field">自定义关系类型 ID<input value={id} placeholder="留空会自动生成" onChange={event=>setId(event.target.value)}/></label>
    {roles.map((role,index)=><fieldset key={role.key}>
      <legend>角色 {index+1}</legend>
      <label className="field">角色 {index+1} ID<input value={role.name} onChange={event=>change(role.key,{name:event.target.value})}/></label>
      <label className="field">最少端点<input type="number" min="0" value={role.min} onChange={event=>change(role.key,{min:event.target.value})}/></label>
      <label className="field">最多端点<input type="number" min="0" value={role.max} placeholder="不限" onChange={event=>change(role.key,{max:event.target.value})}/></label>
      <label className="field">允许的记录类型<select multiple value={role.allowedTypes}
        onChange={event=>change(role.key,{allowedTypes:[...event.target.selectedOptions].map(option=>option.value)})}>
        {recordTypes.map(type=><option key={type.id} value={type.id}>{type.label??type.id}</option>)}
      </select></label>
      <button type="button" disabled={roles.length===1} onClick={()=>setRoles(current=>current.filter(item=>item.key!==role.key))}>移除此角色</button>
    </fieldset>)}
    <p className="help">未选择记录类型时，该角色接受所有记录类型。</p>
    <button type="button" onClick={()=>setRoles(current=>[...current,newRole(Math.max(...current.map(role=>role.key))+1)])}>添加角色</button>
    <FieldDefinitionEditor title="关系字段" addLabel="添加关系字段" fields={fields} onChange={setFields}/>
    <button type="button" className="primary" onClick={publish}>发布关系类型</button>
    {error&&<p role="alert">{error}</p>}
  </details>;
}

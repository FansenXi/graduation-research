import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {FieldDefinition,GraphSnapshot,RelationEntity,RelationSemantic,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import {directPair,matchesRoles,roleAssignments,semanticValue} from './relation-semantic-form';
import {disambiguateOptions} from './ReferenceSelect';
import './semantics.css';

export type SemanticDraft={
  relation:RelationEntity;
  item?:RelationSemantic;
  seed?:RelationEntity;
  remove?:boolean;
  pair?:[string,string];
};

export function SemanticEditor({draft,types,snapshot,name,fieldInput,parseFields,onSave,onCancel}:{
  draft:SemanticDraft;types:RelationTypeDefinition[];snapshot:GraphSnapshot;name:(id:string)=>string;
  fieldInput:(field:FieldDefinition,value:string,change:(value:string)=>void)=>ReactNode;
  parseFields:(fields:FieldDefinition[],values:Record<string,string>,original?:RelationEntity['fields'])=>RelationEntity['fields'];
  onSave:(value:RelationSemantic)=>Promise<void>;onCancel:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close();},[]);
  const {relation,item,seed,remove}=draft;
  const pair=draft.pair??directPair(relation)!;
  const choices=types.map(type=>({type,assignments:roleAssignments(type,pair,snapshot)})).filter(entry=>entry.assignments.length);
  const options=disambiguateOptions(choices.map(({type})=>({id:type.id,label:type.label||type.id,
    context:Object.entries(type.roles).map(([key,rule])=>roleLabel(key,rule.label)).join('、')})));
  const initial=item?.relationTypeId||seed?.typeId||choices.find(({type})=>type.id!==relation.typeId)?.type.id||choices[0]?.type.id||'';
  const [typeId,setTypeId]=useState(initial);
  const [inputs,setInputs]=useState<Record<string,Record<string,string>>>({});
  const [directions,setDirections]=useState<Record<string,number>>({});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [discard,setDiscard]=useState(false);
  const choice=choices.find(entry=>entry.type.id===typeId);
  const type=choice?.type;
  const original=item??(seed?.typeId===typeId?seed:undefined);
  const index=directions[typeId]??(original?choice?.assignments.findIndex(roles=>matchesRoles(roles,original.roles)):0)??0;
  const roles=choice?.assignments[index];
  const title=remove?'移除语义':item?'编辑语义':'添加语义';
  const roleText=(assignment:RelationEntity['roles'])=>Object.entries(assignment).filter(([,ids])=>ids.length)
    .map(([key,ids])=>roleLabel(key,type?.roles[key]?.label)+' · '+ids.map(name).join('、')).join('　/　');
  const cancel=()=>{
    if(busy)return;
    if(!discard&&(Object.keys(inputs).length||Object.keys(directions).length)){setDiscard(true);return;}
    onCancel();
  };
  async function submit(){
    if(busy)return;
    setBusy(true);setError('');
    try{
      if(remove&&item){await onSave(item);return;}
      if(!type||!roles)throw Error('请选择符合这两个节点类型的角色组合。');
      const defaults=Object.fromEntries(type.fields.filter(field=>field.defaultValue!==undefined).map(field=>[field.id,field.defaultValue]));
      const fields=parseFields(type.fields,inputs[typeId]??{},original?.fields??defaults);
      const missing=type.fields.filter(f=>f.required&&(fields[f.id]===undefined||fields[f.id]===''||fields[f.id]===null));
      if(missing.length)throw Error('请填写'+missing.map(f=>f.label||f.id).join('、')+'。');
      await onSave(semanticValue(type,roles,fields,item));
    }catch(e){
      setError(e instanceof SyntaxError?'请检查结构化字段的 JSON 格式。':e instanceof Error?e.message:String(e));
    }finally{setBusy(false);}
  }
  return <dialog className="semantic-dialog" ref={dialog} role="dialog" aria-label={title}
    onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();cancel();}}>
    <header><h2>{title}</h2><button type="button" aria-label="关闭" disabled={busy} onClick={cancel}>×</button></header>
    <p className="semantic-pair">{name(pair[0])}　◇　{name(pair[1])}</p>
    {remove&&item?<p>将从所有引用这条关系的图层移除「{type?.label||item.relationTypeId}」及其角色和来源引用。其他语义与来源记录保留，可撤销。</p>:
      <fieldset disabled={busy||discard}>
        <p className="help">{item?'更改将同步到所有引用这条关系的图层。':'在已有连线上补充一种含义，所有引用它的图层都会同步。'}</p>
        <label className="field">语义类型<select aria-label="语义类型" disabled={!!item} value={typeId} onChange={e=>{setTypeId(e.target.value);setError('');}}>
          {options.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
        </select></label>
        {!type&&<p role="alert">没有适用的关系类型。请先在类型管理中定义能连接这两个节点的角色。</p>}
        {choice&&<label className="field">角色分配<select aria-label="角色分配" value={index} disabled={choice.assignments.length===1}
          onChange={e=>{setDirections({...directions,[typeId]:Number(e.target.value)});setError('');}}>
          {choice.assignments.map((assignment,i)=><option key={i} value={i}>{roleText(assignment)}</option>)}
        </select></label>}
        {type?.fields.map(field=>{
          const value=original?original.fields[field.id]:field.defaultValue;
          const text=typeof value==='string'?value:value==null?'':JSON.stringify(value);
          return <div key={JSON.stringify([typeId,field.id])}>{fieldInput(field,inputs[typeId]?.[field.id]??text,
            raw=>{setInputs(prev=>({...prev,[typeId]:{...prev[typeId],[field.id]:raw}}));setError('');})}</div>;
        })}
      </fieldset>}
    {error&&<p role="alert">{error}</p>}
    {discard?<footer><span>放弃未保存的更改？</span><button onClick={()=>setDiscard(false)}>继续编辑</button><button onClick={onCancel}>放弃更改</button></footer>:
      <footer><button type="button" disabled={busy} onClick={cancel}>取消</button>
        <button type="button" className={remove?'destructive-action':'primary'} disabled={busy||(!remove&&!roles)} onClick={()=>void submit()}>
          {busy?'处理中…':remove?'确认移除':'保存语义'}</button></footer>}
  </dialog>;
}

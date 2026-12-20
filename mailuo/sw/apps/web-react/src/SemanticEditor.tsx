import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {FieldDefinition,GraphSnapshot,RelationEntity,RelationSemantic,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {sourceReferenceKind} from '../../../packages/core-model/src/source-references.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import {directPair,initialRoleIndex,roleAssignments,semanticValue} from './relation-semantic-form';
import {disambiguateOptions} from './ReferenceSelect';
import {automaticNameReuse,carryNameFields} from './semantic-name-reuse';
import {createEditActivity} from './edit-activity';
import {EditButton,useEditPending} from './EditButton';
import {compatibleRelationTypes,deriveRelationType,reclassifySemantic} from '../../../packages/workspace-commands/src/relation-reclassification.js';
import {appearanceKey,type SemanticLocation,type VisibilityChoice} from './semantic-visibility';
import './semantics.css';

export type SemanticDraft={
  reference?:{layerName:string;checked:boolean};
  relation:RelationEntity;
  item?:RelationSemantic;
  seed?:RelationEntity;
  remove?:boolean;
  pair?:[string,string];
  replacePlaceholder?:boolean;
  direct?:boolean;
  changeType?:boolean;
  rename?:boolean;
};

export function RelationChoiceDialog({title,children}:{title:string;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close();},[]);
  return <dialog className="semantic-dialog semantic-choice" ref={dialog} aria-label={title}
    onCancel={e=>e.preventDefault()}>{children}</dialog>;
}

export function SemanticEditor({draft,layers,types,snapshot,previous,name,fieldInput,parseFields,onSave,onCancel}:{
  previous?:ReactNode;draft:SemanticDraft;layers:SemanticLocation[];types:RelationTypeDefinition[];snapshot:GraphSnapshot;name:(id:string)=>string;
  fieldInput:(field:FieldDefinition,value:string,change:(value:string)=>void)=>ReactNode;
  parseFields:(fields:FieldDefinition[],values:Record<string,string>,original?:RelationEntity['fields'])=>RelationEntity['fields'];
  onSave:(value:RelationSemantic,publish?:RelationTypeDefinition,reference?:boolean,visibility?:VisibilityChoice)=>Promise<void>;onCancel:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=dialog.current!;node.showModal();const input=node.querySelector<HTMLInputElement>(draft.rename?'[data-semantic-rename]':'[data-semantic-title]');input?.focus();if(draft.rename)input?.select();return ()=>node.close();},[]);
  const {relation,item,seed,remove}=draft;
  const [reference,setReference]=useState(!!draft.reference?.checked);
  const [onlyAdded,setOnlyAdded]=useState(false);
  const [toggled,setToggled]=useState(()=>new Set<string>());
  const shown=({display}:SemanticLocation)=>!display.mailuoVisibleSemanticIds;
  const includesItem=({display}:SemanticLocation)=>!item||!display.mailuoVisibleSemanticIds||display.mailuoVisibleSemanticIds.includes(item.id);
  const locked=remove&&item?layers.filter(location=>includesItem(location)&&location.display.mailuoVisibleSemanticIds?.length===1):[];
  const includesNew=(location:SemanticLocation)=>shown(location)!==toggled.has(appearanceKey(location));
  function toggle(location:SemanticLocation){
    const next=new Set(toggled),key=appearanceKey(location);
    if(next.has(key))next.delete(key);else next.add(key);
    setToggled(next);setError('');
  }
  const pair=draft.pair??directPair(relation)!;
  const [newId]=useState(()=>'relation.'+crypto.randomUUID());
  const [titleInput,setTitleInput]=useState('');
  const [start,setStart]=useState('起点'),[end,setEnd]=useState('终点');
  const quickType:RelationTypeDefinition={
    id:newId,version:1,label:titleInput.trim(),
    roles:{source:{min:1,max:1,label:start.trim()},target:{min:1,max:1,label:end.trim()}},
    fields:[{id:'description',label:'说明',dataType:'text'},{id:'source_id',label:'来源',dataType:'source-reference'}]
  };
  const choices=types.map(type=>({type,assignments:roleAssignments(type,pair,snapshot)})).filter(entry=>entry.assignments.length);
  const options=disambiguateOptions(choices.map(({type})=>({id:type.id,label:type.label||type.id,
    context:Object.entries(type.roles).map(([key,rule])=>roleLabel(key,rule.label)).join('、')})));
  // Only a newly drawn placeholder starts in quick naming mode. Adding a
  // claim to an existing relationship requires an explicit type choice.
  const initial=item?.relationTypeId??seed?.typeId??(draft.replacePlaceholder?newId:'');
  const [typeId,setTypeId]=useState(initial);
  const [inputs,setInputs]=useState<Record<string,Record<string,string>>>({});
  const [directions,setDirections]=useState<Record<string,number>>({});
  const [activity]=useState(createEditActivity),[error,setError]=useState('');
  const busy=useEditPending(activity);
  const [discard,setDiscard]=useState(false);
  const [reclassify,setReclassify]=useState(!!draft.changeType);
  const [replacement,setReplacement]=useState('');
  const [replacementName,setReplacementName]=useState('');
  const fromType=item?types.find(candidate=>candidate.id===item.relationTypeId):undefined;
  const [semanticName,setSemanticName]=useState(fromType?.label||fromType?.id||'');
  const nameChanged=!!fromType&&semanticName.trim()!==(fromType.label||fromType.id).trim();
  const compatibleTypes=fromType?types.filter(candidate=>candidate.id!==fromType.id&&compatibleRelationTypes(fromType,candidate)):[];
  const replacementOptions=disambiguateOptions(compatibleTypes.map(candidate=>({id:candidate.id,label:candidate.label||candidate.id,
    context:Object.entries(candidate.roles).map(([key,rule])=>roleLabel(key,rule.label)).join('、')})));
  const publish=typeId===newId;
  const matches=publish&&draft.replacePlaceholder&&quickType.label?types.filter(t=>t.label?.trim()===quickType.label):[];
  const automatic=publish&&draft.replacePlaceholder?automaticNameReuse(titleInput.trim(),types,new Set(choices.map(entry=>entry.type.id)),start,end,inputs[newId]??{}):undefined;
  const choice=automatic?choices.find(entry=>entry.type.id===automatic.id):publish?{type:quickType,assignments:roleAssignments(quickType,pair,snapshot)}:choices.find(entry=>entry.type.id===typeId);
  const type=choice?.type;
  const original=item??(seed?.typeId===typeId?seed:undefined);
  const quick=!!draft.replacePlaceholder;
  // Preserve the user's endpoint order by identity. The schema of a reused
  // type can enumerate its two roles in a different order than a new type.
  const [swapped,setSwapped]=useState(false);
  const from=pair[swapped?1:0],to=pair[swapped?0:1];
  const directed=type&&Object.keys(type.roles).length===2&&
    (publish||quick&&type.roles.source?.label==='起点'&&type.roles.target?.label==='终点');
  const defaultDirection=directed?choice?.assignments.findIndex(assignment=>
    assignment.source?.[0]===from&&assignment.target?.[0]===to):-1;
  const index=directions[typeId]??(defaultDirection!==undefined&&defaultDirection>=0?defaultDirection:
    initialRoleIndex(choice?.assignments??[],original?.roles));
  const roles=choice?.assignments[index];
  const canSwap=publish&&roles&&choice?.assignments.some(a=>a.source?.[0]===to&&a.target?.[0]===from);
  const title=quick?'命名连线':remove?'移除判断':draft.rename?'改名':draft.changeType?'更改类型':item?'编辑判断':'再加一种关系';
  const roleText=(assignment:RelationEntity['roles'])=>Object.entries(assignment).filter(([,ids])=>ids.length)
    .map(([key,ids])=>roleLabel(key,type?.roles[key]?.label)+' · '+ids.map(name).join('、')).join('　/　');
  const cancel=()=>{
    if(activity.pending())return;
    if(!discard&&(toggled.size||reference!==!!draft.reference?.checked||reference&&onlyAdded||swapped||typeId!==initial||titleInput||start!=='起点'||end!=='终点'||Object.keys(inputs).length||Object.keys(directions).length||replacement||replacementName||nameChanged)){setDiscard(true);return;}
    onCancel();
  };
  const [checkType,setCheckType]=useState(false);
  const titleField=useRef<HTMLInputElement>(null);
  const startField=useRef<HTMLInputElement>(null);
  const titleError=!quickType.label?'请填写类型名称。':types.some(t=>t.label?.trim()===quickType.label)&&!automatic?(draft.replacePlaceholder?'请选择下方的已有名称，继续检查角色和字段。':'项目已有同名类型。'):'';
  const roleError=!start.trim()||!end.trim()||start.trim()===end.trim()?'请填写两个不同的角色名称。':'';
  const typeError=checkType&&publish&&(titleError||roleError);
  function selectType(next:string){
    if(draft.replacePlaceholder&&typeId!==next){
      const source=typeId===newId?quickType:types.find(type=>type.id===typeId);
      const target=next===newId?quickType:types.find(type=>type.id===next);
      if(!source||!target)return;
      if(typeId===newId&&(start!=='起点'||end!=='终点')){setError('已修改角色名称；请先恢复起点、终点，再选择已有名称。');return;}
      const carried=carryNameFields(source,target,inputs[typeId]??{},inputs[next]??{});
      if(!carried){setError('已填写的字段无法安全带入此名称，请先核对或清空后再选择。');return;}
      setInputs(previous=>({...previous,[next]:carried}));
    }
    setTypeId(next);setCheckType(false);setError('');
  }
  async function submit(){
    if(activity.pending())return;
    if(publish&&(titleError||roleError)){
      setError('');
      setCheckType(true);
      (titleError?titleField:startField).current?.focus();
      return;
    }
    if(reclassify&&nameChanged){setError('请取消更改类型以保存名称，或先恢复名称后重新选择类型。');return;}
    const release=activity.acquire();if(!release)return;
    try{
      if(remove&&item){if(!locked.length)await onSave(item);return;}
      if(!type||!roles)throw Error('请选择符合这两个节点类型的角色组合。');
      const defaults=Object.fromEntries(type.fields.filter(field=>field.defaultValue!==undefined).map(field=>[field.id,field.defaultValue]));
      const fields=parseFields(type.fields,inputs[typeId]??{},original?.fields??defaults);
      const missing=type.fields.filter(f=>f.required&&(fields[f.id]===undefined||fields[f.id]===''||fields[f.id]===null));
      if(missing.length)throw Error('请填写'+missing.map(f=>f.label||f.id).join('、')+'。');
      let value=semanticValue(type,roles,fields,item);
      if(draft.replacePlaceholder)value.id=`legacy-relation:${relation.id}`;
      if(reclassify&&item){
        if(!fromType)throw Error('找不到当前判断类型。');
        const target=replacement===newId?deriveRelationType(types,fromType.id,newId,replacementName):compatibleTypes.find(candidate=>candidate.id===replacement);
        if(!target)throw Error('请选择新的判断类型。');
        const sourceEdited=type.fields.some(field=>sourceReferenceKind(field)&&Object.hasOwn(inputs[typeId]??{},field.id));
        const edited={...value,
          roles:Object.hasOwn(directions,typeId)?roles:item.roles,
          ...(!sourceEdited&&item.sourceIds?{sourceIds:item.sourceIds}:{})};
        value=reclassifySemantic(edited,fromType,target);
        await onSave(value,replacement===newId?target:undefined);
      }else if(item&&fromType&&nameChanged){
        const matches=types.filter(candidate=>(candidate.label?.trim()||candidate.id)===semanticName.trim());
        const target=matches.length===1&&compatibleRelationTypes(fromType,matches[0]!)?matches[0]!:
          deriveRelationType(types,fromType.id,newId,semanticName);
        const sourceEdited=type.fields.some(field=>sourceReferenceKind(field)&&Object.hasOwn(inputs[typeId]??{},field.id));
        const edited={...value,roles:Object.hasOwn(directions,typeId)?roles:item.roles,
          ...(!sourceEdited&&item.sourceIds?{sourceIds:item.sourceIds}:{})};
        value=reclassifySemantic(edited,fromType,target);
        await onSave(value,target.id===newId?target:undefined);
      }else await onSave(value,publish&&!automatic?type:undefined,reference,
        !item&&!quick?{toggled,onlyAdded:reference&&onlyAdded}:undefined);
    }catch(e){
      setError(e instanceof SyntaxError?'请检查结构化字段的 JSON 格式。':e instanceof Error?e.message:String(e));
    }finally{release();}
  }
  const names=!item&&<select aria-label="判断类型" value={!quick&&publish?'':typeId}
    onChange={e=>selectType(e.target.value)}>
    {!quick&&<option value="" disabled>选择已有名称</option>}
    {options.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
    {quick&&<option value={newId}>＋ 新建关系类型</option>}
  </select>;
  return <dialog className="semantic-dialog semantic-editor" ref={dialog} role="dialog" aria-label={title}
    onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();cancel();}}>
    <header><h2>{title}</h2><button type="button" aria-label="关闭" disabled={busy} onClick={cancel}>×</button></header>
    <div className="semantic-body">
    {previous&&<div className="semantic-previous">{previous}</div>}
    <div className="semantic-pair">
      {canSwap?<div className="semantic-direction" role="group" aria-label="连线方向">
        <span aria-live="polite"><small>{start.trim()||'起点'}</small><b>{name(from)}</b></span>
        <span aria-hidden="true">→</span>
        <span aria-live="polite"><small>{end.trim()||'终点'}</small><b>{name(to)}</b></span>
        <button type="button" disabled={busy||discard} aria-label="交换起点和终点" onClick={()=>{setSwapped(previous=>!previous);setError('');}}>交换</button>
      </div>:<span>{name(pair[0])}　◇　{name(pair[1])}</span>}
      {layers.length>0&&(item||quick?<details className="semantic-scope">
        <summary>显示此判断的连线 · {layers.filter(includesItem).length} / {layers.length}</summary>
        <ul>{layers.map(location=><li key={appearanceKey(location)}><span>{location.name}</span>
          {!includesItem(location)&&' · 本处隐藏'}</li>)}</ul>
      </details>:<details className="semantic-scope scope-existing" open={!!draft.reference&&layers.length<=2||undefined}>
        <summary>原有连线显示新判断 · {layers.filter(includesNew).length} / {layers.length}</summary>
        {layers.map(location=><label key={appearanceKey(location)} className="semantic-reference">
          <input type="checkbox" checked={includesNew(location)} disabled={busy||discard} onChange={()=>toggle(location)}/>
          <span>{location.name}</span>{(!shown(location)||!includesNew(location))&&<small>仅所选</small>}
        </label>)}
      </details>)}
      {draft.reference&&<div className="appearance-new">
        <label className="semantic-reference">
          <input type="checkbox" checked={reference} disabled={busy||discard} onChange={event=>setReference(event.target.checked)}/>
          同时引用到「{draft.reference.layerName}」
        </label>
        {reference&&<select aria-label="新连线显示的判断" value={onlyAdded?'new':'all'} disabled={busy||discard}
          onChange={event=>setOnlyAdded(event.target.value==='new')}>
          <option value="all">全部判断</option>
          <option value="new">仅本次判断</option>
        </select>}
      </div>}
    </div>
    {remove&&locked.length>0?<p role="alert">「{locked.map(location=>location.name).join('」「')}」只显示这一条判断。请先给连线选择其他判断，或移除该处连线。</p>:
    remove&&item?<p>将从所有引用这条关系的图层移除「{type?.label||item.relationTypeId}」及其角色和来源引用。其他判断与来源记录保留，可撤销。</p>:
      <fieldset disabled={busy||discard}>
        {item&&fromType&&<section className="semantic-type">
          <label className="field">判断名称<input data-semantic-rename value={semanticName} disabled={reclassify} onChange={e=>{setSemanticName(e.target.value);setError('');}} /></label>
          <label hidden={draft.rename}><input type="checkbox" checked={reclassify} onChange={e=>{setReclassify(e.target.checked);setError('');}}/> 更改类型</label>
          {reclassify&&<>
            <label className="field">更改为<select value={replacement} onChange={e=>{setReplacement(e.target.value);setError('');}}>
              <option value="">选择类型</option>
              {replacementOptions.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
              <option value={newId}>＋ 新建同结构类型</option>
            </select></label>
            {replacement===newId&&<label className="field">新类型名称（仅用于此判断）<input value={replacementName} onChange={e=>{setReplacementName(e.target.value);setError('');}} /></label>}
          </>}
        </section>}
        {!item&&(quick?<details><summary>选择已有名称</summary>{names}</details>:
          <div className="semantic-name-options">{names}
            <button type="button" aria-pressed={publish} onClick={()=>selectType(newId)}>自定义名称</button>
          </div>)}
        {publish&&<section className="semantic-type">
          <label className="field">{quick?'连线名称':'类型名称'}<input ref={titleField} data-semantic-title autoFocus aria-invalid={checkType&&!!titleError} value={titleInput} onChange={e=>setTitleInput(e.target.value)} placeholder="例如“学术合作”"/></label>
          {automatic&&<p role="status">将复用已有名称「{automatic.label}」，按当前起点和终点保存。</p>}
          {matches.length>0&&!automatic&&<div><p>项目已有同名类型，请选择后检查角色和字段：</p>{matches.map(match=>choices.some(entry=>entry.type.id===match.id)?<button type="button" key={match.id} onClick={()=>selectType(match.id)}>使用 {options.find(option=>option.id===match.id)?.label??match.label}</button>:<p key={match.id}>{match.label}（{Object.entries(match.roles).map(([key,rule])=>roleLabel(key,rule.label)).join('、')}）不适用于这两个节点。</p>)}</div>}
          <details><summary>自定义角色名称</summary><div>
            <label className="field">起点角色<input ref={startField} aria-invalid={checkType&&!!roleError} value={start} onChange={e=>setStart(e.target.value)}/></label>
            <label className="field">终点角色<input aria-invalid={checkType&&!!roleError} value={end} onChange={e=>setEnd(e.target.value)}/></label>
          </div></details>
        </section>}
        {typeId&&!type&&<p role="alert">当前类型不适用于这两个节点。</p>}
        {choice&&!publish&&<label className="field">角色分配<select aria-label="角色分配" value={index} disabled={choice.assignments.length===1&&index===0}
          onChange={e=>{setDirections({...directions,[typeId]:Number(e.target.value)});setError('');}}>
          {index===-1&&<option value={-1} disabled>选择角色分配</option>}
          {choice.assignments.map((assignment,i)=><option key={i} value={i}>{roleText(assignment)}</option>)}
        </select></label>}
        {type&&<details open={!quick||!publish}><summary>说明与来源</summary>{type.fields.map(field=>{
          const value=original?original.fields[field.id]:field.defaultValue;
          const text=typeof value==='string'?value:value==null?'':JSON.stringify(value);
          return <div key={JSON.stringify([typeId,field.id])}>{fieldInput(field,inputs[typeId]?.[field.id]??text,
            raw=>{setInputs(prev=>({...prev,[typeId]:{...prev[typeId],[field.id]:raw}}));setError('');})}</div>;
        })}</details>}
      </fieldset>}
    </div>
    {/* Keep the retry button under the pointer while the previous error clears. */}
    {!remove&&!item&&!quick&&!reference&&layers.length>0&&!layers.some(includesNew)&&<p role="status">新判断只保存在关系中，当前没有连线显示它。</p>}
    {(typeError||error)&&<p role="alert" style={busy?{visibility:'hidden'}:undefined}>{typeError||error}</p>}
    {discard?<footer><span>放弃未保存的更改？</span><button onClick={()=>setDiscard(false)}>继续编辑</button><button onClick={onCancel}>放弃更改</button></footer>:
      <footer><button type="button" disabled={busy} onClick={cancel}>{draft.replacePlaceholder?'暂不命名':'取消'}</button>
        <EditButton className={remove?'destructive-action':'primary'} blockedBy={activity} disabled={locked.length>0||!remove&&!roles} onAction={submit}>
          {quick?'保存名称':remove?'确认移除':item||draft.rename||draft.changeType?'保存更改':'确认添加'}</EditButton></footer>}
  </dialog>;
}

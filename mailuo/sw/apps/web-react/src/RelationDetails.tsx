import {SourceLink} from './SourceLink';
import {evidenceStatusLabel} from './evidence-status';
import {useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {SemanticDraft} from './SemanticEditor';
import {existingSemantics} from '../../../packages/core-model/src/relation-semantics.js';
import {directPair,isBlankCanvasLink,displayRoles,participantNames} from './relation-semantic-form';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';

import type {GraphSnapshot,RelationEntity,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import type {PresentationConfig} from './presentation';
import {declaredSourceIds,sourceReferenceKind} from '../../../packages/core-model/src/source-references';

const commonLabels:Record<string,string>={
  associated_with:'参与活动',documented_by:'文献记载',corresponded_with:'通信',
  proof_uses:'援引',derives:'推出',supports:'支持',addresses:'致信对象',
};
function describeType(relation:RelationEntity,type:RelationTypeDefinition|undefined){
  const key=relation.typeId.split('.').at(-1)?.replaceAll('-','_')??relation.typeId;
  if(type?.label&&type.label!==key&&type.label.replaceAll('-','_')!==key)return type.label;
  return commonLabels[key]??type?.label??relation.typeId;
}

export function collectRelationEvidence(relation:RelationEntity,type:RelationTypeDefinition|undefined,contexts:readonly ResearchContextDocument[]){
  const sourceIds=new Set<string>();
  const locators=new Set<string>();
  function cite(id:unknown){if(typeof id==='string'&&id)sourceIds.add(id);}
  declaredSourceIds(relation.fields,type?.fields??[]).forEach(cite);
  for(const document of contexts)for(const claim of document.claims){
    if(!claim.evidence.relationIds.includes(relation.id))continue;
    claim.evidence.sourceIds.forEach(cite);
    if(claim.evidence.note)locators.add(claim.evidence.note);
  }
  return {sourceIds,locators};
}

function relationHeading(title:string,action?:ReactNode){
  return action?<div className="relation-heading"><h2>{title}</h2>{action}</div>:<h2>{title}</h2>;
}

export function RelationDetails({headerAction,relation,type,snapshot,contexts,presentation,recordName,sourceName,roleName,onFocus,onEdit,extraSources,compact,displayTitle}:{
  headerAction?:ReactNode;displayTitle?:string;extraSources?:string[];compact?:boolean;relation:RelationEntity;type?:RelationTypeDefinition;snapshot:GraphSnapshot;
  contexts:ResearchContextDocument[];presentation:PresentationConfig;
  recordName:(id:string)=>string;sourceName:(id:string)=>string;roleName?:(role:string)=>string;onFocus:(id:string,role:string)=>void;onEdit?:()=>void;
}){
  const label=describeType(relation,type);
  const roles=displayRoles(relation.roles);
  function nameOfRole(role:string){
    if(roleName)return roleName(role);
    const label=type?.roles[role]?.label;
    return typeof label==='string'&&label.trim()?label:role==='source'?'起点':role==='target'?'终点':role;
  }
  const status=relation.fields[presentation.evidencePolicy.relationStatusField];
  const {sourceIds,locators}=collectRelationEvidence(relation,type,contexts);
  for(const id of extraSources??[])sourceIds.add(id);
  const description=relation.fields.description;
  const additionalFields=(type?.fields??[]).flatMap(field=>{
    const value=relation.fields[field.id];
    if(sourceReferenceKind(field)||compact&&field.id==='alias')return [];
    if(!compact&&displayTitle&&field.id===presentation.fieldRoles.label&&value===displayTitle)return [];
    if(Array.isArray(value)||value&&typeof value==='object')return [{id:field.id,label:field.label??field.id,value:JSON.stringify(value)}];
    if(['description',presentation.evidencePolicy.relationStatusField].includes(field.id))return [];
    if(field.dataType==='record-reference'&&typeof value==='string'&&value)return [{id:field.id,label:field.label??field.id,value:recordName(value)}];
    if(typeof value==='number'||typeof value==='boolean'||typeof value==='string'&&value.trim()){
      return [{id:field.id,label:field.label??field.id,value:typeof value==='boolean'?value?'是':'否':String(value)}];
    }
    return [];
  });
  return <section className="form relation-details" aria-label="选中关系">
    {!compact&&relationHeading(displayTitle||label,headerAction)}
    <dl className="relation-participants">
      {!compact&&displayTitle&&displayTitle!==label&&<div><dt>类型</dt><dd>{label}</dd></div>}
      {roles.map(([role,ids])=><div key={role}><dt>{nameOfRole(role)}</dt>
        <dd>{ids.map(id=><button key={id} onClick={()=>onFocus(id,role)}>{recordName(id)}</button>)}</dd></div>)}
    </dl>
    {typeof description==='string'&&description&&<p>{description}</p>}
    {typeof status==='string'&&status&&<p className="help">审核状态 · {evidenceStatusLabel(status,presentation)}</p>}
    {!!additionalFields.length&&<dl className="relation-field-values">{additionalFields.map(field=><div key={field.id}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>}
    <h3>来源与定位</h3>
    {!sourceIds.size&&<p className="help">{compact?'这条判断暂无来源引用。':'这条关系暂无来源引用。'}</p>}
    {!!sourceIds.size&&<ul>{[...sourceIds].map(id=>{
      const source=snapshot.sources.get(id);
      const url=source?.url??source?.uri;
      return <li key={id}>{typeof url==='string'&&/^https?:\/\//i.test(url)
        ?<SourceLink href={url}>{sourceName(id)}</SourceLink>
        :source?sourceName(id):`找不到来源：${id}`}
        {typeof source?.archive_id==='string'&&<div className="help">{source.archive_id}</div>}
        {typeof source?.note==='string'&&<div className="help">{source.note}</div>}
      </li>;
    })}</ul>}
    {[...locators].map(locator=><p key={locator} className="help" aria-label="关系证据定位">{locator}</p>)}
    {onEdit&&<button className="zoom-chip" onClick={onEdit}>编辑该关系</button>}
  </section>;
}

type DetailsProps=Parameters<typeof RelationDetails>[0];

export function SemanticDetails({types,edit,editHost,citations,citationsReliable,pinned,...props}:DetailsProps & {
  editHost?:HTMLElement|null;
  pinned?:readonly string[];
  types:RelationTypeDefinition[];
  edit?:(draft:SemanticDraft)=>void;
  citations:{sourceId:string;semanticId?:string}[];
  citationsReliable?:boolean;
}){
  const {relation,recordName,sourceName,contexts}=props;
  const items=relation.mailuoSemantics?.items;
  // Expansion belongs to this relation inspector. Opening a modal must not switch editor modes.
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const writable=edit&&directPair(relation);
  const type=props.type;
  const placeholder=!items&&citationsReliable&&citations.length===0&&
    !contexts.some(document=>document.claims.some(claim=>claim.evidence.relationIds.includes(relation.id)))&&
    isBlankCanvasLink(relation,type);
  const add=writable&&<button type="button" className="primary" onClick={()=>edit!({relation,...(placeholder?{replacePlaceholder:true}:{})})}>{placeholder?'命名连线':'再加一种关系'}</button>;
  if(!items?.length)return <>
    <RelationDetails {...props} extraSources={citations.map(c=>c.sourceId)}/>
    {add&&<div className="semantic-add">
      {!placeholder&&type&&<><button type="button" onClick={()=>edit!({relation,item:existingSemantics(relation)[0],rename:true})}>改名</button>
        <button type="button" onClick={()=>edit!({relation,item:existingSemantics(relation)[0],changeType:true})}>更改类型</button></>}
      {add}
    </div>}
  </>;
  const opened=items.filter(item=>items.length===1||expanded.has(item.id));
  const labels=items.map(item=>{
    const type=types.find(t=>t.id===item.relationTypeId);
    const entity={id:relation.id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,roles:item.roles,fields:item.fields};
    const label=describeType(entity,type),alias=item.fields.alias;
    const title=typeof alias==='string'&&alias&&alias!==label?label+' · '+alias:label;
    const roles=displayRoles(item.roles).filter(([,ids])=>ids.length).map(([key,ids])=>
      roleLabel(key,type?.roles[key]?.label)+' '+ids.map(recordName).join('、')).join('　');
    const review=evidenceStatusLabel(item.fields[props.presentation.evidencePolicy.relationStatusField],props.presentation);
    return {item,type,entity,title,roles,review};
  });
  // Context evidence with no assertion identity is shared. Never attribute it to every item.
  const shared=collectRelationEvidence({...relation,fields:{}},undefined,contexts);
  for(const citation of citations)if(!citation.semanticId||!items.some(item=>item.id===citation.semanticId))shared.sourceIds.add(citation.sourceId);
  return <section className="semantic-list" aria-label="关系判断">
    {editHost&&writable&&createPortal(opened.length===1?
      <button type="button" className="semantic-header-action" onClick={()=>edit!({relation,item:opened[0]})}>编辑</button>:
      <select className="semantic-header-action" aria-label="选择要编辑的判断" value="" onChange={event=>{
        const item=items.find(option=>option.id===event.target.value);
        if(item)edit!({relation,item});
      }}>
        <option value="" disabled>编辑…</option>
        {labels.map(({item,title,roles},i)=><option key={item.id} value={item.id}>{i+1}. {title} · {roles}</option>)}
      </select>,editHost)}
    {relationHeading(props.displayTitle||participantNames(relation,recordName),props.headerAction)}
    <header><strong>{items.length} 条判断</strong>{add}</header>
    {labels.map(({item,type,entity,title,roles,review})=>{
      const sources=new Set(item.sourceIds);
      for(const citation of citations)if(citation.semanticId===item.id)sources.add(citation.sourceId);
      return <div className="semantic-item" key={item.id}><details open={items.length===1?true:undefined} onToggle={event=>{
        const open=event.currentTarget.open;
        setExpanded(previous=>{
          if(previous.has(item.id)===open)return previous;
          const next=new Set(previous);
          if(open)next.add(item.id);else next.delete(item.id);
          return next;
        });
      }}>
        <summary><span>{title}{pinned&&!pinned.includes(item.id)&&<span className="semantic-omitted">本处隐藏</span>}{review&&` · ${review}`}</span><small>{roles}</small></summary>
        <RelationDetails {...props} relation={entity} contexts={[]} type={type} roleName={undefined} onEdit={undefined}
          extraSources={[...sources]} compact/>
        {writable&&<div className="semantic-actions">
          <button onClick={()=>edit!({relation,item})}>编辑判断</button>
          {items.length>1&&<button className="destructive-action" onClick={()=>edit!({relation,item,remove:true})}>移除判断</button>}
        </div>}
      </details>{writable&&<button type="button" className="semantic-rename" aria-label={`改名：${title}`} onClick={()=>edit!({relation,item,rename:true})}>改名</button>}</div>;
    })}
    {(shared.sourceIds.size>0||shared.locators.size>0)&&<section><h3>关系共用证据</h3>
      {[...shared.sourceIds].map(id=><p key={id}>{sourceName(id)}</p>)}
      {[...shared.locators].map(note=><p key={note}>{note}</p>)}</section>}
  </section>;
}

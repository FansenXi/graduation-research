import {useDismissiblePopup} from './use-dismissible-popup';
import {recordPlaces} from './reading-views';
import {SourceLink} from './SourceLink';
import {useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import './record-reading.css';
import {titleContainsDate} from './title-date.js';
import type {FieldDefinition,GraphSnapshot,RecordEntity,TypeDefinition,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {declaredSourceIds,sourceReferenceKind} from '../../../packages/core-model/src/source-references.js';
import {RecordSourceAction,type CitationActions} from './CitationComposer';
import {PinIcon} from './WorkspacePanels';
import {RecordCitations,recordCitationsBySource,type CitationEvidenceSnapshot} from './CitationEvidence';

type Writer={disabled:boolean;pinned:ReadonlySet<string>;open:(record:RecordEntity,title:string,pin?:boolean)=>void};

export function usableUrl(value:unknown):string|undefined{
  if(typeof value!=='string'||!value.trim())return;
  try{const url=new URL(value.trim());return url.protocol==='https:'||url.protocol==='http:'?url.href:undefined;}catch{return;}
}
function fieldValue(field:FieldDefinition,value:unknown,recordName:(id:string)=>string):string{
  if(field.dataType==='record-reference'&&typeof value==='string')return recordName(value);
  if(typeof value==='boolean')return value?'是':'否';
  if(typeof value==='string'||typeof value==='number')return String(value);
  return JSON.stringify(value);
}

/** Text fields displayed as record content, in the same order as the reader. */
export function recordBodyFields(record:RecordEntity,type:TypeDefinition|undefined,labelField:string,dateField:string,review?:{field:string;label?:string}){
  const fields=(type?.fields??[]).filter(field=>field.id!==labelField&&field.id!==dateField&&(!review?.label||field.id!==review.field)&&
    (field.id==='description'||field.dataType==='text')&&typeof record.fields[field.id]==='string'&&
    (record.fields[field.id] as string).trim());
  const first=fields.find(field=>field.id==='description')??fields[0];
  return first?[first,...fields.filter(field=>field!==first)]:[];
}
export function recordHasReadableContent(record:RecordEntity,type:TypeDefinition|undefined,labelField:string,dateField:string,citations?:CitationEvidenceSnapshot,review?:{field:string;label?:string}){
  return recordBodyFields(record,type,labelField,dateField,review).length>0||
    typeof record.mailuoNote==='string'&&!!record.mailuoNote.trim()||recordCitationsBySource(record.id,citations).size>0;
}

/** Clamp only the introductory text. Keep every field and the complete value accessible. */
function Excerpt({as:Tag,value,label,lines,fitLines=lines,open,onExpand,describedBy,compactToggle}:{
  as:'h2'|'p';value:string;label:string;lines:number;fitLines?:number;compactToggle?:boolean;open?:boolean;onExpand?:(open:boolean)=>void;describedBy?:string;
}){
  const text=useRef<HTMLDivElement>(null),id=useId();
  const [overflow,setOverflow]=useState(false),[local,setLocal]=useState(false);
  const expanded=open??local;
  useLayoutEffect(()=>{
    const node=text.current;
    if(!node||expanded)return;
    const check=()=>{
      // Avoid a second click for the last sentence of a short paragraph.
      // A longer body keeps a compact opening so its destinations remain visible.
      const height=fitLines>lines&&node.firstElementChild
        ?Number.parseFloat(getComputedStyle(node.firstElementChild).lineHeight)*fitLines:node.clientHeight;
      setOverflow(node.scrollHeight>height+1);
    };
    check();
    const observer=new ResizeObserver(check);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[value,lines,fitLines,expanded]);
  const toggle=(expanded?'收起':'展开')+label;
  return <div className="record-excerpt">
    <div ref={text} id={id} style={expanded?undefined:{WebkitLineClamp:overflow?lines:fitLines}}><Tag>{value}</Tag></div>
    {(expanded||overflow)&&<button type="button" aria-controls={id} aria-expanded={expanded} aria-describedby={describedBy}
      onClick={()=>(onExpand??setLocal)(!expanded)} aria-label={compactToggle?toggle:undefined} title={compactToggle?toggle:undefined}>
      {compactToggle?<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path d={expanded?'M2 9l5-5 5 5':'M2 5l5 5 5-5'} fill="none" stroke="currentColor" strokeWidth="1.5"/>
      </svg>:toggle}
    </button>}
  </div>;
}

export function RecordReading({hidden,shared,record,type,snapshot,citations,citationActions,writer,labelField,dateField,title,displayId,layer,visibility,review,recordName,sourceName,navigation,tools,structure,location,history,back,onEdit,onWrite,expanded,onExpand}:{
  citations?:CitationEvidenceSnapshot;citationActions?:CitationActions;writer?:Writer;
  shared?:{count:number;views:readonly ViewDefinition[];viewId:string;locate?:(viewId:string,displayId:string)=>void;deleteAction?:ReactNode};
  hidden?:boolean;record:RecordEntity;type?:TypeDefinition;snapshot:GraphSnapshot;labelField:string;dateField:string;
  title:string;displayId?:string;layer?:string;visibility?:string;review?:{field:string;label?:string};
  recordName:(id:string)=>string;sourceName:(id:string)=>string;
  expanded?:boolean;onExpand?:(open:boolean)=>void;
  navigation?:ReactNode;tools?:ReactNode;structure?:ReactNode;location?:ReactNode;history?:ReactNode;back?:ReactNode;onEdit?:()=>void;
  onWrite?:{disabled:boolean;open:()=>void};
}){
  const reader=useRef<HTMLElement>(null);
  const identity=JSON.stringify([record.id,shared?.viewId,displayId]);
  const [locationsFor,setLocationsFor]=useState<string>();
  const open=!!shared&&locationsFor===identity&&!hidden;
  const anchor=useRef<HTMLButtonElement>(null);
  const locationId=useId();
  const locations=useDismissiblePopup<HTMLDivElement>(open,()=>setLocationsFor(undefined),anchor,'menu');
  const places=useMemo(()=>open?recordPlaces(shared.views,record.id):[],[open,shared?.views,record.id]);
  useLayoutEffect(()=>{
    if(open)locations.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true});
    else setLocationsFor(undefined);
  },[open,locations]);
  useLayoutEffect(()=>{
    // A destination can be reached from a scrolled list, including another display of this record.
    const dock=reader.current?.closest('.properties-dock');
    if(dock)dock.scrollTop=0;
  },[identity]);
  const definitions=type?.fields??[];
  const fields=definitions.filter(field=>field.id!==labelField&&(!review?.label||field.id!==review.field)&&!sourceReferenceKind(field)).flatMap(field=>{
    if(!Object.hasOwn(record.fields,field.id))return [];
    const value=record.fields[field.id];if(value===undefined||value===null||typeof value==='string'&&!value.trim())return [];
    return [{field,value:fieldValue(field,value,recordName)}];
  });
  const date=fields.find(({field})=>field.id===dateField);
  const name=record.fields[labelField];
  const dateInTitle=date&&typeof name==='string'&&title.includes(name)&&titleContainsDate(name,date.value);
  const bodyFields=recordBodyFields(record,type,labelField,dateField,review);
  const summary=fields.find(({field})=>field.id===bodyFields[0]?.id);
  const category=[...new Set([type?.label||'记录',layer,visibility].filter(Boolean))].join(' · ');
  const summaryHeading=useId();
  const summaryLabel=summary?.field.label?.trim()||summary?.field.id;
  const showLabel=summaryLabel&&!(summary?.field.id==='description'&&['说明','简介','描述','description'].includes(summaryLabel));
  const sharing=shared?'共享记录 · '+shared.count+' 处':undefined;
  const dateBadge=date&&!dateInTitle&&<span className="record-date" title={date.field.label||date.field.id}>{date.value}</span>;
  const reviewBadge=review?.label&&<strong>{review.label}</strong>;
  const writeAction=onWrite&&<button type="button" className="record-edit record-write" disabled={onWrite.disabled} onClick={onWrite.open}>
      {typeof record.mailuoNote==='string'&&record.mailuoNote.trim()?'继续写作':'写笔记'}</button>;
  return <section className="record-reading" hidden={hidden} aria-label="记录内容" ref={reader}>
    {back&&<div className="record-history">{back}{history}</div>}
    <div key={identity} className="record-identity" data-structure={structure?true:undefined}>
      <div className="record-heading">
        <Excerpt as="h2" lines={2} label="名称" value={title} compactToggle={!!structure}/>
        {structure&&dateBadge}
        {writer&&<PinRecord {...{writer,record,title}}/>}
        {onEdit&&<button type="button" className="record-edit" aria-label="编辑记录" aria-description={sharing} title={sharing} onClick={onEdit}>{structure?'编辑':'编辑记录'}</button>}
      </div>
      <div className="record-meta">
        {!structure&&dateBadge}
        {location?<div className="record-location" title={category} aria-description={category}>{location}</div>:<span>{category}</span>}
        {sharing&&<button ref={anchor} type="button" className="record-sharing" aria-expanded={open}
          aria-controls={open?locationId:undefined} onClick={()=>setLocationsFor(open?undefined:identity)}>{sharing}</button>}
        {!tools&&writeAction}
        {!structure&&reviewBadge}
      </div>
      {open&&<div className="record-places" role="group" aria-label="共享记录的位置" id={locationId} ref={locations}>
        {places.map(place=>{
          const current=place.viewId===shared.viewId&&place.displayId===displayId;
          const state=[place.hidden&&'隐藏',place.folded&&'已折叠'].filter(Boolean).join(' · ');
          return <button type="button" key={JSON.stringify([place.viewId,place.displayId])}
            disabled={current||!shared.locate} aria-current={current?'location':undefined}
            onClick={()=>{setLocationsFor(undefined);shared.locate?.(place.viewId,place.displayId);}}>
            <span>{shared.views.length>1&&place.viewLabel+' · '}{place.layerLabel}</span>
            {state&&<small>{state}</small>}<span aria-hidden="true">{current?'✓':'→'}</span>
          </button>;
        })}
        {shared.deleteAction&&<div className="record-sharing-delete">{shared.deleteAction}</div>}
      </div>}
      {tools&&<div className="reading-tools" role="group" aria-label="观察记录">
        {writeAction}{tools}
      </div>}
      {structure}
      {structure&&reviewBadge&&<div className="record-meta">{reviewBadge}</div>}
      {summary&&<div className="record-lead">
        {showLabel&&<h3 id={summaryHeading}>{summaryLabel}</h3>}
        <Excerpt as="p" lines={4} fitLines={8} label={showLabel?'内容':'说明'} describedBy={showLabel?summaryHeading:undefined}
          value={summary.value} open={expanded} onExpand={onExpand}/>
      </div>}
    </div>
    {typeof record.mailuoNote==='string'&&!!record.mailuoNote.trim()&&<div className="record-lead record-note" key={'note-'+record.id}>
      <h3>主题笔记</h3>
      <Excerpt as="p" lines={5} label="笔记" value={record.mailuoNote}/>
    </div>}
    {navigation}
    {fields.filter(entry=>entry!==date&&entry!==summary).map(({field,value})=><div className="record-reading__field" key={field.id}>
      <h3>{field.label?.trim()||field.id}</h3><p>{value}</p>
    </div>)}
    <RecordSources key={'sources-'+record.id} {...{record,type,snapshot,citations,citationActions,writer,title,sourceName,recordName}}/>
  </section>;
}

/** In the field editor, field references already have their own inputs.
 * Reuse the reader's source priority and verification actions without repeating them. */
export function recordLinks(record:RecordEntity,type?:TypeDefinition,citations?:CitationEvidenceSnapshot){
  const definitions=type?.fields??[],fieldSources=record.mailuoFieldSources===undefined?undefined:readFieldSources(record.mailuoFieldSources,definitions);
  const recordSources=[...new Set(declaredSourceIds(record.fields,definitions))];
  const references=new Map<string,{fields:string[];record:boolean}>();
  for(const entry of fieldSources?.fields??[]){
    const field=definitions.find(item=>item.id===entry.fieldId),base=field?.label?.trim()||entry.fieldId;
    const label=definitions.filter(item=>(item.label?.trim()||item.id)===base).length>1?`${base}（${entry.fieldId}）`:base;
    for(const id of entry.sourceIds){const item=references.get(id)??{fields:[],record:false};if(!item.fields.includes(label))item.fields.push(label);references.set(id,item);}
  }
  for(const id of recordSources){const item=references.get(id)??{fields:[],record:false};item.record=true;references.set(id,item);}
  const quotes=recordCitationsBySource(record.id,citations);
  for(const id of quotes.keys())if(!references.has(id))references.set(id,{fields:[],record:false});
  const linked=new Set(references.keys());
  return {references,quotes,linked,fieldSources};
}
function PinRecord({record,title,writer}:{record:RecordEntity;title:string;writer:Writer}){
  const active=writer.pinned.has(record.id),label=active?'显示固定窗口':'固定窗口';
  return <button type="button" className="record-edit record-pin" aria-label={label} title={label}
    disabled={!active&&writer.disabled} aria-pressed={active} onClick={()=>writer.open(record,title,true)}>
    <PinIcon/><span>{label}</span></button>;
}

export function RecordSources({record,type,snapshot,citations,citationActions,writer,title,sourceName,recordName,editing=false}:{
  record:RecordEntity;type?:TypeDefinition;snapshot:GraphSnapshot;citations?:CitationEvidenceSnapshot;
  citationActions?:CitationActions;writer?:Writer;title:string;sourceName:(id:string)=>string;recordName?:(id:string)=>string;editing?:boolean;
}){
  const {references,quotes,linked,fieldSources}=recordLinks(record,type,citations);
  const mentions=useMemo(()=>{
    const term=title.trim();
    if(!citations||!term)return [];
    return [...citations.citations.values()].filter(item=>item.target.kind==='record'&&item.target.id!==record.id&&item.locator.excerpt?.includes(term));
  },[citations,title,record.id]);
  const withText=useMemo(()=>{
    const ids=new Set<string>();
    for(const version of citations?.sourceVersions.values()??[]){
      if(version.pages?.some(page=>page.text))ids.add(version.sourceId);
    }
    return ids;
  },[citations?.sourceVersions]);
  const canRead=!!citations&&(citationActions?withText.size>0:[...linked].some(id=>withText.has(id)));
  const entries=[...references].filter(([id])=>!editing||quotes.has(id));
  function sources(){
    return <ul className="record-reading__sources">{entries.map(([id,usage])=>{
      const source=snapshot.sources.get(id),url=usableUrl(source?.url)??usableUrl(source?.uri);
      const items=quotes.get(id);
      if(editing&&items&&citations)return <li key={id}>{sourceName(id)}
        <RecordCitations actions={citationActions} items={items} snapshot={citations} title={sourceName(id)}/></li>;
      return <li key={id}>{source?(url?<SourceLink href={url}>{sourceName(id)} ↗</SourceLink>:<span>{sourceName(id)} · 无网址</span>):<span>找不到来源：{id}</span>}
        {(usage.fields.length>0||usage.record)&&<small>{[usage.fields.length?`依据字段：${usage.fields.join('、')}`:'',usage.record?'记录来源':''].filter(Boolean).join(' · ')}</small>}
        {typeof source?.archive_id==='string'&&source.archive_id.trim()&&<small>{source.archive_id}</small>}
        {typeof source?.note==='string'&&source.note.trim()&&<small>{source.note}</small>}
        {citations&&items&&<RecordCitations key={record.id} actions={citationActions} items={items} snapshot={citations} title={sourceName(id)}/>}
      </li>;
    })}</ul>;
  }
  return <>
    {(!!entries.length||canRead||editing&&writer)&&<div className={editing?'record-source-editor':'record-reading__field'}>
      <div className="record-heading">{!!entries.length&&<h3>{editing?'引文':'来源'}</h3>}
        {editing&&writer&&<PinRecord {...{writer,record,title}}/>}
        {editing&&writer&&<button type="button" className="record-edit" disabled={writer.disabled}
          onClick={()=>writer.open(record,title)}>{typeof record.mailuoNote==='string'&&record.mailuoNote.trim()?'继续写作':'写笔记'}</button>}
        {canRead&&<RecordSourceAction recordId={record.id} title={title} snapshot={citations}
          linked={linked} sourceTitle={sourceName} actions={citationActions}/>}
      </div>
      {!!entries.length&&sources()}
    </div>}
    {!editing&&citations&&!!mentions.length&&<section className="record-reading__field" aria-label="其他主题中的提及">
      <h3>其他主题中的提及</h3>
      {mentions.map(item=><div key={item.id}>
        <p>引文归属：{recordName?.(item.target.id)??'其他记录'} · {sourceName(item.locator.sourceId)}</p>
        <p>「{item.locator.excerpt}」</p>
        <RecordCitations snapshot={citations} items={[item]} title={sourceName(item.locator.sourceId)}/>
      </div>)}
    </section>}
    {!editing&&record.mailuoFieldSources!==undefined&&!fieldSources&&<p role="status">字段来源信息无法读取。</p>}
  </>;
}

import {SourceLink} from './SourceLink';
import {evidenceStatusLabel} from './evidence-status';
import {useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {AuthoredDisplayConfig,GraphSnapshot,RecordEntity} from '../../../packages/core-model/src/index.js';
import {declaredSourceIds} from '../../../packages/core-model/src/source-references.js';
import {readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import type {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import type {PresentationConfig} from './presentation';
import {comparisonLocations,observationSources,recordedDate,compareNeighbors,neighbors,observedRecords,timeline,type Link,type Observation} from './reading-observations';
import type {ComparisonGroup} from './comparison-place';
import {ComparisonPicker} from './ComparisonPicker';
import {recordBodyFields} from './RecordReading';
import {RecordCitations,recordCitationsBySource} from './CitationEvidence';
import './reading-observations.css';

export interface ReadingObservationsProps {
  mode:'compare'|'time';
  partner?:string;
  comparisonBody?:import('react').RefObject<HTMLDivElement|null>;
  layerId?:string;
  onCompare:(id:string,displayId:string)=>void;
  onChangePartner:()=>void;
  onWrite?:{disabled:boolean;open:()=>void};
  onRelation?:(displayId:string,primaryDisplayId:string)=>void;
  record:RecordEntity;
  snapshot:GraphSnapshot;
  config:AuthoredDisplayConfig;
  schema:Pick<SchemaRegistry,'getRelationType'|'getRecordType'>;
  dateField:string;
  labelField?:string;
  presentation?:PresentationConfig;
  contexts?:readonly ResearchContextDocument[];
  citations?:CitationEvidenceSnapshot;
  recordName:(id:string)=>string;
  sourceName:(id:string)=>string;
  onClose:()=>void;
  onHighlight:(nodeDisplayId?:string)=>void;
  onLocate:(nodeDisplayId:string)=>void;
}
type Props=ReadingObservationsProps & {references:ReturnType<typeof observationSources>};

function Sources({ids,p,prefix}:{ids:Iterable<string>;p:Props;prefix?:string}){
  return <>{Array.from(new Set(ids),(id,i)=>{
    const source=p.snapshot.sources.get(id);
    const href=[source?.url,source?.uri].find((v):v is string=>typeof v==='string'&&/^https?:\/\//i.test(v));
    const name=source?p.sourceName(id):'来源缺失';
    const target=prefix?prefix+'-'+(i+1):undefined;
    return <div className="ob-source" key={id}>
      {prefix&&<span>[{i+1}]</span>}
      {href?<SourceLink id={target} href={href}>{name} ↗</SourceLink>:<span id={target} tabIndex={-1}>{name}</span>}
    </div>;
  })}</>;
}

type Attribution={label:string;ids:string[]};

/** Each expandable record owns one bibliography. Numbers refer to sources, never to assertions. */
function linkName(claim:Link['assertion'],p:Props){
  const label=claim.fields[p.labelField??'name'];
  return typeof label==='string'&&label.trim()?label:p.schema.getRelationType(claim.relationTypeId)?.label||'关联';
}

function Assertions({links,p,attributions,partner}:{links:Link[];p:Props;attributions?:Attribution[];partner?:string}){
  const prefix=useId();
  const seen=new Set<string>();
  const destinations=useMemo(()=>partner?comparisonLocations(p.config,links,p.record.id,partner):undefined,
    [partner,p.config,links,p.record.id]);
  const entries=links.map(link=>{
    const {assertion:a,relationId}=link;
    const type=p.schema.getRelationType(a.relationTypeId);
    const fused=p.snapshot.relations.get(relationId)?.mailuoSemantics?.items.length;
    const ids=[...declaredSourceIds(a.fields,type?.fields??[]),...a.sourceIds??[],...p.references('relation',relationId,fused?a.id:undefined)];
    const shared=fused&&!seen.has(relationId)?p.references('relation',relationId):[];
    seen.add(relationId);
    return {a,relationId,type,ids,shared,locations:destinations?.get(link)??[]};
  });
  const bibliography=attributions?new Set([
    ...entries.flatMap(entry=>[...entry.ids,...entry.shared]),
    ...attributions.flatMap(item=>item.ids),
  ]):new Set<string>();
  const numbers=new Map(Array.from(bibliography,(id,i)=>[id,i+1]));
  function refs(ids:string[]){
    return Array.from(new Set(ids),id=>{
      const n=numbers.get(id),target=prefix+'-'+n;
      return <button key={id} type="button" className="ob-ref" aria-label={'来源 '+n} aria-describedby={target}
        onClick={e=>e.currentTarget.ownerDocument.getElementById(target)?.focus()}>[{n}]</button>;
    });
  }
  return <>{entries.map(({a,relationId,type,ids,shared,locations})=>{
    const name=linkName(a,p);
    const status=evidenceStatusLabel(a.fields[p.presentation?.evidencePolicy.relationStatusField??'status'],p.presentation);
    const date=recordedDate(a.fields[p.dateField]).label;
    return <div className="ob-link" key={JSON.stringify([relationId,a.id])}>
      <b>{name}{a.completion&&' · 未补全'}</b>{attributions&&refs(ids)}
      {p.onRelation&&locations.map(({id,layer,firstDisplayId},index)=><button type="button" key={id} className="ob-location"
        onClick={()=>p.onRelation?.(id,firstDisplayId)}>在「{layer}」中查看{locations.length>1?' · '+(index+1):''}</button>)}
      {(date||status)&&<div className="ob-date">{[date,status].filter(Boolean).join(' · ')}</div>}
      {Object.entries(a.roles).map(([role,members])=><div key={role}>
        <span>{roleLabel(role,type?.roles[role]?.label)}</span> {members.map(p.recordName).join('、')||'待补全'}
      </div>)}
      {typeof a.fields.description==='string'&&a.fields.description&&<div>{a.fields.description}</div>}
      {!attributions&&<Sources ids={ids} p={p}/>}
      {!!shared.length&&(attributions?<div>整条关系的来源{refs(shared)}</div>:
        <details><summary>整条关系的来源</summary><Sources ids={shared} p={p}/></details>)}
    </div>;
  })}
    {!!numbers.size&&<div className="ob-sources">
      {attributions?.map(({label,ids},i)=><div className="ob-attribution" key={i}>{label}{refs(ids)}</div>)}
      <Sources ids={numbers.keys()} p={p} prefix={prefix}/>
    </div>}
  </>;
}

function RecordRow({row,links,p,date}:{row:Observation;links:Link[];p:Props;date?:string}){
  const {record,displays}=row,name=p.recordName(record.id);
  const definitions=p.schema.getRecordType(record.typeId)?.fields??[];
  const fields=readFieldSources(record.mailuoFieldSources,definitions)?.fields??[];
  const sources=[...declaredSourceIds(record.fields,definitions),...p.references('record',record.id)];
  const attributions:Attribution[]=sources.length?[{label:'记录',ids:sources}]:[];
  for(const {fieldId,sourceIds} of fields){
    if(!sourceIds.length)continue;
    const label=definitions.find(f=>f.id===fieldId)?.label?.trim()||fieldId;
    const duplicate=definitions.some(f=>f.id!==fieldId&&(f.label?.trim()||f.id)===label);
    attributions.push({label:duplicate?label+'（'+fieldId+'）':label,ids:sourceIds});
  }
  const status=evidenceStatusLabel(record.fields[p.presentation?.fieldRoles.evidenceStatus??'review'],p.presentation);
  const evidence=!!(links.length||attributions.length);
  const compare=p.mode==='compare'&&evidence;
  const caption=links.length&&p.mode==='compare'?
    [...new Set(links.map(link=>linkName(link.assertion,p)))].join(' · '):
    links.length?'关联'+(attributions.length?'与来源':''):'来源';
  const target=(id:string,title:string,compact=false)=><button type="button" key={id} aria-label={'定位 '+title}
    className={compact?'ob-locate':undefined}
    onPointerMove={event=>!event.buttons&&event.pointerType!=='touch'&&p.onHighlight(id)} onPointerLeave={()=>p.onHighlight()}
    onFocus={()=>p.onHighlight(id)} onBlur={()=>p.onHighlight()} onClick={()=>{p.onHighlight();p.onLocate(id);}}>
    {compact?<>定位 <span aria-hidden="true">→</span></>:<><span>{title}</span><span aria-hidden="true">◎</span></>}
  </button>;
  const position=displays.length===1?target(displays[0].id,name,compare):<details className="ob-positions">
    <summary>{compare?'定位':name} · {displays.length} 处</summary>
    {displays.map(({id,layerId},i)=>target(id,(p.config.layers.find(l=>l.id===layerId)?.name||'图层')+' · '+(i+1)))}
  </details>;
  return <div className="ob-row" data-comparison-record={record.id}>
    {(date||status)&&<div className="ob-date">{[date,status].filter(Boolean).join(' · ')}</div>}
    {!compare&&position}
    {evidence&&<details className="ob-evidence" data-compare={compare||undefined}>
      <summary>{compare?<><span>{name}</span><small>{caption}</small></>:caption}</summary>
      <Assertions links={links} p={p} attributions={attributions}/>
    </details>}
    {compare&&position}
  </div>;
}

function Group({title,count,expanded=true,children,section,preview}:{
  title:string;count:number;expanded?:boolean;children:ReactNode;section?:ComparisonGroup;preview?:string;
}){
  return <details className="ob-group" data-comparison-group={section} open={expanded&&count>0}>
    <summary>{title} <strong>{count}</strong>{preview&&<span className="ob-preview">{preview}</span>}</summary>
    {children}
  </details>;
}

type BodyContext=Pick<ReadingObservationsProps,'presentation'|'schema'|'labelField'|'dateField'|'citations'|'recordName'|'sourceName'>;
export function ComparisonBodies({primary,other,p}:{primary:RecordEntity;other:RecordEntity;p:BodyContext}){
  return <div className="ob-bodies">
    <ComparisonBody record={primary} p={p}/>
    <ComparisonBody record={other} p={p}/>
  </div>;
}
function ComparisonBody({record,p}:{record:RecordEntity;p:BodyContext}){
  const statusField=p.presentation?.fieldRoles.evidenceStatus??'review';
  const fields=recordBodyFields(record,p.schema.getRecordType(record.typeId),p.labelField??'name',p.dateField,
    {field:statusField,label:evidenceStatusLabel(record.fields[statusField],p.presentation)});
  const note=typeof record.mailuoNote==='string'&&record.mailuoNote.trim()?record.mailuoNote:'';
  const quotes=recordCitationsBySource(record.id,p.citations);
  return <section className="ob-record-body" aria-label={'内容 · '+p.recordName(record.id)}>
    <h3>{p.recordName(record.id)}</h3>
    {fields.map(field=><div key={field.id}>
      <h4>{field.id==='description'&&(!field.label?.trim()||['说明','简介','描述','description'].includes(field.label.trim()))?'正文':field.label?.trim()||field.id}</h4>
      <p>{record.fields[field.id] as string}</p>
    </div>)}
    {note&&<div><h4>主题笔记</h4><p>{note}</p></div>}
    {p.citations&&Array.from(quotes,([id,items])=><div key={id}>
      <h4>{p.sourceName(id)}</h4><RecordCitations snapshot={p.citations!} items={items} title={p.sourceName(id)}/>
    </div>)}
    {!fields.length&&!note&&!quotes.size&&<p>暂无正文、笔记或引文</p>}
  </section>;
}

function ObservationView(p:Props){
  const top=useRef<HTMLDivElement>(null);
  const {config,record,snapshot,recordName,mode}=p;
  const partner=p.partner??'';
  const [layer,setLayer]=useState('');
  const [all,setAll]=useState(false);
  const records=useMemo(()=>observedRecords(snapshot,config),[snapshot,config]);
  const left=useMemo(()=>neighbors(snapshot,records,record.id),[snapshot,records,record.id]);
  const right=useMemo(()=>partner?neighbors(snapshot,records,partner):new Map<string,Link[]>(),[snapshot,records,partner]);
  const other=records.has(partner)?partner:'';
  const noteAction=typeof record.mailuoNote==='string'&&record.mailuoNote.trim()?'继续写作':'写笔记';
  const subject=recordName(record.id);
  const comparison=compareNeighbors(left,right,record.id,other);
  useLayoutEffect(()=>{
    const dock=top.current?.closest('.properties-dock');
    if(dock)dock.scrollTop=0;
    const focus=top.current?.querySelector<HTMLInputElement>('.ob-find')??top.current;
    focus?.focus({preventScroll:true});
  },[mode,other]);
  const names=(ids:string[])=>ids.slice(0,3).map(id=>recordName(id)).join('、')+(ids.length>3?'…':'');
  const paired=(id:string)=>{
    const links=[...(left.get(id)??[]),...(right.get(id)??[])];
    // The same hyperedge can justify both sides of a shared neighbor.
    const distinct=new Map(links.map(l=>[JSON.stringify([l.relationId,l.assertion.id]),l]));
    return <RecordRow key={id} p={p} row={records.get(id)!} links={Array.from(distinct.values())}/>;
  };
  const rows=layer?observedRecords(snapshot,config,layer):records;
  const dates=mode==='time'?timeline(Array.from(rows.values()).filter(({record:r})=>all||left.has(r.id)||r.id===record.id),p.dateField):undefined;
  const entry=({record:r,date,...row}:NonNullable<typeof dates>['dated'][number])=>
    <RecordRow key={r.id} row={{record:r,...row}} links={left.get(r.id)??[]} p={p} date={date.label}/>;
  return <div className="reading-observations" ref={top} role="region" aria-label={mode==='compare'?'关联比较':'时间顺序'}
    tabIndex={-1} onKeyDown={event=>{
      if(event.key!=='Escape'||event.nativeEvent.isComposing)return;
      event.stopPropagation();
      p.onClose();
    }}>
    <div className="ob-controls">
      <button type="button" onClick={p.onClose} aria-label="返回记录">← 返回记录</button>
      {mode==='compare'&&other&&p.onWrite?
        <button type="button" className="ob-write" disabled={p.onWrite.disabled}
          aria-label={noteAction+' · '+subject} onClick={p.onWrite.open}>
          <b>{subject}</b><small>{noteAction}</small>
        </button>:<div className="ob-primary"><b>{subject}</b></div>}
      {mode==='compare'?other&&<button type="button" className="ob-partner" onClick={p.onChangePartner}>
        <span>{recordName(other)}</span><small>更换</small>
      </button>:<div className="ob-filters">
        <select aria-label="时间范围" value={all?'all':'related'} onChange={e=>{p.onHighlight();setAll(e.target.value==='all');}}>
          <option value="related">关联记录</option><option value="all">整张图</option>
        </select>
        {config.layers.length>1&&<select aria-label="筛选图层" value={layer} onChange={e=>{p.onHighlight();setLayer(e.target.value);}}>
          <option value="">全部图层</option>
          {config.layers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
        </select>}
      </div>}
    </div>
    {mode==='compare'&&!other&&<ComparisonPicker records={records} anchor={record.id} layerId={p.layerId}
      links={left} dateField={p.dateField} recordName={recordName} layerName={id=>config.layers.find(layer=>layer.id===id)?.name??''}
      highlight={p.onHighlight} choose={p.onCompare}/>}
    {mode==='compare'&&other&&<div className="ob-content" ref={p.comparisonBody} key={other}>
      <ComparisonBodies primary={record} other={records.get(other)!.record} p={p}/>
      <Group section="direct" title="直接关联" count={comparison.direct.length} expanded={comparison.direct.length<=2}>
        <Assertions links={comparison.direct} p={p} partner={other}/>
      </Group>
      <Group section="common" title="共同关联" count={comparison.common.length}>{comparison.common.map(paired)}</Group>
      <Group section="primary" preview={names(comparison.onlyLeft)} title={'仅 '+recordName(record.id)+' 关联'} count={comparison.onlyLeft.length} expanded={false}>{comparison.onlyLeft.map(paired)}</Group>
      <Group section="partner" preview={names(comparison.onlyRight)} title={'仅 '+recordName(other)+' 关联'} count={comparison.onlyRight.length} expanded={false}>{comparison.onlyRight.map(paired)}</Group>
    </div>}
    {dates&&<div className="ob-content" key={JSON.stringify([layer,all])}>
      <Group title="按记录时间" count={dates.dated.length}>{dates.dated.map(entry)}</Group>
      {!!dates.unsorted.length&&<Group title="其他时间记载" count={dates.unsorted.length}>{dates.unsorted.map(entry)}</Group>}
      {!!dates.unknown.length&&<Group title="日期未录" count={dates.unknown.length} expanded={!dates.dated.length}>{dates.unknown.map(entry)}</Group>}
    </div>}
  </div>;
}

export function ReadingObservations(p:ReadingObservationsProps){
  const references=useMemo(()=>observationSources(p.contexts??[],p.citations?.citations.values()??[]),[p.contexts,p.citations]);
  return <ObservationView key={JSON.stringify([p.record.id,p.mode])} {...p} references={references}/>;
}

import {useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {AuthoredDisplayConfig,GraphSnapshot,RecordEntity} from '../../../packages/core-model/src/index.js';
import {declaredSourceIds} from '../../../packages/core-model/src/source-references.js';
import {readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import type {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import type {PresentationConfig} from './presentation';
import {observationSources,recordedDate,compareNeighbors,neighbors,observedRecords,timeline,type Link,type Observation} from './reading-observations';
import './reading-observations.css';

export interface ReadingObservationsProps {
  mode:'compare'|'time';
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

const statusLabels:Record<string,string>={candidate:'待核验',inference:'研究推断',contested:'存在争议',source_claim:'据来源提出',verified:'已核验'};
function statusLabel(p:Props,status:unknown){
  if(typeof status==='string'&&status)return p.presentation?.evidencePolicy.statusLabels[status]??statusLabels[status]??status;
}

function Sources({ids,p}:{ids:string[];p:Props}){
  return <>{Array.from(new Set(ids),id=>{
    const source=p.snapshot.sources.get(id);
    const href=[source?.url,source?.uri].find((v):v is string=>typeof v==='string'&&/^https?:\/\//i.test(v));
    const name=source?p.sourceName(id):'来源缺失';
    return <div className="ob-source" key={id}>{href?<a href={href} target="_blank" rel="noreferrer">{name} ↗</a>:name}</div>;
  })}</>;
}

function Assertions({links,p}:{links:Link[];p:Props}){
  const seen=new Set<string>();
  return <>{links.map(({assertion:a,relationId})=>{
    const type=p.schema.getRelationType(a.relationTypeId);
    const label=a.fields[p.labelField??'name'];
    const name=typeof label==='string'&&label.trim()?label:type?.label||'关联';
    const fused=p.snapshot.relations.get(relationId)?.mailuoSemantics?.items.length;
    const ids=[...declaredSourceIds(a.fields,type?.fields??[]),...a.sourceIds??[],...p.references('relation',relationId,fused?a.id:undefined)];
    const shared=fused&&!seen.has(relationId)?p.references('relation',relationId):[];
    seen.add(relationId);
    const status=statusLabel(p,a.fields[p.presentation?.evidencePolicy.relationStatusField??'status']);
    const date=recordedDate(a.fields[p.dateField]).label;
    return <div className="ob-link" key={JSON.stringify([relationId,a.id])}>
      <b>{name}{a.completion&&' · 未补全'}</b>
      {(date||status)&&<div className="ob-date">{[date,status].filter(Boolean).join(' · ')}</div>}
      {Object.entries(a.roles).map(([role,members])=><div key={role}>
        <span>{roleLabel(role,type?.roles[role]?.label)}</span> {members.map(p.recordName).join('、')||'待补全'}
      </div>)}
      {typeof a.fields.description==='string'&&a.fields.description&&<div>{a.fields.description}</div>}
      <Sources ids={ids} p={p}/>
      {!!shared.length&&<details><summary>整条关系的来源</summary><Sources ids={shared} p={p}/></details>}
    </div>;
  })}</>;
}

function RecordRow({row,links,p,date}:{row:Observation;links:Link[];p:Props;date?:string}){
  const {record,displays}=row,name=p.recordName(record.id);
  const definitions=p.schema.getRecordType(record.typeId)?.fields??[];
  const fields=readFieldSources(record.mailuoFieldSources,definitions)?.fields??[];
  const sources=[...declaredSourceIds(record.fields,definitions),...p.references('record',record.id)];
  const status=statusLabel(p,record.fields[p.presentation?.fieldRoles.evidenceStatus??'review']);
  const target=(id:string,title:string)=><button type="button" key={id} aria-label={'定位 '+title}
    onPointerEnter={()=>p.onHighlight(id)} onPointerLeave={()=>p.onHighlight()}
    onFocus={()=>p.onHighlight(id)} onBlur={()=>p.onHighlight()} onClick={()=>{p.onHighlight();p.onLocate(id);}}>
    <span>{title}</span><span aria-hidden="true">◎</span>
  </button>;
  return <div className="ob-row">
    {(date||status)&&<div className="ob-date">{[date,status].filter(Boolean).join(' · ')}</div>}
    {displays.length===1?target(displays[0].id,name):<details>
      <summary>{name} · {displays.length} 处</summary>
      {displays.map(({id,layerId},i)=>target(id,(p.config.layers.find(l=>l.id===layerId)?.name||'图层')+' · '+(i+1)))}
    </details>}
    {!!(links.length||sources.length||fields.length)&&<details className="ob-evidence">
      <summary>{links.length?'关联'+(sources.length||fields.length?'与来源':''):'来源'}</summary>
      <Sources ids={sources} p={p}/>
      {fields.map(({fieldId,sourceIds})=><div key={fieldId}>
        {definitions.find(f=>f.id===fieldId)?.label||'字段来源'}<Sources ids={sourceIds} p={p}/>
      </div>)}
      <Assertions links={links} p={p}/>
    </details>}
  </div>;
}

function Group({title,count,expanded=true,children}:{title:string;count:number;expanded?:boolean;children:ReactNode}){
  return <details className="ob-group" open={expanded&&count>0}>
    <summary>{title} <strong>{count}</strong></summary>
    {children}
  </details>;
}

function ObservationView(p:Props){
  const top=useRef<HTMLDivElement>(null);
  const {config,record,snapshot,recordName,mode}=p;
  const [partner,setPartner]=useState('');
  const [layer,setLayer]=useState('');
  const [all,setAll]=useState(false);
  const records=useMemo(()=>observedRecords(snapshot,config),[snapshot,config]);
  const left=useMemo(()=>neighbors(snapshot,records,record.id),[snapshot,records,record.id]);
  const right=useMemo(()=>partner?neighbors(snapshot,records,partner):new Map<string,Link[]>(),[snapshot,records,partner]);
  const choices=useMemo(()=>{
    const groups=new Map(config.layers.map(l=>[l.id,{title:l.name,ids:[] as string[]}]));
    for(const [id,row] of records){
      if(id!==record.id)groups.get(row.displays[0].layerId)?.ids.push(id);
    }
    return Array.from(groups.values()).filter(g=>g.ids.length);
  },[records,config,record.id]);
  const other=records.has(partner)?partner:'';
  const comparison=compareNeighbors(left,right,record.id,other);
  useLayoutEffect(()=>{
    const dock=top.current?.closest('.properties-dock');
    if(dock)dock.scrollTop=0;
    top.current?.focus({preventScroll:true});
  },[]);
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
      <b>{recordName(record.id)}</b>
      {mode==='compare'?<select aria-label="对比对象" value={other} onChange={e=>{p.onHighlight();setPartner(e.target.value);}}>
        <option value="">{choices.length?'选择对比对象':'暂无其他记录'}</option>
        {choices.map(group=><optgroup key={group.ids[0]} label={group.title}>
          {group.ids.map(id=><option key={id} value={id}>{recordName(id)}</option>)}
        </optgroup>)}
      </select>:<div className="ob-filters">
        <select aria-label="时间范围" value={all?'all':'related'} onChange={e=>{p.onHighlight();setAll(e.target.value==='all');}}>
          <option value="related">关联记录</option><option value="all">整张图</option>
        </select>
        {config.layers.length>1&&<select aria-label="筛选图层" value={layer} onChange={e=>{p.onHighlight();setLayer(e.target.value);}}>
          <option value="">全部图层</option>
          {config.layers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
        </select>}
      </div>}
    </div>
    {mode==='compare'&&other&&<div className="ob-content" key={other}>
      <Group title="直接关联" count={comparison.direct.length} expanded={comparison.direct.length<=2}>
        <Assertions links={comparison.direct} p={p}/>
      </Group>
      <Group title="共同关联" count={comparison.common.length}>{comparison.common.map(paired)}</Group>
      <Group title={'仅 '+recordName(record.id)+' 关联'} count={comparison.onlyLeft.length} expanded={false}>{comparison.onlyLeft.map(paired)}</Group>
      <Group title={'仅 '+recordName(other)+' 关联'} count={comparison.onlyRight.length} expanded={false}>{comparison.onlyRight.map(paired)}</Group>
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

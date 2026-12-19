import {useMemo,useState} from 'react';
import {CitationComposer,type CitationActions} from './CitationComposer';
import {nearbyText,pageName,versionName} from './citation-labels';
import {listSourceVersions,resolveCitationEvidence,sourceVersionText,type CitationEntity,type SourceVersionEntity,type CitationEvidence as ResolvedEvidence,type TextRange} from '../../../packages/citation-engine/src/index.js';
import './citation-evidence.css';

export interface CitationEvidenceSnapshot {
  sources:ReadonlyMap<string,{id:string;[key:string]:unknown}>;
  sourceVersions:ReadonlyMap<string,SourceVersionEntity>;
  citations:ReadonlyMap<string,CitationEntity>;
}

const unavailableReason:Record<string,string>={
  'version-unavailable':'核对目标版本不可得',
  'source-mismatch':'核对目标与来源不一致',
  'text-unavailable':'核对目标版本没有正文',
  'page-missing':'核对目标版本缺少该页',
};
const comparisonReason:Record<string,string>={
  'excerpt-missing':'未登记摘录',
  'range-missing':'未登记区间',
  'range-out-of-bounds':'原区间超出该页正文',
  'not-checked':'无法核对',
};
function sourceName(snapshot:CitationEvidenceSnapshot,sourceId:string):string{
  const source=snapshot.sources.get(sourceId);
  return typeof source?.title==='string'&&source.title.trim()?source.title:'未命名来源';
}
function sourceLocator(snapshot:CitationEvidenceSnapshot,sourceId:string):string|undefined{
  const source=snapshot.sources.get(sourceId);
  for(const key of ['archive_id','uri','url'])if(typeof source?.[key]==='string'&&source[key])return String(source[key]);
  return undefined;
}
function evidenceLabel(evidence:ResolvedEvidence):string{
  if(evidence.state==='verified')return '摘录与正文一致';
  if(evidence.state==='needs-relocation')return '需重新定位';
  if(evidence.check.original.availability!=='available')return '无法核对（旧版正文不可得）';
  if(evidence.check.original.comparison!=='match')return '无法核对（旧版定位与摘录不符）';
  const availability=evidence.check.target.availability;
  return `无法核对（${unavailableReason[availability]??comparisonReason[evidence.check.target.comparison]??availability}）`;
}
/** Highlight is rendered only for a checked range; candidates never become a highlight. */
function MarkedText({text,range,highlightId,oldHighlightId}:{text:string;range:TextRange|null|undefined;highlightId?:string;oldHighlightId?:string}){
  if(!range)return <>{text}</>;
  const points=Array.from(text),start=range.start,end=range.end;
  if(start<0||end>points.length||end<=start)return <>{text}</>;
  return <>{points.slice(0,start).join('')}<mark {...(highlightId?{'data-citation-highlight':highlightId}:{'data-old-citation-highlight':oldHighlightId})}>{points.slice(start,end).join('')}</mark>{points.slice(end).join('')}</>;
}

type Reverify=CitationActions['onReverify'];
function CitationRow({citation,snapshot,versions,title,saving,onReverify,withinSource}:{
  citation:CitationEntity; snapshot:CitationEvidenceSnapshot;
  withinSource?:boolean;
  versions:readonly SourceVersionEntity[];title:string;saving?:boolean;onReverify?:Reverify;
}){
  const [targetVersionId,setTargetVersionId]=useState<string|undefined>(undefined);
  const [review,setReview]=useState(false);
  const [limit,setLimit]=useState(8);
  const editing=!!onReverify&&(!withinSource||review);
  const [showOld,setShowOld]=useState(false);
  const [error,setError]=useState('');
  const evidence=resolveCitationEvidence(citation,versions,targetVersionId);
  const sourceVersions=listSourceVersions(versions,citation.locator.sourceId);
  const targetVersion=evidence.targetVersion;
  const targetPageText=sourceVersionText(targetVersion,citation.locator.pageId);
  const targetHighlight=evidence.check.target.highlight;
  const candidates=evidence.check.target.candidates;
  const showCandidates=evidence.state==='needs-relocation'&&candidates.ranges.length>0;
  const canConfirm=targetHighlight&&(citation.status==='unverified'||evidence.targetVersionId!==citation.locator.versionId);
  const context=useMemo(()=>showCandidates&&targetPageText?Array.from(targetPageText):[],[showCandidates,targetPageText]);
  async function reverify(range:TextRange){
    if(!onReverify||!evidence.targetVersionId)return;
    setError('');
    try{
      await onReverify(citation.id,citation.locator,{...citation.locator,versionId:evidence.targetVersionId,
        range:{start:range.start,end:range.end}});
      setReview(false);
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
  }
  return <article className="citation" data-citation-id={citation.id} aria-label={`引文 · ${title}`}>
    <header className="citation-head">
      {!withinSource&&<strong>{title}</strong>}
      <span className="citation-status" data-citation-state={evidence.state}>{evidenceLabel(evidence)}</span>
    </header>
    <dl className="citation-meta">
      <div><dt>绑定版本</dt><dd>{versionName(sourceVersions,citation.locator.versionId)} · {pageName(evidence.originalVersion,citation.locator.pageId)}</dd></div>
      {!withinSource&&sourceLocator(snapshot,citation.locator.sourceId)&&<div><dt>书目/馆藏</dt><dd>{sourceLocator(snapshot,citation.locator.sourceId)}</dd></div>}
      <div><dt>摘录</dt><dd>「{citation.locator.excerpt}」</dd></div>
      <div><dt>人工确认</dt><dd>{citation.status==='verified'?'已确认绑定位置':'待人工确认'}</dd></div>
    </dl>
    {sourceVersions.length>1&&<label className="field">核对目标版本
      <select aria-label="核对目标版本" value={evidence.targetVersionId??''} disabled={saving} onChange={event=>{setTargetVersionId(event.target.value||undefined);setLimit(8);setReview(false);setError('');}}>
        {sourceVersions.map(version=><option key={version.versionId} value={version.versionId}>{versionName(sourceVersions,version.versionId)}</option>)}
      </select>
    </label>}
    {targetPageText!==undefined&&<div className="citation-target">
      <h4>正文 · {versionName(sourceVersions,evidence.targetVersionId)}</h4>
      <p className="citation-page" data-citation-page={citation.locator.pageId}>
        <MarkedText text={targetPageText} range={targetHighlight} highlightId={targetHighlight?citation.id:undefined}/>
      </p>
    </div>}
    {withinSource&&onReverify&&(canConfirm||showCandidates)&&<button type="button" className="zoom-chip" aria-expanded={review}
      disabled={saving} onClick={()=>setReview(!review)}>{review?'结束核对':'核对定位'}</button>}
    {targetHighlight&&editing&&canConfirm&&
      <button type="button" className="zoom-chip" disabled={saving} onClick={()=>void reverify(targetHighlight)}>确认当前定位</button>}
    {evidence.state==='needs-relocation'&&<div className="citation-warning" role="alert">
      <p>{evidence.check.target.highlightReason==='ambiguous'?
        `本页有 ${candidates.ranges.length} 处相同摘录，请核对位置。`:'原定位与摘录失配。请先查看旧版依据，再核对新位置。'}</p>
      {showCandidates&&<ul aria-label="同页候选">{candidates.ranges.slice(0,limit).map((range,index)=><li key={`${range.start}-${range.end}`}>
        <p className="citation-snippet">{nearbyText(context,range)}</p>
        {evidence.targetVersionId===citation.locator.versionId&&citation.locator.range?.start===range.start&&
          citation.locator.range.end===range.end&&<span className="citation-status">原登记位置</span>}
        {editing&&<button type="button" className="zoom-chip" aria-label={`确认新位置 · 候选 ${index+1}`}
          disabled={saving||!evidence.targetVersionId}
          onClick={()=>void reverify(range)}>采用这个位置</button>}
      </li>)}</ul>}
      {showCandidates&&candidates.ranges.length>limit&&<button type="button" className="zoom-chip"
        onClick={()=>setLimit(limit+8)}>更多匹配（剩余 {candidates.ranges.length-limit}）</button>}
    </div>}
    <button type="button" className="zoom-chip" onClick={()=>setShowOld(value=>!value)}>{showOld?'收起旧版依据':'查看旧版依据'}</button>
    {showOld&&<div className="citation-old" aria-label="旧版依据">
      <h4>旧版依据</h4>
      {evidence.previousLocators.map(locator=>{
        const version=versions.find(item=>item.sourceId===locator.sourceId&&item.versionId===locator.versionId);
        const text=sourceVersionText(version,locator.pageId);
        const oldHighlight=resolveCitationEvidence({...citation,locator,originalLocator:locator},versions,locator.versionId).check.original.highlight;
        return <section key={`${locator.versionId}/${locator.pageId}/${locator.range?.start}-${locator.range?.end}`}>
          <p className="help">{versionName(sourceVersions,locator.versionId)} · {pageName(version,locator.pageId)} · 「{locator.excerpt??'无摘录'}」</p>
          {text!==undefined
            ?<p className="citation-page">{<MarkedText text={text} range={oldHighlight} oldHighlightId={citation.id}/>}</p>
            :<p className="help">该旧版本或页没有正文，仅保留原书目/档案定位。</p>}
        </section>;
      })}
    </div>}
    {error&&<p role="alert">{error}</p>}
    <details><summary>技术信息</summary><dl className="citation-meta">
      <div><dt>引文 ID</dt><dd>{citation.id}</dd></div>
      <div><dt>版本 ID</dt><dd>{citation.locator.versionId}</dd></div>
      <div><dt>页面 ID</dt><dd>{citation.locator.pageId}</dd></div>
      {citation.locator.range&&<div><dt>码点区间</dt><dd>{citation.locator.range.start}–{citation.locator.range.end}</dd></div>}
    </dl></details>
  </article>;
}

/** A record citation is not a field attribution, even if both refer to the same source. */
export function recordCitationsBySource(recordId:string,snapshot?:CitationEvidenceSnapshot){
  const groups=new Map<string,CitationEntity[]>();
  for(const citation of snapshot?.citations.values()??[]){
    if(citation.target.kind!=='record'||citation.target.id!==recordId)continue;
    const id=citation.locator.sourceId;
    const group=groups.get(id)??[];
    group.push(citation);
    groups.set(id,group);
  }
  return groups;
}

export function RecordCitations({snapshot,items,title,actions}:{
  actions?:CitationActions;
  snapshot:CitationEvidenceSnapshot;items:readonly CitationEntity[];title:string;
}){
  const versions=[...snapshot.sourceVersions.values()];
  return <details className="citation-evidence">
    <summary>记录引文 · {items.length}</summary>
    {items.map(citation=><CitationRow key={citation.id} citation={citation} snapshot={snapshot}
      versions={versions} title={title} withinSource saving={actions?.saving} onReverify={actions?.onReverify}/>)}
  </details>;
}

/**
 * UI-07 evidence reader for one selected relation: P05 citations, conservative
 * highlighting, "需重新定位" with candidates, old-version review and an explicit
 * confirmation command. The reader only shows a highlight for a checked range;
 * closing/expanding it never changes selection, camera or persisted data.
 */
export function CitationEvidence({relation,snapshot,sourceTitle=sourceId=>sourceName(snapshot,sourceId),linked,saving,onReverify,onSetCitation}:{
  relation:{id:string}; snapshot:CitationEvidenceSnapshot;
  sourceTitle?:(sourceId:string)=>string;linked?:ReadonlySet<string>;saving?:boolean;
  onReverify?:Reverify;
  onSetCitation?:(citation:CitationEntity)=>void|Promise<void>;
}){
  const citations=[...snapshot.citations.values()].filter(citation=>citation.target.kind==='relation'&&citation.target.id===relation.id);
  const versions=[...snapshot.sourceVersions.values()];
  const related=new Set([...linked??[],...citations.map(citation=>citation.locator.sourceId)]);
  return <section className="citation-evidence" aria-label="引用与版本证据">
    <h3>引用与版本</h3>
    {!citations.length&&<p className="help">这条关系暂无版本化引文。</p>}
    {citations.map(citation=><CitationRow key={citation.id} citation={citation} snapshot={snapshot} versions={versions}
      title={sourceTitle(citation.locator.sourceId)} saving={saving} onReverify={onReverify}/>)}
    {onSetCitation&&<details className="citation-form"><summary>登记引文</summary>
      <CitationComposer target={{kind:'relation',id:relation.id}} snapshot={snapshot} sourceTitle={sourceTitle} linked={related}
        saving={saving} onSetCitation={onSetCitation}/>
    </details>}
  </section>;
}

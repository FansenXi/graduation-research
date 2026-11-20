import {useState} from 'react';
import {listSourceVersions,resolveCitationEvidence,sourceVersionText,type CitationEntity,type CitationLocator,type SourceVersionEntity,type CitationEvidence as ResolvedEvidence,type TextRange} from '../../../packages/citation-engine/src/index.js';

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
  const title=typeof source?.title==='string'?source.title:undefined;
  return title?`${title}（${sourceId}）`:sourceId;
}
function sourceLocator(snapshot:CitationEvidenceSnapshot,sourceId:string):string|undefined{
  const source=snapshot.sources.get(sourceId);
  for(const key of ['archive_id','uri','url'])if(typeof source?.[key]==='string'&&source[key])return `${key}: ${String(source[key])}`;
  return undefined;
}
function evidenceLabel(evidence:ResolvedEvidence):string{
  if(evidence.state==='verified')return '已核对';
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

function CitationRow({citation,snapshot,versions,onReverify}:{
  citation:CitationEntity; snapshot:CitationEvidenceSnapshot;
  versions:readonly SourceVersionEntity[];
  onReverify?:(citationId:string,expectedLocator:CitationLocator,locator:CitationLocator)=>void;
}){
  const [targetVersionId,setTargetVersionId]=useState<string|undefined>(undefined);
  const [showOld,setShowOld]=useState(false);
  const evidence=resolveCitationEvidence(citation,versions,targetVersionId);
  const sourceVersions=listSourceVersions(versions,citation.locator.sourceId);
  const targetVersion=evidence.targetVersion;
  const targetPageText=sourceVersionText(targetVersion,citation.locator.pageId);
  const targetHighlight=evidence.check.target.highlight;
  const candidates=evidence.check.target.candidates;
  const showCandidates=evidence.state==='needs-relocation'&&candidates.ranges.length>0;
  return <article className="citation" data-citation-id={citation.id} aria-label={`引文 ${citation.id}`}>
    <header className="citation-head">
      <strong>{sourceName(snapshot,citation.locator.sourceId)}</strong>
      <span className="citation-status" data-citation-state={evidence.state}>{evidenceLabel(evidence)}</span>
    </header>
    <dl className="citation-meta">
      <div><dt>引文 ID</dt><dd>{citation.id}</dd></div>
      <div><dt>绑定版本</dt><dd>{citation.locator.versionId}</dd></div>
      <div><dt>页</dt><dd>{citation.locator.pageId}</dd></div>
      <div><dt>码点区间</dt><dd>{citation.locator.range?`${citation.locator.range.start}–${citation.locator.range.end}`:'未登记'}</dd></div>
      {sourceLocator(snapshot,citation.locator.sourceId)&&<div><dt>书目/馆藏</dt><dd>{sourceLocator(snapshot,citation.locator.sourceId)}</dd></div>}
      <div><dt>摘录</dt><dd>「{citation.locator.excerpt}」</dd></div>
      <div><dt>核查状态</dt><dd>{citation.status==='verified'?'已由用户确认':'未确认'}</dd></div>
    </dl>
    {sourceVersions.length>1&&<label className="field">核对目标版本
      <select aria-label="核对目标版本" value={evidence.targetVersionId??''} onChange={event=>setTargetVersionId(event.target.value||undefined)}>
        {sourceVersions.map(version=><option key={version.versionId} value={version.versionId}>{version.versionId}{version.label?` · ${version.label}`:''}</option>)}
      </select>
    </label>}
    {targetPageText!==undefined&&<div className="citation-target">
      <h4>目标版本正文{evidence.targetVersionId?` · ${evidence.targetVersionId}`:''}</h4>
      <p className="citation-page" data-citation-page={citation.locator.pageId}>
        <MarkedText text={targetPageText} range={targetHighlight} highlightId={targetHighlight?citation.id:undefined}/>
      </p>
    </div>}
    {evidence.state==='needs-relocation'&&<div className="citation-warning" role="alert">
      <p>需重新定位：新版本中原定位与摘录失配，新位置不显示误导高亮。</p>
      {showCandidates&&<ul aria-label="同页候选">{candidates.ranges.map(range=><li key={`${range.start}-${range.end}`}>
        <button type="button" className="zoom-chip" aria-label={`确认新位置（第 ${range.start}–${range.end} 码点「${citation.locator.excerpt}」）`}
          disabled={!onReverify||!evidence.targetVersionId}
          onClick={()=>onReverify&&evidence.targetVersionId&&onReverify(citation.id,citation.locator,{
            ...citation.locator,versionId:evidence.targetVersionId,pageId:citation.locator.pageId,range:{start:range.start,end:range.end},
          })}>确认新位置 · 第 {range.start}–{range.end} 码点「{citation.locator.excerpt}」</button>
      </li>)}</ul>}
    </div>}
    <button type="button" className="zoom-chip" onClick={()=>setShowOld(value=>!value)}>{showOld?'收起旧版依据':'查看旧版依据'}</button>
    {showOld&&<div className="citation-old" aria-label="旧版依据">
      <h4>旧版依据（引用保存在原版本，不自动改写）</h4>
      {evidence.previousLocators.map(locator=>{
        const version=versions.find(item=>item.sourceId===locator.sourceId&&item.versionId===locator.versionId);
        const text=sourceVersionText(version,locator.pageId);
        const oldHighlight=resolveCitationEvidence({...citation,locator,originalLocator:locator},versions,locator.versionId).check.original.highlight;
        return <section key={`${locator.versionId}/${locator.pageId}/${locator.range?.start}-${locator.range?.end}`}>
          <p className="help">{locator.versionId} · 页 {locator.pageId} · 码点 {locator.range?`${locator.range.start}–${locator.range.end}`:'未登记'} · 「{locator.excerpt??'（无摘录）'}」</p>
          {text!==undefined
            ?<p className="citation-page">{<MarkedText text={text} range={oldHighlight} oldHighlightId={citation.id}/>}</p>
            :<p className="help">该旧版本或页没有正文，仅保留原书目/档案定位。</p>}
        </section>;
      })}
    </div>}
  </article>;
}

function SetCitationForm({relation,snapshot,onSetCitation}:{
  relation:{id:string}; snapshot:CitationEvidenceSnapshot;
  onSetCitation?:(citation:CitationEntity)=>void;
}){
  const sources=[...snapshot.sources.values()];
  const allVersions=[...snapshot.sourceVersions.values()];
  const [sourceIdState,setSourceId]=useState('');
  const sourceId=sources.some(source=>source.id===sourceIdState)?sourceIdState:sources[0]?.id??'';
  const versions=listSourceVersions(allVersions,sourceId);
  const [versionId,setVersionId]=useState('');
  const [pageId,setPageId]=useState('');
  const [start,setStart]=useState('0');
  const [end,setEnd]=useState('');
  const [excerpt,setExcerpt]=useState('');
  const [error,setError]=useState('');
  const effectiveVersion=versions.some(version=>version.versionId===versionId)?versionId:versions.at(-1)?.versionId??'';
  function submit(){
    try{
      const locator:CitationLocator={sourceId,versionId:effectiveVersion,pageId:pageId.trim(),range:{start:Number(start),end:Number(end)},excerpt};
      if(!sourceId)throw Error('请先登记来源');
      if(!effectiveVersion)throw Error('该来源尚无登记版本，请先在「来源」中登记版本');
      if(!locator.pageId)throw Error('请填写页 ID');
      if(!Number.isSafeInteger(locator.range!.start)||!Number.isSafeInteger(locator.range!.end)||locator.range!.start<0||locator.range!.end<=locator.range!.start)throw Error('区间必须是非负整数且结束大于起始');
      if(!excerpt)throw Error('摘录必填且不会被自动改写');
      setError('');
      onSetCitation?.({id:`citation:${crypto.randomUUID()}`,target:{kind:'relation',id:relation.id},locator,originalLocator:structuredClone(locator),status:'unverified'});
    }catch(caught){setError(String(caught));}
  }
  if(!sources.length||!allVersions.length)return <p className="help">登记引文需要先有来源与来源版本。</p>;
  return <details className="citation-form"><summary>登记引文（本关系）</summary>
    <label className="field">引文来源<select aria-label="引文来源" value={sourceId} onChange={event=>{setSourceId(event.target.value);setVersionId('');}}>
      {sources.map(source=><option key={source.id} value={source.id}>{String(source.title??source.id)}</option>)}</select></label>
    <label className="field">引文版本<select aria-label="引文版本" value={effectiveVersion} onChange={event=>setVersionId(event.target.value)}>
      {versions.map(version=><option key={version.versionId} value={version.versionId}>{version.versionId}{version.label?` · ${version.label}`:''}</option>)}</select></label>
    <label className="field">页 ID<input aria-label="引文页" value={pageId} onChange={event=>setPageId(event.target.value)}/></label>
    <label className="field">起始码点<input aria-label="引文起始码点" value={start} onChange={event=>setStart(event.target.value)}/></label>
    <label className="field">结束码点<input aria-label="引文结束码点" value={end} onChange={event=>setEnd(event.target.value)}/></label>
    <label className="field">摘录<textarea aria-label="引文摘录" rows={2} value={excerpt} onChange={event=>setExcerpt(event.target.value)}/></label>
    {error&&<p className="help" role="alert">{error}</p>}
    <button type="button" className="primary" onClick={submit}>登记此引文</button>
  </details>;
}

/**
 * UI-07 evidence reader for one selected relation: P05 citations, conservative
 * highlighting, "需重新定位" with candidates, old-version review and an explicit
 * confirmation command. The reader only shows a highlight for a checked range;
 * closing/expanding it never changes selection, camera or persisted data.
 */
export function CitationEvidence({relation,snapshot,onReverify,onSetCitation}:{
  relation:{id:string}; snapshot:CitationEvidenceSnapshot;
  onReverify?:(citationId:string,expectedLocator:CitationLocator,locator:CitationLocator)=>void;
  onSetCitation?:(citation:CitationEntity)=>void;
}){
  const citations=[...snapshot.citations.values()].filter(citation=>citation.target.kind==='relation'&&citation.target.id===relation.id);
  const versions=[...snapshot.sourceVersions.values()];
  return <section className="citation-evidence" aria-label="引用与版本证据">
    <h3>引用与版本</h3>
    {!citations.length&&<p className="help">这条关系暂无版本化引文。</p>}
    {citations.map(citation=><CitationRow key={citation.id} citation={citation} snapshot={snapshot} versions={versions} onReverify={onReverify}/>)}
    {onSetCitation&&<SetCitationForm relation={relation} snapshot={snapshot} onSetCitation={onSetCitation}/>}
  </section>;
}

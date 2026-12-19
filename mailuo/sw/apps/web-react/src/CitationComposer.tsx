import {SourceLink} from './SourceLink';
import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {checkCitation,citationLocatorKey,listSourceVersions,type CitationEntity,type CitationLocator,
  type SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import {nearbyText,pageName,versionName} from './citation-labels';
import {selectedExcerpt,type PageExcerpt} from './citation-selection';

export type CitationActions={
  saving?:boolean;
  onSetCitation:(citation:CitationEntity)=>void|Promise<void>;
  onReverify:(id:string,expected:CitationLocator,locator:CitationLocator)=>void|Promise<void>;
};
type ComposerProps={
  target:CitationEntity['target'];snapshot:CitationEvidenceSnapshot;
  sourceTitle:(id:string)=>string;linked?:ReadonlySet<string>;
  saving?:boolean;onSetCitation?:CitationActions['onSetCitation'];
};

// A draft belongs to one target and one immutable page. Changing either must
// discard its DOM range, even when the next page happens to contain the same words.
function QuotePage({target,snapshot,version,pageId,text,saving,onSetCitation}:ComposerProps&{
  version:SourceVersionEntity;pageId:string;text:string;
}){
  const [draft,setDraft]=useState<PageExcerpt>({excerpt:''});
  const [error,setError]=useState('');
  const [limit,setLimit]=useState(8);
  const busy=useRef(false);
  const {sourceId,versionId}=version;
  const {excerpt,range}=draft;
  const matches=useMemo(()=>!range&&excerpt.trim()?checkCitation(
    {sourceId,versionId,pageId,excerpt},{target:version}).target.candidates.ranges:[],
    [version,sourceId,versionId,pageId,excerpt,range]);
  const context=useMemo(()=>matches.length?Array.from(text):[],[text,!!matches.length]);
  const existing=useMemo(()=>{
    const keys=new Set<string>();
    for(const item of snapshot.citations.values()){
      if(item.target.kind===target.kind&&item.target.id===target.id&&item.target.semanticId===target.semanticId)
        keys.add(citationLocatorKey(item.locator));
    }
    return keys;
  },[snapshot,target.kind,target.id,target.semanticId]);
  function update(next:PageExcerpt){
    setDraft(next);setLimit(8);setError('');
  }
  function takeSelection(element:HTMLElement){
    if(saving||busy.current||!onSetCitation)return;
    const selection=selectedExcerpt(element,text);
    if(selection)update(selection);
    else if(range)update({excerpt:''});
  }
  async function submit(locator:CitationLocator){
    if(!onSetCitation||saving||busy.current||existing.has(citationLocatorKey(locator)))return;
    busy.current=true;setError('');
    try{
      await onSetCitation({id:'citation:'+crypto.randomUUID(),target,locator,originalLocator:structuredClone(locator),status:'unverified'});
      update({excerpt:''});
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{busy.current=false;}
  }
  const direct=range&&excerpt.trim()?{sourceId,versionId,pageId,excerpt,range:{start:range.start,end:range.end}}:undefined;
  const duplicate=direct&&existing.has(citationLocatorKey(direct));
  const body=<p className="citation-page" onMouseUp={e=>takeSelection(e.currentTarget)}
    onKeyUp={e=>takeSelection(e.currentTarget)}>{text}</p>;
  return <>
    {target.kind==='record'?body:<details><summary>查看本页正文</summary>{body}</details>}
    {onSetCitation&&<>
      <div className="quote-excerpt">
        <label className="field">摘录<textarea aria-label="引文摘录" rows={2} disabled={saving}
          placeholder="选取上方原文，或输入原句" value={excerpt} onChange={event=>update({excerpt:event.target.value})}/></label>
        {(direct||!excerpt.trim())&&<button type="button" className="primary" disabled={!direct||saving||duplicate}
          onClick={()=>direct&&void submit(direct)}>{duplicate?'已引用此处':'引用选文'}</button>}
      </div>
      {!range&&!!excerpt.trim()&&(matches.length?<ul aria-label="可引用的段落" className="quote-candidates">
        {matches.slice(0,limit).map((match,index)=>{
          const locator={sourceId,versionId,pageId,excerpt,range:{start:match.start,end:match.end}};
          const used=existing.has(citationLocatorKey(locator));
          return <li key={match.start}>
            <p className="citation-snippet">{nearbyText(context,match)}</p>
            <button type="button" className="zoom-chip" disabled={saving||used}
              aria-label={used?'已引用此处':'引用此处 · 候选 '+(index+1)}
              onClick={()=>void submit(locator)}>{used?'已引用此处':'引用此处'}</button>
          </li>;
        })}
        {matches.length>limit&&<li><button type="button" className="zoom-chip"
          onClick={()=>setLimit(limit+8)}>更多匹配（剩余 {matches.length-limit}）</button></li>}
      </ul>:<p className="help">本页没有与摘录完全一致的文字。</p>)}
      {error&&<p className="help" role="alert">{error}</p>}
    </>}
  </>;
}

export function CitationComposer(props:ComposerProps){
  const {snapshot,sourceTitle,saving,linked,onSetCitation,target}=props;
  const allVersions=[...snapshot.sourceVersions.values()];
  const available=new Set(allVersions.map(version=>version.sourceId));
  const withText=new Set(allVersions.filter(version=>version.pages?.some(page=>!!page.text)).map(version=>version.sourceId));
  // Keep explicit references visible even when their text has not been imported.
  // An unrelated source is available for an intentional choice, never as a fallback.
  const sources=[...snapshot.sources.keys()].filter(id=>linked?.has(id)||(!!onSetCitation&&available.has(id)));
  const related=sources.filter(id=>linked?.has(id));
  const others=sources.filter(id=>!linked?.has(id));
  const ordered=[...related,...others];
  const [sourceChoice,setSource]=useState<string|undefined>(undefined);
  const preferred=related.find(id=>withText.has(id))??related[0]??'';
  const sourceId=sourceChoice===undefined?preferred:ordered.includes(sourceChoice)?sourceChoice:'';
  const versions=listSourceVersions(allVersions,sourceId);
  const [versionChoice,setVersion]=useState('');
  const version=versions.find(item=>item.versionId===versionChoice)??[...versions].reverse().find(item=>item.pages?.some(page=>!!page.text))??versions.at(-1);
  const [pageChoice,setPage]=useState('');
  const pages=version?.pages?.filter(page=>typeof page.text==='string')??[];
  const page=pages.find(item=>item.pageId===pageChoice)??pages.find(item=>!!item.text)??pages[0];
  if(!ordered.length)return <p className="help">登记引文需要先添加来源正文版本。</p>;
  const source=snapshot.sources.get(sourceId);
  const locator=typeof source?.uri==='string'?source.uri:typeof source?.url==='string'?source.url:undefined;
  const link=locator&&/^https?:\/\//i.test(locator)?locator:undefined;
  return <div className="quote-composer">
    <label className="field">引文来源<select aria-label="引文来源" value={sourceId} disabled={saving}
      onChange={event=>{setSource(event.target.value);setVersion('');setPage('');}}>
      {!sourceId&&<option value="">请选择来源</option>}
      {!!related.length&&<optgroup label="当前对象关联的来源">{related.map(id=><option key={id} value={id}>{sourceTitle(id)}</option>)}</optgroup>}
      {!!others.length&&<optgroup label="其他来源">{others.map(id=><option key={id} value={id}>{sourceTitle(id)}</option>)}</optgroup>}</select></label>
    {link&&<p className="help"><SourceLink href={link}>查看来源 ↗</SourceLink></p>}
    {!sourceId?<p className="help">请选择来源后查看正文。</p>:!versions.length?<p className="help">这个来源暂无正文版本。</p>:<><div className="quote-location">
      <label className="field">引文版本<select aria-label="引文版本" value={version?.versionId??''} disabled={saving}
        onChange={event=>{setVersion(event.target.value);setPage('');}}>
        {versions.map(item=><option key={item.versionId} value={item.versionId}>{versionName(versions,item.versionId)}</option>)}</select></label>
      {page&&<label className="field">页面<select aria-label="引文页" value={page.pageId} disabled={saving}
        onChange={event=>setPage(event.target.value)}>
        {pages.map(item=><option key={item.pageId} value={item.pageId}>{pageName(version,item.pageId)}</option>)}</select></label>}
    </div>
    {!versionChoice&&version&&version!==versions.at(-1)&&<p className="help">较新版本暂无正文，当前显示较早版本。</p>}
    {version&&page&&page.text?<QuotePage {...props} version={version} pageId={page.pageId} text={page.text}
      key={JSON.stringify([target.kind,target.id,sourceId,version.versionId,page.pageId])}/>:
      <p className="help">这个版本暂无正文。</p>}</>}
  </div>;
}

export function RecordSourceAction({recordId,title,snapshot,linked,sourceTitle,actions}:{
  recordId:string;title:string;snapshot:CitationEvidenceSnapshot;linked:ReadonlySet<string>;
  sourceTitle:(id:string)=>string;actions?:CitationActions;
}){
  const [open,setOpen]=useState(false);
  // Each excerpt is a separate confirmed edit. Keep the current source,
  // version and page mounted until the user finishes collecting evidence.
  const [submitted,setSubmitted]=useState<string[]>([]);
  const count=submitted.filter(id=>snapshot.citations.has(id)).length;
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    if(!open)return;
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[open]);
  const label=actions?'摘引原文':'查看原文';
  return <>
    <button type="button" className="record-edit" disabled={actions?.saving} onClick={()=>{setSubmitted([]);setOpen(true);}}>{label}</button>
    {open&&<dialog ref={dialog} className="quote-dialog" role="dialog" aria-label={label}
      onCancel={event=>{event.preventDefault();if(!actions?.saving)setOpen(false);}}
      onKeyDown={event=>event.stopPropagation()}>
      <header><h2>{label}</h2>
        {actions&&<span role="status">{actions.saving?'保存中…':count?'已引用 '+count+' 处':''}</span>}
        <button type="button" className="zoom-chip" disabled={actions?.saving}
          onClick={()=>setOpen(false)}>{count?'完成':'关闭'}</button>
      </header>
      <strong>{title}</strong>
      <CitationComposer target={{kind:'record',id:recordId}} snapshot={snapshot} linked={linked}
        sourceTitle={sourceTitle} saving={actions?.saving}
        onSetCitation={actions?async citation=>{
          await actions.onSetCitation(citation);
          setSubmitted(ids=>[...ids,citation.id]);
        }:undefined}/>
    </dialog>}
  </>;
}

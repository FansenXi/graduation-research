import {useLayoutEffect,useRef,useState} from 'react';
import {resolveLocation} from './source-comparison-model';
import type {SourceVersionEntity,SourceVersionPage} from '../../../packages/citation-engine/src/index.js';
import {pageLabel,versionName} from './citation-labels';
import type {CitationLocator} from '../../../packages/citation-engine/src/index.js';
import {selectedExcerpt} from './citation-selection';
import type {SourcePage} from './topic-writing';
import {isSubmitEnter} from './keyboard-submit';

type PageDraft={id:string;label:string;text:string};

type ExtractAction={disabled:boolean;open:(page:SourcePage,selection?:CitationLocator)=>void};

function VersionPages({version,title,extract,reveal,pageId}:{version:SourceVersionEntity;title:string;extract?:ExtractAction;reveal?:object;pageId?:string}){
  const [expanded,setExpanded]=useState(!!reveal);
  const [selected,setSelected]=useState(pageId??'');
  const entry=useRef<HTMLDetailsElement>(null);
  useLayoutEffect(()=>{
    if(reveal&&entry.current){
      entry.current.open=true;
      setExpanded(true);
      setSelected(pageId??'');
    }
  },[reveal,pageId]);
  const body=useRef<HTMLParagraphElement>(null);
  const pages=version.pages??[];
  if(!pages.length)return <span>{title} · 未收录正文</span>;
  const index=expanded&&selected?Math.max(0,pages.findIndex(p=>p.pageId===selected)):0;
  const page=pages[index]!;
  return <details className="source-version-pages" ref={entry} open={reveal?true:undefined} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>{title} · {pages.length===1?pageLabel(page.pageId,page.label,0):`共 ${pages.length} 页`}</summary>
    {expanded&&<>
      {pages.length>1&&
        <select data-inspector-navigation aria-label={title+'的页面'} value={page.pageId} onChange={event=>setSelected(event.target.value)}>
          {pages.map((item,i)=><option key={item.pageId} value={item.pageId}>{pageLabel(item.pageId,item.label,i)}</option>)}
        </select>}
      {extract&&page.text?.trim()&&<div className="source-page-heading"><button type="button" className="primary source-page-extract" disabled={extract.disabled}
        onMouseDown={event=>event.preventDefault()} onClick={()=>{
          const address={sourceId:version.sourceId,versionId:version.versionId,pageId:page.pageId};
          const selection=body.current&&selectedExcerpt(body.current,page.text!);
          extract.open(address,selection?.range?{...address,excerpt:selection.excerpt,range:{...selection.range}}:undefined);
        }}>从原文提炼主题</button></div>}
      <p ref={body} key={page.pageId} className="citation-page">{page.text||'此页未收录正文'}</p>
    </>}
  </details>;
}

export function SourceVersionEditor({sourceId,versions,saving,onSave,extract,reveal}:{
  sourceId:string;versions:readonly SourceVersionEntity[];saving:boolean;
  extract?:ExtractAction;reveal?:object;onSave:(version:SourceVersionEntity)=>Promise<void>;
}){
  const [open,setOpen]=useState(false);
  const [name,setName]=useState('');
  const [pages,setPages]=useState<PageDraft[]>([]);
  const [error,setError]=useState('');
  const composing=useRef(false),inFlight=useRef(false);

  function begin(){
    const previous=versions.at(-1);
    setPages((previous?.pages??[]).map((page,i)=>({id:page.pageId,label:pageLabel(page.pageId,page.label,i),text:page.text??''})));
    setOpen(true);
  }
  function updatePage(index:number,change:Partial<PageDraft>){
    setPages(current=>current.map((page,position)=>position===index?{...page,...change}:page));
  }
  async function submit(){
    if(saving||inFlight.current)return;inFlight.current=true;
    setError('');
    try{
      if(!name.trim())throw Error('请填写版本名称。');
      if(versions.some(version=>versionName(versions,version.versionId)===name.trim()))throw Error('请使用一个新的版本名称。');
      const nonblank=pages.filter(page=>page.text.trim());
      if(!nonblank.length)throw Error('请至少添加一页正文。');
      const labels=nonblank.map(page=>page.label.trim());
      if(labels.some(label=>!label)||new Set(labels).size!==labels.length)throw Error('请为每个有正文的页面填写不同的名称。');
      const entries:SourceVersionPage[]=nonblank.map((page,index)=>({pageId:page.id,label:labels[index],text:page.text}));
      await onSave({sourceId,versionId:`version:${crypto.randomUUID()}`,label:name.trim(),pages:entries});
      setOpen(false);setName('');setPages([]);
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}finally{inFlight.current=false;}
  }
  const target=reveal?resolveLocation(versions,[sourceId]).location:undefined;
  return <section className="source-version-editor" aria-label="来源正文版本">
    {versions.map(version=><VersionPages extract={extract} reveal={target?.versionId===version.versionId?reveal:undefined}
      pageId={target?.versionId===version.versionId?target.pageId:undefined} key={version.versionId} version={version} title={versionName(versions,version.versionId)}/>)}
    {!open?<button type="button" className="zoom-chip" disabled={saving} onClick={begin}>添加正文版本</button>:
      <fieldset disabled={saving} onCompositionStartCapture={()=>{composing.current=true;}} onCompositionEndCapture={()=>{composing.current=false;}} onKeyDownCapture={event=>{const target=event.target;if((target instanceof HTMLInputElement&&target.type==='text'||target instanceof HTMLTextAreaElement)&&isSubmitEnter(event,composing.current,target instanceof HTMLTextAreaElement)){event.preventDefault();event.stopPropagation();void submit();}}}>
        <legend>新正文版本</legend>
        <label className="field">版本名称<input value={name} onChange={event=>setName(event.target.value)}/></label>
        {pages.map((page,index)=><fieldset key={page.id}>
          <legend>{index+1}. 页面</legend>
          <label className="field">页面名称<input value={page.label} onChange={event=>updatePage(index,{label:event.target.value})}/></label>
          <label className="field">正文<textarea rows={3} aria-label="正文" value={page.text} onChange={event=>updatePage(index,{text:event.target.value})}/></label>
          <button type="button" className="zoom-chip" onClick={()=>setPages(current=>current.filter(item=>item.id!==page.id))}>从本版移除页面</button>
        </fieldset>)}
        <button type="button" className="zoom-chip" onClick={()=>setPages(current=>[...current,{id:`page:${crypto.randomUUID()}`,label:'',text:''}])}>添加页面</button>
        <button type="button" className="primary" onClick={()=>void submit()}>保存正文版本</button>{' '}
        <button type="button" className="zoom-chip" onClick={()=>{setOpen(false);setName('');setPages([]);setError('');}}>取消</button>
        {error&&<p role="alert">{error}</p>}
      </fieldset>}
  </section>;
}

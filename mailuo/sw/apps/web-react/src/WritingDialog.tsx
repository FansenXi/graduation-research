import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {citationLocatorKey,listSourceVersions,sourceVersionKey,type CitationLocator} from '../../../packages/citation-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import {usableUrl} from './RecordReading';
import {SourceComparison} from './SourceComparison';
import {pageName,versionName} from './citation-labels';
import {excerptTitle,writingEdit,type WritingEdit,type WritingSession} from './topic-writing';
import './writing-dialog.css';

// Keystrokes in the note must not lay out or rescan the source pages.
const Comparison=memo(SourceComparison);

type Props={
  session:WritingSession;snapshot:CitationEvidenceSnapshot;config?:AuthoredDisplayConfig;
  sourceTitle:(id:string)=>string;recordName:(id:string)=>string;
  stale:boolean;onClose:()=>void;onSave:(edit:WritingEdit)=>Promise<void>;
  onRecover?:(edit:WritingEdit)=>Promise<boolean>;
};
function QuoteShelf({items,snapshot,sourceTitle,onRemove,onReveal,disabled}:{
  items:readonly CitationLocator[];snapshot:CitationEvidenceSnapshot;sourceTitle:Props['sourceTitle'];
  onRemove?:(index:number)=>void;onReveal:(locator:CitationLocator)=>void;disabled:boolean;
}){
  return <ol className="writing-quotes" aria-label={onRemove?'待保存引文':'已存引文'}>{items.map((item,index)=>{
    const version=snapshot.sourceVersions.get(sourceVersionKey(item.sourceId,item.versionId));
    const versions=listSourceVersions([...snapshot.sourceVersions.values()],item.sourceId);
    const place=[sourceTitle(item.sourceId),versionName(versions,item.versionId),pageName(version,item.pageId)].join(' · ');
    const canLocate=version?.pages?.some(p=>p.pageId===item.pageId&&p.text);
    return <li key={index+'-'+citationLocatorKey(item)}>
      <button type="button" className="writing-locator" disabled={!canLocate||disabled}
        title={canLocate?'回到原文 · '+place:'此页暂无正文'} onClick={()=>onReveal(item)}>
        <span>{place}</span><q>{item.excerpt||'查看原页'}</q>
      </button>
      {onRemove&&<button type="button" className="writing-remove" disabled={disabled}
        aria-label={'移除第 '+(index+1)+' 条选文'} title="移除选文" onClick={()=>onRemove(index)}>×</button>}
    </li>;
  })}</ol>;
}
const Shelf=memo(QuoteShelf);

function NoteParagraphs({value,choose,disabled}:{value:string;choose:(text:string)=>void;disabled:boolean}){
  const paragraphs=useMemo(()=>value.split(/\r\n?|\n/u).filter(line=>line.trim()),[value]);
  const [limit,setLimit]=useState(8);
  return <div className="writing-paragraphs" role="group" aria-label="从上级笔记选取">
    <h3>从上级笔记选取</h3>
    {paragraphs.slice(0,limit).map((text,index)=>
      <button type="button" key={index} title={text} disabled={disabled} onClick={()=>choose(text)}>{text}</button>)}
    {paragraphs.length>limit&&<button type="button" onClick={()=>setLimit(limit+8)}>更多段落（剩余 {paragraphs.length-limit}）</button>}
  </div>;
}

function TopicMaterial({session,snapshot,sourceTitle,open}:Pick<Props,'session'|'snapshot'|'sourceTitle'>&{open?:()=>void}){
  const withText=useMemo(()=>new Set([...snapshot.sourceVersions.values()].filter(v=>v.pages?.some(p=>p.text?.trim())).map(v=>v.sourceId)),[snapshot.sourceVersions]);
  return <section className="writing-material"  aria-label="主题资料">
    <div><h3>主题资料</h3>{open&&<button type="button" onClick={open}>查阅项目原文</button>}</div>
    {session.summary&&<p>{session.summary}</p>}
    {!!session.linked?.size?<ul>{[...session.linked].map(id=>{
      const source=snapshot.sources.get(id);
      const url=usableUrl(source?.url)??usableUrl(source?.uri);
      return <li key={id}>
        {url?<a href={url} target="_blank" rel="noreferrer">{sourceTitle(id)} ↗</a>:<strong>{sourceTitle(id)}</strong>}
        {typeof source?.archive_id==='string'&&<p>{source.archive_id}</p>}
        {typeof source?.note==='string'&&<p>{source.note}</p>}
        <small>{withText.has(id)?'已收录正文':'未收录正文'}</small>
      </li>;
    })}</ul>:!session.summary&&<p>此主题还没有关联资料。</p>}
  </section>;
}

export function WritingDialog({session,snapshot,config,sourceTitle,recordName,stale,onClose,onSave,onRecover}:Props){
  const nameInput=useRef<HTMLInputElement>(null);
  const dialog=useRef<HTMLDialogElement>(null),editor=useRef<HTMLTextAreaElement>(null);
  const composing=useRef(false),pending=useRef<WritingEdit|undefined>(undefined);
  const {record,selection}=session;
  const savedNote=typeof record?.mailuoNote==='string'?record.mailuoNote:'';
  const [note,setNote]=useState(savedNote);
  const [creating,setCreating]=useState(!record);
  const [name,setName]=useState(()=>excerptTitle(selection?.excerpt??''));
  const [layerId,setLayer]=useState(session.layerId??'');
  const [parentId,setParent]=useState(session.parentId??'');
  const [basket,setBasket]=useState<CitationLocator[]>(selection?[selection]:[]);
  const [reveal,setReveal]=useState(selection?{locator:selection}:undefined);
  const [saving,setSaving]=useState(false),[saved,setSaved]=useState(false);
  const [confirm,setConfirm]=useState<'close'|'switch'|undefined>(),[error,setError]=useState('');
  const [selectedNote,setSelectedNote]=useState(false);
  const hasText=useMemo(()=>[...snapshot.sourceVersions.values()].some(v=>v.pages?.some(p=>p.text?.trim())),[snapshot.sourceVersions]);
  const [browse,setBrowse]=useState(()=>!record||[...snapshot.sourceVersions.values()].some(v=>
    session.linked?.has(v.sourceId)&&v.pages?.some(p=>p.text?.trim())));
  const [visited,setVisited]=useState(browse);
  const showMaterial=hasText||!!session.linked?.size||!!session.summary;
  const previous=useMemo(()=>!record||creating?[]:[...snapshot.citations.values()].filter(c=>
    c.target.kind==='record'&&c.target.id===record.id).map(c=>c.locator),[snapshot.citations,record,creating]);
  const allQuotes=useMemo(()=>[...previous,...basket],[previous,basket]);
  const take=useCallback((locator:CitationLocator)=>{
    setBasket(list=>[...list,locator]);setSaved(false);setError('');
    if(creating)setName(current=>current||excerptTitle(locator.excerpt??''));
  },[creating]);
  const remove=useCallback((index:number)=>{
    setBasket(items=>items.filter((_,i)=>i!==index));setSaved(false);setError('');
  },[]);
  const locate=useCallback((locator:CitationLocator)=>{setVisited(true);setBrowse(true);setReveal({locator});},[]);
  const destinations=useMemo(()=>record?[]:config?.nodeDisplays.filter(n=>n.layerId===layerId)??[],[config,layerId,record]);
  const textDirty=creating?!!(name||note):note!==savedNote;
  const dirty=textDirty||basket.length>0;
  const locked=saving||!!onRecover;
  const ready=dirty&&!locked&&!stale&&(!creating||!!((basket.length||record)&&name.trim()&&layerId));
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    if(record){
      const input=editor.current!;
      input.focus();input.setSelectionRange(input.value.length,input.value.length);input.scrollTop=input.scrollHeight;
    }else nameInput.current?.select();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    if(!dirty&&!saving)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,saving]);
  function close(){
    if(saving)return;
    if(dirty)setConfirm(value=>value?undefined:'close');
    else onClose();
  }
  function changeTarget(next:boolean,discardChild=false){
    if(next===creating||locked)return;
    if(textDirty&&!discardChild&&!(creating&&!note&&name===excerptTitle(basket[0]?.excerpt??''))){
      if(creating)setConfirm('switch');else setError('请先保存笔记，再提炼子主题。');
      return;
    }
    if(!next&&record){
      const old=new Set([...snapshot.citations.values()].filter(c=>c.target.kind==='record'&&c.target.id===record.id)
        .map(c=>citationLocatorKey(c.locator)));
      if(basket.some(item=>old.has(citationLocatorKey(item)))){setError('选文中包含当前主题已有的引文，请先移除重复项。');return;}
    }
    const input=editor.current;
    // Selection offsets refer to the textarea's LF-normalized value, even for CRLF notes.
    const idea=next&&input?input.value.slice(input.selectionStart,input.selectionEnd):'';
    setSelectedNote(false);setCreating(next);setNote(next?idea:savedNote);setName(next?excerptTitle(idea||basket[0]?.excerpt||''):'');
    setError('');setSaved(false);
    if(next)dialog.current?.querySelector('.writing-sheet')?.scrollTo(0,0);
  }
  async function save(){
    if(saving||composing.current||(!ready&&!onRecover))return;
    setSaving(true);setError('');setConfirm(undefined);
    try{
      if(onRecover){
        if(!pending.current||!await onRecover(pending.current)){
          setError('操作未提交，请核对内容后再保存。');return;
        }
      }else{
        const edit=writingEdit(session,snapshot,note,basket,creating?{name,layerId,parentId:parentId||null}:undefined);
        pending.current=edit;
        await onSave(edit);
      }
      pending.current=undefined;
      setBasket([]);setSaved(true);
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{setSaving(false);}
  }
  const alert=onRecover?error||'提交结果尚未确认，请先核对。':stale?'项目已变化，请复制保留笔记并重新打开。':error;
  const shelf={snapshot,sourceTitle,onReveal:locate,disabled:locked};
  return <dialog ref={dialog} role="dialog" aria-label="主题写作" className="writing-dialog" data-sources={showMaterial} data-reading={hasText&&browse}
    onCancel={event=>{event.preventDefault();close();}}
    onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
    onKeyDown={event=>{
      event.stopPropagation();
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){
        event.preventDefault();if(!event.nativeEvent.isComposing&&!event.repeat&&!confirm&&!onRecover)void save();
      }
    }}>
    <header className="writing-header" inert={!!confirm}>
      <h2>{session.title||'从原文提炼主题'}</h2>
      {record&&hasText&&browse&&(session.summary||!!session.linked?.size)&&<button className="zoom-chip" type="button"
        onClick={()=>setBrowse(false)}>主题资料</button>}
      {record&&session.parentId&&<div role="group" aria-label="写入位置">
        <button type="button" disabled={locked} aria-pressed={!creating} onClick={()=>changeTarget(false)}>当前主题</button>
        <button type="button" disabled={locked} aria-pressed={creating} aria-label="提炼子主题" title="可选中笔记中的段落" onClick={()=>changeTarget(true)}>
          {selectedNote&&!creating?'从选段提炼子主题':'提炼子主题'}</button>
      </div>}
      <button type="button" className="zoom-chip" disabled={saving} onClick={close}>关闭</button>
    </header>
    <div className="writing-layout" inert={!!confirm}>
      {showMaterial&&<div className="writing-reference">
        {visited&&hasText&&<div hidden={!browse} className="writing-reader">
          <Comparison snapshot={snapshot} initial={session.initial} linked={session.linked} quotes={allQuotes}
            disabled={locked} onTake={take} reveal={reveal} sourceTitle={sourceTitle}/>
        </div>}
        {!browse&&<TopicMaterial session={session} snapshot={snapshot} sourceTitle={sourceTitle}
          open={hasText?()=>{setVisited(true);setBrowse(true);}:undefined}/>}
      </div>}
      <section className="writing-sheet" aria-label="写作区">
        {creating&&<>
          {!record&&config&&<div className="writing-placement">
            <label>图层<select value={layerId} aria-label="目标图层" disabled={locked}
              onChange={event=>{setLayer(event.target.value);setParent('');}}>
              {config.layers.map(layer=><option key={layer.id} value={layer.id}>{layer.name}{!layer.visible?' · 临时显示':''}</option>)}
            </select></label>
            <label>上级<select value={parentId} aria-label="上级主题" disabled={locked} onChange={event=>setParent(event.target.value)}>
              <option value="">无上级</option>
              {destinations.map(node=><option key={node.id} value={node.id}>{recordName(node.entityId)}</option>)}
            </select></label>
          </div>}
          <input ref={nameInput} aria-label="主题名称" placeholder={record?'子主题名称':'主题名称'} value={name} readOnly={locked}
            onChange={event=>{setName(event.target.value);setError('');}}/>
        </>}
        {creating&&record&&!!savedNote.trim()&&!note&&!name&&!basket.length&&<NoteParagraphs
          value={savedNote} disabled={locked} choose={paragraph=>{
            setNote(paragraph);setName(excerptTitle(paragraph));setError('');nameInput.current?.focus();
          }}/>}
        <div className="writing-label"><label htmlFor="topic-writing-note">主题笔记</label>
          <span role="status">{saving?'保存中…':saved&&!dirty?'已保存':dirty?'未保存':''}</span></div>
        <textarea ref={editor} id="topic-writing-note" value={note} readOnly={locked}
          onSelect={event=>setSelectedNote(event.currentTarget.selectionEnd>event.currentTarget.selectionStart)}
          placeholder="写下你的观察、判断和疑问…" onChange={event=>{setNote(event.target.value);setSaved(false);setError('');}}/>
        {!!allQuotes.length&&<div className="writing-shelf">
          {!!basket.length&&<><h3>待保存引文 · {basket.length}</h3><Shelf {...shelf} items={basket} onRemove={remove}/></>}
          {!!previous.length&&<details open={!basket.length}><summary>已存引文 · {previous.length}</summary><Shelf {...shelf} items={previous}/></details>}
        </div>}
        {alert&&<div role="alert">{alert}</div>}
        <footer>
          <span>{creating&&!record&&!basket.length?'请先收下选文':record&&!creating?'各图共享':record?'上级 · '+session.title:''}</span>
          <button type="button" className="primary" title="Ctrl / ⌘ + S" disabled={saving||(!ready&&!onRecover)}
            onClick={()=>void save()}>{onRecover?'重试并核对保存':creating?record?'创建子主题':'创建主题':basket.length?textDirty?'保存笔记和引文':'保存引文':'保存笔记'}</button>
        </footer>
      </section>
    </div>
    {confirm&&<div role="alertdialog" aria-label="未保存的写作" className="writing-confirm">
      <strong>{confirm==='switch'?'放弃子主题草稿，保留选文？':'放弃未保存的笔记和选文？'}</strong>
      <button type="button" autoFocus onClick={()=>setConfirm(undefined)}>返回写作</button>
      <button type="button" onClick={()=>{if(confirm==='switch'){setConfirm(undefined);changeTarget(false,true);}else onClose();}}>放弃修改</button>
    </div>}
  </dialog>;
}

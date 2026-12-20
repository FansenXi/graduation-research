import {SelectableText} from './SelectableText';
import {SourceLink} from './SourceLink';
import {memo,useId,type ReactNode,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {citationLocatorKey,listSourceVersions,sourceVersionKey,type CitationLocator} from '../../../packages/citation-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import {usableUrl} from './RecordReading';
import {readableSourceIds,SourceComparison} from './SourceComparison';
import {readablePages} from './source-comparison-model';
import {pageName,versionName} from './citation-labels';
import {excerptTitle,writingEdit,type WritingEdit,type WritingSession} from './topic-writing';
import {useFloatingFrame} from './useFloatingFrame';
import type {Placement,WritingWindow} from './useWritingWindows';
import './writing-dialog.css';
import './pinned-editor.css';

// Keystrokes in the note must not lay out or rescan the source pages.
const Comparison=memo(SourceComparison);

type Props={
  item:WritingWindow;slot:number;count:number;session:WritingSession;visible:boolean;level:number;blocked:boolean;canCreate:boolean;
  onFrame:(frame:import('./useFloatingFrame').Frame)=>void;onInputChange:()=>void;onDirty:(dirty:boolean)=>void;onPlace:(placement:Placement)=>void;onRaise:()=>void;
  readingReference?:ReactNode;
  properties?:(draft:Record<string,string>,change:(key:string,value:string)=>void,prefix:string)=>ReactNode;
  snapshot:CitationEvidenceSnapshot;config?:AuthoredDisplayConfig;
  sourceTitle:(id:string)=>string;recordName:(id:string)=>string;
  stale:boolean;onClose:()=>void;onSave:(edit:WritingEdit,fields:Record<string,string>)=>Promise<void>;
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

type ParagraphAction={choose:(text:string)=>void;disabled:boolean};

function NoteParagraph({text,index,choose,disabled}:ParagraphAction&{text:string;index:number}){
  const field=useRef<HTMLTextAreaElement>(null);
  const [partial,setPartial]=useState(false);
  return <div className="writing-paragraph">
    <SelectableText input={field} rows={2} disabled={disabled} value={text} aria-label={'上级笔记第 '+(index+1)+' 段'}
      onSelect={event=>{const el=event.currentTarget;setPartial(el.selectionEnd>el.selectionStart);}}/>
    <button type="button" disabled={disabled} onMouseDown={event=>event.preventDefault()} onClick={()=>{
      const el=field.current;
      if(!el)return;
      const {selectionStart:start,selectionEnd:end}=el;
      // A drag is selection, never an implicit request for the whole note.
      if(end>start)choose(text.slice(start,end));
      else if(!partial)choose(text);
    }}>{partial?'用选文':'用整段'}</button>
  </div>;
}

function NoteParagraphs({value,choose,disabled}:ParagraphAction&{value:string}){
  const paragraphs=useMemo(()=>value.split(/\r\n?|\n/u).filter(line=>line.trim()),[value]);
  const [limit,setLimit]=useState(8);
  return <div className="writing-paragraphs" role="group" aria-label="从上级笔记选取">
    <h3>从上级笔记选取</h3>
    {paragraphs.slice(0,limit).map((text,index)=>
      <NoteParagraph key={index} text={text} index={index} disabled={disabled} choose={choose}/>)}
    {paragraphs.length>limit&&<button type="button" onClick={()=>setLimit(limit+8)}>更多段落（剩余 {paragraphs.length-limit}）</button>}
  </div>;
}

function TopicMaterial({session,snapshot,sourceTitle,open,withText,canReadTopic,compareAvailable}:Pick<Props,'session'|'snapshot'|'sourceTitle'>&{
  open?:()=>void;withText:ReadonlySet<string>;canReadTopic:boolean;compareAvailable:boolean;
}){
  return <section className="writing-material"  aria-label="主题资料">
    <div><h3>主题资料</h3>{open&&<button type="button" onClick={open}>{canReadTopic?'查阅原文':compareAvailable?'对照资料':'查看全项目'}</button>}</div>
    {session.summary&&<p>{session.summary}</p>}
    {!!session.linked?.size?<ul>{[...session.linked].map(id=>{
      const source=snapshot.sources.get(id);
      const url=usableUrl(source?.url)??usableUrl(source?.uri);
      return <li key={id}>
        {url?<SourceLink href={url}>{sourceTitle(id)} ↗</SourceLink>:<strong>{sourceTitle(id)}</strong>}
        {typeof source?.archive_id==='string'&&<p>{source.archive_id}</p>}
        {typeof source?.note==='string'&&<p>{source.note}</p>}
        <small>{withText.has(id)?'已收录正文':'未收录正文'}</small>
      </li>;
    })}</ul>:!session.summary&&<p>「{session.title}」还没有关联资料。</p>}
  </section>;
}

export function WritingDialog({item,slot,count,visible,level,onInputChange,onDirty,onPlace,onRaise,onFrame,properties,blocked,canCreate,
  session,snapshot,config,sourceTitle,recordName,readingReference,stale,onClose,onSave,onRecover}:Props){
  const prefix=useId(),pinned=item.placement!=='modal',floating=item.placement==='floating';
  const [showFields,setShowFields]=useState(false);
  const [fields,setFields]=useState<Record<string,string>>({});
  const fieldsDirty=Object.keys(fields).length>0;
  const detail=showFields&&!!properties;
  const [material,setMaterial]=useState(false);
  const nameInput=useRef<HTMLInputElement>(null);
  const dialog=useRef<HTMLDialogElement>(null),editor=useRef<HTMLTextAreaElement>(null);
  const frame=useFloatingFrame(dialog,floating,slot,()=>onPlace('docked'),'editor',count,item.frame,onFrame);
  const composing=useRef(false),pending=useRef<WritingEdit|undefined>(undefined);
  const {record,selection,noteOnly}=session;
  const savedNote=typeof record?.mailuoNote==='string'?record.mailuoNote:'';
  const [note,setNote]=useState(savedNote);
  const [creating,setCreating]=useState(!record);
  const [name,setName]=useState(()=>excerptTitle(selection?.excerpt??''));
  const suggestedName=useRef(!!selection?.excerpt);
  const [layerId,setLayer]=useState(session.layerId??'');
  const [parentId,setParent]=useState(session.parentId??'');
  const [basket,setBasket]=useState<CitationLocator[]>(selection?[selection]:[]);
  const [reveal,setReveal]=useState(selection?{locator:selection}:undefined);
  const [saving,setSaving]=useState(false),[saved,setSaved]=useState(false);
  const [confirm,setConfirm]=useState<'close'|'switch'|undefined>(),[error,setError]=useState('');
  const [selectedNote,setSelectedNote]=useState(false);
  const withText=useMemo(()=>new Set(readableSourceIds([...snapshot.sourceVersions.values()],snapshot.sources)),
    [snapshot.sourceVersions,snapshot.sources]);
  const hasText=withText.size>0;
  const canReadTopic=useMemo(()=>!!session.linked&&[...session.linked].some(id=>withText.has(id)),[session.linked,withText]);
  const [browse,setBrowse]=useState(()=>!noteOnly&&(!record||canReadTopic));
  const [visited,setVisited]=useState(browse);
  const [startCompare,setStartCompare]=useState(false);
  const compareAvailable=useMemo(()=>[...snapshot.sourceVersions.values()].reduce((total,version)=>
    total+(withText.has(version.sourceId)?readablePages(version).length:0),0)>1,[snapshot.sourceVersions,withText]);
  // An unrelated source in the project must not take over half of a new note.
  // Keep an opened reader mounted so toggling it preserves both selections.
  const topicMaterial=!!readingReference||!!session.linked?.size||!!session.summary;
  const canBrowse=!noteOnly&&!!record&&hasText;
  const showMaterial=topicMaterial||hasText&&(browse||pinned&&!noteOnly);
  const browseSources=()=>{if(!visited&&!canReadTopic&&compareAvailable)setStartCompare(true);setVisited(true);setBrowse(true);};
  const previous=useMemo(()=>!record||creating?[]:[...snapshot.citations.values()].filter(c=>
    c.target.kind==='record'&&c.target.id===record.id).map(c=>c.locator),[snapshot.citations,record,creating]);
  const allQuotes=useMemo(()=>[...previous,...basket],[previous,basket]);
  const take=useCallback((locator:CitationLocator)=>{
    setBasket(list=>[...list,locator]);setSaved(false);setError('');
    if(creating&&!name){
      suggestedName.current=true;
      setName(excerptTitle(locator.excerpt??''));
    }
  },[creating,!!name]);
  const remove=useCallback((index:number)=>{
    setBasket(items=>items.filter((_,i)=>i!==index));setSaved(false);setError('');
  },[]);
  const locate=useCallback((locator:CitationLocator)=>{setMaterial(true);setVisited(true);setBrowse(true);setReveal({locator});},[]);
  const destinations=useMemo(()=>record?[]:config?.nodeDisplays.filter(n=>n.layerId===layerId)??[],[config,layerId,record]);
  const parentDisplay=creating&&parentId&&!record?destinations.find(node=>node.id===parentId):undefined;
  const parentTitle=parentDisplay?recordName(parentDisplay.entityId):session.title;
  const textDirty=creating?!!(name||note):note!==savedNote;
  const dirty=textDirty||basket.length>0||fieldsDirty;
  // Draft ownership changes only at the clean/dirty boundary. The workbench
  // need not re-render when a writer types the second and following letters.
  useLayoutEffect(()=>{if(item.dirty!==dirty)onDirty(dirty);},[dirty,item.dirty]);
  useLayoutEffect(()=>{
    if(!item.dirty&&!creating&&pinned&&note!==savedNote){setNote(savedNote);setSaved(false);}
  },[savedNote]);
  useLayoutEffect(()=>{
    if(dirty)onInputChange();
  },[note,fields,basket,name,creating,parentId,layerId]);
  function changeField(key:string,value:string){
    setSaved(false);setError('');
    const old=record?.fields[key],initial=old==null?'':typeof old==='string'?old:JSON.stringify(old);
    setFields(previous=>{
      const result={...previous,[key]:value};
      if(value===initial)delete result[key];
      return result;
    });
  }
  const locked=saving||!!onRecover;
  const ready=dirty&&!locked&&!blocked&&!stale&&(!creating||canCreate)&&(!creating||!!((basket.length||record)&&name.trim()&&layerId));
  useLayoutEffect(()=>{
    const el=dialog.current!;
    if(pinned)el.show();else el.showModal();
    return ()=>el.close();
  },[pinned]);
  useLayoutEffect(()=>{
    if(record){
      const input=editor.current!;
      input.focus();input.setSelectionRange(input.value.length,input.value.length);input.scrollTop=input.scrollHeight;
    }else nameInput.current?.select();
  },[]);
  useEffect(()=>{
    if(!dirty&&!saving||pinned)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,saving,pinned]);
  function close(){
    if(locked)return;
    if(dirty)setConfirm(value=>value?undefined:'close');
    else onClose();
  }
  const saveParent=!creating&&(textDirty||fieldsDirty);
  const draftContents=fieldsDirty?'修改':basket.length?'笔记和引文':'笔记';
  const extractLabel=saveParent?'保存'+draftContents+'并提炼子主题':'提炼子主题';
  function changeTarget(next:boolean,discardChild=false){
    if(next===creating||locked||composing.current)return;
    if(next){
      // Capture offsets from the textarea's LF-normalized value before saving.
      const input=editor.current;
      const idea=input?input.value.slice(input.selectionStart,input.selectionEnd):'';
      if(saveParent)void save({idea});
      else startChild(idea,basket[0]?.excerpt??'');
      return;
    }
    if(textDirty&&!discardChild&&(note||name!==excerptTitle(basket[0]?.excerpt??''))){
      setConfirm('switch');return;
    }
    if(record){
      const old=new Set([...snapshot.citations.values()].filter(c=>c.target.kind==='record'&&c.target.id===record.id)
        .map(c=>citationLocatorKey(c.locator)));
      if(basket.some(item=>old.has(citationLocatorKey(item)))){setError('选文中包含当前主题已有的引文，请先移除重复项。');return;}
    }
    suggestedName.current=false;
    setSelectedNote(false);setCreating(false);setNote(savedNote);setName('');setError('');setSaved(false);
  }
  function startChild(idea:string,excerpt=''){
    suggestedName.current=true;
    setMaterial(false);setShowFields(false);setSelectedNote(false);setCreating(true);
    setNote(idea);setName(excerptTitle(idea||excerpt));setError('');setSaved(false);
    dialog.current?.querySelector('.writing-sheet')?.scrollTo(0,0);
  }
  async function save(extract?:{idea:string}){
    if(saving||composing.current||(!ready&&!onRecover))return;
    setSaving(true);setError('');setConfirm(undefined);
    try{
      if(onRecover){
        if(!pending.current||!await onRecover(pending.current)){
          setError('操作未提交，请核对内容后再保存。');return;
        }
      }else{
        const edit=fieldsDirty&&!textDirty&&!basket.length?{operations:[]}:
          writingEdit(session,snapshot,note,basket,creating?{name,layerId,parentId:parentId||null}:undefined);
        pending.current=edit;
        await onSave(edit,fields);
      }
      pending.current=undefined;
      setFields({});setBasket([]);
      // Only a confirmed save may switch targets. The saved citations belong
      // to the parent. The child remains a draft until explicitly created.
      if(extract)startChild(extract.idea);
      else setSaved(true);
    }catch(problem){setMaterial(false);setError(problem instanceof Error?problem.message:String(problem));}
    finally{setSaving(false);}
  }
  const alert=onRecover?error||'提交结果尚未确认，请先核对。':stale?'项目已变化，请保留草稿并重新打开。':
    creating&&!canCreate?'请回到原视图并恢复上级主题后再创建。':error;
  const shelf={snapshot,sourceTitle,onReveal:locate,disabled:locked};
  return <dialog ref={dialog} role={pinned?'region':'dialog'} aria-label={pinned?'锁定编辑 · '+session.title:'主题写作'}
    data-comparison={!!readingReference} data-placement={item.placement} data-material={material} data-fields={detail} data-note-only={!!noteOnly} hidden={!visible}
    onPointerDownCapture={floating?onRaise:undefined} onFocusCapture={floating?onRaise:undefined}
    style={floating?{zIndex:level}:undefined} className="writing-dialog"  data-sources={showMaterial} data-reading={hasText&&browse}
    onCancel={event=>{event.preventDefault();close();}}
    onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
    onKeyDown={event=>{
      event.stopPropagation();
      if(pinned&&event.key==='Escape'&&!composing.current&&!event.nativeEvent.isComposing){
        event.preventDefault();if(confirm)setConfirm(undefined);else close();return;
      }
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){
        event.preventDefault();if(!event.nativeEvent.isComposing&&!event.repeat&&!confirm&&!onRecover)void save();
      }
    }}>
    {pinned&&<div {...frame.handle} inert={!!confirm}>
      <strong title={session.title}>{session.title}</strong>
      {dirty&&<span className="pinned-modified" aria-label="未保存的修改"/>}
      <button type="button" onClick={()=>onPlace(floating?'docked':'floating')}>{floating?'停靠右侧':'浮动窗口'}</button>
      <button type="button" title="收起窗口" aria-label="收起窗口" onClick={()=>onPlace('folded')}>−</button>
      <button type="button" title="关闭" aria-label="关闭" disabled={locked} onClick={close}>×</button>
    </div>}
    <header className="writing-header" inert={!!confirm}>
      {!pinned&&<h2>{readingReference?'对照阅读':session.title||'从原文提炼主题'}</h2>}
      {pinned&&<div className="pinned-pages">
        <button type="button" aria-pressed={!detail&&!material} onClick={()=>{setShowFields(false);setMaterial(false);}}>笔记</button>
        {properties&&!creating&&<button type="button" aria-pressed={detail} onClick={()=>{setShowFields(true);setMaterial(false);}}>属性</button>}
        {showMaterial&&<button type="button" aria-pressed={material} onClick={()=>{setShowFields(false);setMaterial(value=>!value);}}>资料</button>}
      </div>}
      {pinned&&material&&basket.length>0&&<button type="button" className="primary"
        onClick={()=>setMaterial(false)}>待保存引文 · {basket.length}</button>}
      {canBrowse&&(!pinned||material)&&browse&&<button className="zoom-chip" type="button"
        onClick={()=>setBrowse(false)}>{topicMaterial||pinned?'主题资料':'收起资料'}</button>}
      {canBrowse&&!pinned&&!topicMaterial&&!browse&&<button className="zoom-chip" type="button"
        onClick={browseSources}>{compareAvailable?'对照资料':'查看全项目资料'}</button>}
      {!noteOnly&&record&&session.parentId&&<div role="group" aria-label="写入位置" hidden={pinned&&(detail||material)}>
        <button type="button" hidden={pinned&&!creating} disabled={locked} aria-pressed={!creating} onClick={()=>changeTarget(false)}>当前主题</button>
        <button type="button" disabled={locked||!canCreate||saveParent&&!ready} aria-pressed={creating} aria-label={extractLabel} title="可选中笔记中的段落" onClick={()=>changeTarget(true)}>
          {selectedNote&&!creating&&!saveParent?'从选段提炼子主题':extractLabel}</button>
      </div>}
      {!noteOnly&&!pinned&&record&&<button type="button" className="zoom-chip" disabled={locked} onClick={()=>onPlace('floating')} title="固定窗口">浮窗写作</button>}
      {!pinned&&<button type="button" className="zoom-chip" disabled={locked} onClick={close}>关闭</button>}
    </header>
    <div className="writing-layout" inert={!!confirm}>
      {(showMaterial||visited&&hasText)&&<div className="writing-reference" hidden={!showMaterial}>
        {visited&&hasText&&<div hidden={!browse} className="writing-reader">
          <Comparison scoped={!!record&&canReadTopic} requireChoice={!!record&&!canReadTopic&&!session.initial} startCompare={startCompare} snapshot={snapshot} initial={session.initial} linked={session.linked} quotes={allQuotes}
            disabled={locked} onTake={take} reveal={reveal} sourceTitle={sourceTitle}/>
        </div>}
        {showMaterial&&!browse&&(readingReference??<TopicMaterial canReadTopic={canReadTopic} compareAvailable={compareAvailable} withText={withText} session={session} snapshot={snapshot} sourceTitle={sourceTitle}
          open={canBrowse?browseSources:undefined}/>)}
      </div>}
      <section className="writing-sheet" aria-label="写作区">
        {detail&&<fieldset disabled={locked} className="pinned-fields">{properties!(fields,changeField,prefix)}</fieldset>}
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
          <label className="writing-name">主题名称
          <input ref={nameInput} aria-label="主题名称" value={name} readOnly={locked}
            onClick={event=>{
              // Offer the generated excerpt for replacement exactly once.
              // Respect a drag selection and any further caret placement.
              const el=event.currentTarget;
              if(suggestedName.current&&!event.shiftKey&&el.selectionStart===el.selectionEnd)el.select();
              suggestedName.current=false;
            }}
            onChange={event=>{suggestedName.current=false;setName(event.target.value);setError('');}}/></label>
        </>}
        {creating&&record&&!!savedNote.trim()&&!note&&!name&&!basket.length&&<NoteParagraphs
          value={savedNote} disabled={locked} choose={paragraph=>{
            suggestedName.current=true;setNote(paragraph);setName(excerptTitle(paragraph));setError('');nameInput.current?.focus();
          }}/>}
        <div className="writing-label"><label hidden={detail} htmlFor={prefix+"-topic-writing-note"}>
            主题笔记{readingReference&&session.title&&' · '+session.title}
          </label>
          <span role="status">{saving?'保存中…':saved&&!dirty?'已存本机':dirty?'未保存':''}</span></div>
        <textarea ref={editor} id={prefix+"-topic-writing-note"} value={note} hidden={detail} readOnly={locked}
          onSelect={event=>setSelectedNote(event.currentTarget.selectionEnd>event.currentTarget.selectionStart)}
          placeholder="写下你的观察、判断和疑问…" onChange={event=>{setNote(event.target.value);setSaved(false);setError('');}}/>
        {!noteOnly&&!detail&&!!allQuotes.length&&<div className="writing-shelf">
          {!!basket.length&&<><h3>待保存引文 · {basket.length}</h3><Shelf {...shelf} items={basket} onRemove={remove}/></>}
          {!!previous.length&&<details open={!basket.length}><summary>已存引文 · {previous.length}</summary><Shelf {...shelf} items={previous}/></details>}
        </div>}
        {alert&&<div role="alert">{alert}</div>}
        <footer>
          <span>{creating&&!record&&!basket.length?'请先收下选文':record&&!creating?'各图共享':parentId?'上级 · '+parentTitle:''}</span>
          <button type="button" className="primary" title="Ctrl / ⌘ + S" disabled={saving||(!ready&&!onRecover)}
            onClick={()=>void save()}>{onRecover?'重试并核对保存':creating?parentId?'创建子主题':'创建主题':fieldsDirty?textDirty||basket.length?'保存修改':'保存属性':basket.length?textDirty?'保存笔记和引文':'保存引文':detail&&!textDirty?'保存属性':'保存笔记'}</button>
        </footer>
      </section>
    </div>
    {frame.grip}
    {confirm&&<div role="alertdialog" aria-label="未保存的写作" className="writing-confirm">
      <strong>{confirm==='switch'?'放弃子主题草稿，保留选文？':fieldsDirty?'放弃此窗口未保存的修改？':'放弃未保存的笔记和选文？'}</strong>
      <button type="button" autoFocus onClick={()=>setConfirm(undefined)}>返回写作</button>
      <button type="button" onClick={()=>{if(confirm==='switch'){setConfirm(undefined);changeTarget(false,true);}else onClose();}}>放弃修改</button>
    </div>}
  </dialog>;
}

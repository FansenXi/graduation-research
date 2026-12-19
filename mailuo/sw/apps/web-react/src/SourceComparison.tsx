import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {citationLocatorKey,listSourceVersions,type CitationLocator,type SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import {pageName,versionName} from './citation-labels';
import {makeReaderText,readerMatch,readerMatches,readerReveal,readerSelection,type ReaderSelection,type ReaderText} from './source-comparison-model';
import './source-comparison.css';

type Location={sourceId:string;versionId:string;pageId:string};
type Props={snapshot:CitationEvidenceSnapshot;sourceTitle:(id:string)=>string;linked?:ReadonlySet<string>;
  initial?:Location;quotes:readonly CitationLocator[];onTake:(locator:CitationLocator)=>void;disabled?:boolean;
  reveal?:{locator:CitationLocator};scoped?:boolean};
type RevealRequest={pane:'first'|'second';locator:CitationLocator};

const textPages=(version:SourceVersionEntity|undefined)=>version?.pages?.filter(page=>typeof page.text==='string')??[];
const readablePages=(version:SourceVersionEntity|undefined)=>textPages(version).filter(page=>!!page.text?.trim());
const hasText=(version:SourceVersionEntity)=>readablePages(version).length>0;
export function readableSourceIds(versions:readonly SourceVersionEntity[],sources:CitationEvidenceSnapshot['sources']){
  const available=new Set(versions.filter(hasText).map(version=>version.sourceId));
  return [...sources.keys()].filter(id=>available.has(id));
}
function resolveLocation(versions:readonly SourceVersionEntity[],sources:readonly string[],choice?:Partial<Location>){
  const sourceId=choice?.sourceId&&sources.includes(choice.sourceId)?choice.sourceId:
    sources.find(id=>versions.some(version=>version.sourceId===id&&hasText(version)))??sources[0]??'';
  const sourceVersions=listSourceVersions(versions,sourceId);
  const version=sourceVersions.find(item=>item.versionId===choice?.versionId)??
    [...sourceVersions].reverse().find(hasText)??sourceVersions.at(-1);
  const pages=textPages(version);
  const page=pages.find(item=>item.pageId===choice?.pageId)??readablePages(version)[0]??pages[0];
  return {sourceId,versions:sourceVersions,version,pages,page,
    location:{sourceId,versionId:version?.versionId??'',pageId:page?.pageId??''}};
}
function alternateLocation(versions:readonly SourceVersionEntity[],sources:readonly string[],first:Location):Location{
  const other=sources.find(id=>id!==first.sourceId&&versions.some(version=>version.sourceId===id&&hasText(version)));
  if(other)return resolveLocation(versions,sources,{sourceId:other}).location;
  const current=versions.find(item=>item.sourceId===first.sourceId&&item.versionId===first.versionId);
  const nextPage=readablePages(current).find(page=>page.pageId!==first.pageId);
  if(nextPage)return {...first,pageId:nextPage.pageId};
  const alternative=[...listSourceVersions(versions,first.sourceId)].reverse().find(item=>item.versionId!==first.versionId&&hasText(item));
  if(alternative)return resolveLocation(versions,sources,{sourceId:first.sourceId,versionId:alternative.versionId}).location;
  return first;
}
function matchesLocation(a:Location,b:Location){return a.sourceId===b.sourceId&&a.versionId===b.versionId&&a.pageId===b.pageId;}
function hasAlternative(versions:readonly SourceVersionEntity[],sources:readonly string[],first:Location){
  return versions.some(version=>sources.includes(version.sourceId)&&readablePages(version).some(page=>
    !matchesLocation(first,{sourceId:version.sourceId,versionId:version.versionId,pageId:page.pageId})));
}

function PageReader({version,pageId,text,name,quotes,onTake,disabled,reveal}:{
  version:SourceVersionEntity;pageId:string;text:string;name:string;quotes:ReadonlySet<string>;
  onTake:(locator:CitationLocator)=>void;disabled?:boolean;reveal?:RevealRequest;
}){
  const reader=useMemo(()=>makeReaderText(text),[text]);
  const [draft,setDraft]=useState<{reader:ReaderText;mode:'selection'|'search';query:string;chosen?:ReaderSelection;index:number}>(
    ()=>({reader,mode:'selection',query:'',index:0}));
  const [notice,setNotice]=useState('');
  // Versions are immutable; if a different snapshot replaces the text under
  // the same identity, discard the old selection rather than reusing it.
  const current=draft.reader===reader?draft:{reader,mode:'selection' as const,query:'',index:0};
  const matches=useMemo(()=>readerMatches(reader,current.mode==='search'?current.query:''),[reader,current.mode,current.query]);
  const index=Math.min(current.index,Math.max(0,matches.length-1));
  const active=useMemo(()=>current.mode==='selection'?current.chosen:readerMatch(reader,matches,index),
    [current.mode,current.chosen,reader,matches,index]);
  const locator=active?{sourceId:version.sourceId,versionId:version.versionId,pageId,
    excerpt:active.excerpt,range:{start:active.range.start,end:active.range.end}}:undefined;
  const used=!!locator&&quotes.has(citationLocatorKey(locator));
  const input=useRef<HTMLTextAreaElement>(null),mirror=useRef<HTMLDivElement>(null),mark=useRef<HTMLElement>(null);
  const pendingScroll=useRef(false);
  // Chromium does not move the caret with arrow keys in a native readonly
  // textarea. Keep native selection navigation and cancel all text mutations.
  useLayoutEffect(()=>{
    const element=input.current;if(!element)return;
    const prevent=(event:Event)=>event.preventDefault();
    element.addEventListener('beforeinput',prevent);
    return ()=>element.removeEventListener('beforeinput',prevent);
  },[reader]);
  useEffect(()=>{
    if(!reveal||reveal.locator.sourceId!==version.sourceId||reveal.locator.versionId!==version.versionId||reveal.locator.pageId!==pageId)return;
    let selection:ReaderSelection|undefined;
    try{selection=readerReveal(reader,reveal.locator,{sourceId:version.sourceId,versionId:version.versionId,
      pages:[{pageId,text:reader.original}]});}catch{selection=undefined;}
    if(!selection){setNotice('无法定位这条摘录');return;}
    setNotice('');pendingScroll.current=true;
    setDraft({reader,mode:'selection',query:selection.excerpt,chosen:selection,index:0});
  },[reveal,reader,version.sourceId,version.versionId,pageId]);
  useLayoutEffect(()=>{
    if(!pendingScroll.current)return;
    pendingScroll.current=false;
    if(!mark.current||!input.current||!mirror.current)return;
    const view=mirror.current,box=mark.current.getBoundingClientRect(),viewport=view.getBoundingClientRect();
    const top=box.top-viewport.top+view.scrollTop;
    input.current.scrollTop=Math.max(0,top-input.current.clientHeight/3);
    view.scrollTop=input.current.scrollTop;
  },[draft,reader]);
  const mirrorContent=useMemo(()=>active?<>{reader.text.slice(0,active.start)}<mark ref={mark}>{reader.text.slice(active.start,active.end)}</mark>{reader.text.slice(active.end)}</>:reader.text,
    [reader,active]);
  function selectText(element:HTMLTextAreaElement){
    if(disabled||element.selectionStart===element.selectionEnd)return;
    const selection=readerSelection(reader,element.selectionStart,element.selectionEnd);
    if(selection){setNotice('');setDraft({reader,mode:'selection',query:selection.excerpt,chosen:selection,index:0});}
  }
  function changeQuery(query:string){
    setNotice('');pendingScroll.current=true;setDraft({reader,mode:'search',query,index:0});
  }
  function move(direction:number){
    if(!matches.length)return;
    const next=(index+direction+matches.length)%matches.length;
    pendingScroll.current=true;setDraft({reader,mode:'search',query:current.query,index:next});
  }
  return <>
    <div className="source-comparison__reader">
      <div className="source-comparison__mirror" aria-hidden="true" ref={mirror}>
        {mirrorContent}{'\n'}
      </div>
      <textarea className="source-comparison__text" aria-label={`${name}正文`} aria-readonly="true" spellCheck={false}
        value={reader.text} ref={input} onChange={()=>{}} onPaste={event=>event.preventDefault()}
        onCut={event=>event.preventDefault()} onDrop={event=>event.preventDefault()} onSelect={event=>selectText(event.currentTarget)}
        onScroll={event=>{if(mirror.current)mirror.current.scrollTop=event.currentTarget.scrollTop;}}/>
    </div>
    <label className="source-comparison__search"><span>查找原句</span>
      <textarea aria-label={`${name}查找原句`} rows={2} placeholder="输入本页原句" value={current.query}
        disabled={disabled} onChange={event=>changeQuery(event.currentTarget.value)}/>
    </label>
    <div className="source-comparison__actions">
      <div className="source-comparison__matches" aria-label={`${name}匹配位置`}>
        <button type="button" aria-label={`${name}上一处`} title="上一处" disabled={disabled||matches.length<2} onClick={()=>move(-1)}>‹</button>
        <span role="status">{current.mode==='selection'?(active?'已选择':'未选择'):current.query.trim()?(matches.length?`${index+1} / ${matches.length}`:'未找到'):'未选择'}</span>
        <button type="button" aria-label={`${name}下一处`} title="下一处" disabled={disabled||matches.length<2} onClick={()=>move(1)}>›</button>
      </div>
      <span className="source-comparison__taken" role="status">{notice|| (used?'已收下':'')}</span>
      <button type="button" className="primary" disabled={disabled||!locator||used} onClick={()=>{if(locator&&!used&&!disabled)onTake(locator);}}>收下选文</button>
    </div>
  </>;
}

function SourcePane({name,choice,versions,sources,sourceTitle,quotes,onTake,disabled,onChange,reveal}:{
  name:string;choice:Location;versions:readonly SourceVersionEntity[];sources:readonly string[];
  sourceTitle:(id:string)=>string;quotes:ReadonlySet<string>;onTake:(locator:CitationLocator)=>void;disabled?:boolean;
  onChange:(location:Location)=>void;reveal?:RevealRequest;
}){
  const resolved=resolveLocation(versions,sources,choice);
  const {sourceId,version,page,pages}=resolved;
  const change=(choice:Partial<Location>)=>onChange(resolveLocation(versions,sources,choice).location);
  return <section className="source-comparison__pane" aria-label={name}>
    <h4>{name}</h4>
    <div className="source-comparison__location">
      <label>来源<select aria-label={`${name}来源`} value={sourceId} disabled={disabled}
        onChange={event=>change({sourceId:event.target.value})}>
        {sources.map(id=><option value={id} key={id}>{sourceTitle(id)||'未命名来源'}</option>)}
      </select></label>
      <label>版本<select aria-label={`${name}版本`} value={version?.versionId??''} disabled={disabled||!resolved.versions.length}
        onChange={event=>change({sourceId,versionId:event.target.value})}>
        {resolved.versions.map(item=><option value={item.versionId} key={item.versionId}>{versionName(resolved.versions,item.versionId)}</option>)}
      </select></label>
      <label>页面<select aria-label={`${name}页面`} value={page?.pageId??''} disabled={disabled||!pages.length}
        onChange={event=>change({sourceId,versionId:version?.versionId,pageId:event.target.value})}>
        {pages.length?pages.map(item=><option value={item.pageId} key={item.pageId}>{pageName(version,item.pageId)}</option>):<option value="">无正文</option>}
      </select></label>
    </div>
    {version&&page&&typeof page.text==='string'?<PageReader version={version} pageId={page.pageId} text={page.text}
      name={name} quotes={quotes} onTake={onTake} disabled={disabled} reveal={reveal}
      key={JSON.stringify([sourceId,version.versionId,page.pageId])}/>:<p className="source-comparison__empty">这个版本暂无正文。</p>}
  </section>;
}

/** Make the actual source visible before opening the first writing session.
 * Use the same version and page selection rules as the comparison pane. */
export function StartFromSource({snapshot,sourceTitle,recent,disabled,open}:Pick<Props,'snapshot'|'sourceTitle'|'disabled'>&{
  recent?:string;open:(page:Location)=>void;
}){
  const [choice,setChoice]=useState(recent);
  const versions=useMemo(()=>[...snapshot.sourceVersions.values()],[snapshot.sourceVersions]);
  const ids=useMemo(()=>readableSourceIds(versions,snapshot.sources),[versions,snapshot.sources]);
  const sourceId=choice&&ids.includes(choice)?choice:ids[0];
  if(!sourceId)return null;
  return <div className="empty-workspace-actions empty-source-start">
    <select aria-label="提炼主题的来源" value={sourceId} disabled={disabled} title={sourceTitle(sourceId)}
      onChange={e=>setChoice(e.target.value)}>
      {ids.map(id=><option key={id} value={id}>{sourceTitle(id)}</option>)}
    </select>
    <button type="button" className="primary" disabled={disabled}
      onClick={()=>open(resolveLocation(versions,ids,{sourceId}).location)}>提炼主题</button>
  </div>;
}

export function SourceComparison({snapshot,sourceTitle,linked,initial,quotes,onTake,disabled,reveal,scoped}:Props){
  const [preference,setScope]=useState<'topic'|'project'>(()=>scoped&&!initial?'topic':'project');
  const scope=scoped?preference:'project';
  const versions=useMemo(()=>[...snapshot.sourceVersions.values()],[snapshot.sourceVersions]);
  const sources=useMemo(()=>{
    const ids=readableSourceIds(versions,snapshot.sources);
    return linked?[...ids.filter(id=>linked.has(id)),...ids.filter(id=>!linked.has(id))]:ids;
  },[snapshot.sources,versions,linked]);
  const shown=useMemo(()=>scope==='topic'?sources.filter(id=>linked?.has(id)):sources,[scope,sources,linked]);
  const [first,setFirst]=useState<Location>(()=>resolveLocation(versions,sources,initial).location);
  const [second,setSecond]=useState<Location>();
  const [compare,setCompare]=useState(false);
  const [request,setRequest]=useState<RevealRequest>();
  const [notice,setNotice]=useState('');
  const currentFirst=resolveLocation(versions,shown,first).location;
  const currentSecond=second?resolveLocation(versions,shown,second).location:undefined;
  const quoteKeys=useMemo(()=>new Set(quotes.map(citationLocatorKey)),[quotes]);
  const firstVersion=versions.find(item=>item.sourceId===currentFirst.sourceId&&item.versionId===currentFirst.versionId);
  const firstHasText=readablePages(firstVersion).some(page=>page.pageId===currentFirst.pageId);
  const offerProject=scope==='topic'&&!compare&&firstHasText&&!hasAlternative(versions,shown,currentFirst)&&hasAlternative(versions,sources,currentFirst);
  useEffect(()=>{
    if(!reveal)return;
    const loc=reveal.locator;
    const version=versions.find(item=>item.sourceId===loc.sourceId&&item.versionId===loc.versionId);
    if(!sources.includes(loc.sourceId)||!version||!textPages(version).some(page=>page.pageId===loc.pageId)){
      setNotice('无法找到这条摘录的正文');return;
    }
    setNotice('');
    if(scope==='topic'&&!linked?.has(loc.sourceId))setScope('project');
    const pane=compare&&currentSecond&&matchesLocation(currentSecond,loc)&&!matchesLocation(currentFirst,loc)?'second':'first';
    const location={sourceId:loc.sourceId,versionId:loc.versionId,pageId:loc.pageId};
    if(pane==='first')setFirst(location);else setSecond(location);
    setRequest({pane,locator:loc});
  },[reveal]);
  return <div className="source-comparison">
    <div className="source-comparison__heading">
      <strong>原文 · {scope==='topic'?'当前主题':'全项目'}</strong>
      {scoped&&<button type="button" onClick={()=>{const target=scope==='topic'?sources:sources.filter(id=>linked?.has(id));setScope(scope==='topic'?'project':'topic');setFirst(resolveLocation(versions,target,currentFirst).location);setSecond(undefined);setCompare(false);setRequest(undefined);}}>{scope==='topic'?'查看全项目':'返回当前主题'}</button>}
      {offerProject?<button type="button" onClick={()=>{
        setNotice('');setRequest(undefined);setFirst(currentFirst);setSecond(alternateLocation(versions,sources,currentFirst));setScope('project');setCompare(true);
      }}>与项目资料对照</button>:<button type="button" aria-expanded={compare} disabled={!compare&&!hasAlternative(versions,shown,currentFirst)} onClick={()=>{
        setNotice('');setRequest(undefined);
        if(!compare&&!second)setSecond(alternateLocation(versions,shown,currentFirst));
        setCompare(value=>!value);
      }}>{compare?'收起对照':'对照资料'}</button>}
    </div>
    {notice&&<p className="source-comparison__notice" role="status">{notice}</p>}
    {!shown.length?<p className="source-comparison__empty">{scope==='topic'?'当前主题暂无收录的正文。':'项目暂无收录的正文。'}</p>:<div className="source-comparison__panes" data-compare={compare}>
      <SourcePane name="资料一" choice={currentFirst} versions={versions} sources={shown} sourceTitle={sourceTitle}
        quotes={quoteKeys} onTake={onTake} disabled={disabled} reveal={request?.pane==='first'?request:undefined}
        onChange={location=>{setRequest(undefined);setFirst(location);}}/>
      {compare&&second&&<SourcePane name="资料二" choice={currentSecond!} versions={versions} sources={shown} sourceTitle={sourceTitle}
        quotes={quoteKeys} onTake={onTake} disabled={disabled} reveal={request?.pane==='second'?request:undefined}
        onChange={location=>{setRequest(undefined);setSecond(location);}}/>}
    </div>}
  </div>;
}

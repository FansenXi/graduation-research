import {useMemo,useState} from 'react';
import {RecordCitations,type CitationEvidenceSnapshot} from './CitationEvidence';
import {pageName,versionName} from './citation-labels';
import {listSourceVersions} from '../../../packages/citation-engine/src/index.js';
import './source-search.css';

export function SourceSearch({snapshot,sourceName,recordName}:{snapshot:CitationEvidenceSnapshot;sourceName:(id:string)=>string;recordName:(id:string)=>string}){
  const [query,setQuery]=useState('');
  const [limit,setLimit]=useState(20);
  const results=useMemo(()=>{
    const term=query.trim().toLocaleLowerCase();
    if(!term)return {pages:[],quotes:[]};
    const versions=[...snapshot.sourceVersions.values()];
    const pages=versions.flatMap(version=>(version.pages??[]).flatMap(page=>{
      const text=page.text;if(!text)return [];
      const index=text.toLocaleLowerCase().indexOf(term);if(index<0)return [];
      return [{version,page,text,index}];
    }));
    const quotes=[...snapshot.citations.values()].filter(c=>c.locator.excerpt?.toLocaleLowerCase().includes(term));
    return {pages,quotes};
  },[query,snapshot.sourceVersions,snapshot.citations]);
  const versions=useMemo(()=>[...snapshot.sourceVersions.values()],[snapshot.sourceVersions]);
  const total=results.pages.length+results.quotes.length;
  return <section className="source-search" aria-label="搜索已有资料">
    <label className="field">搜索原文和引文<input value={query} placeholder="输入关键词" onChange={event=>{setQuery(event.target.value);setLimit(20);}}/></label>
    {!!query.trim()&&<>
      <p role="status">找到 {results.pages.length} 页原文、{results.quotes.length} 条引文</p>
      {results.pages.slice(0,limit).map(({version,page,text,index})=><details key={JSON.stringify([version.sourceId,version.versionId,page.pageId])}>
        <summary>原文 · {sourceName(version.sourceId)} · {versionName(listSourceVersions(versions,version.sourceId),version.versionId)} · {pageName(version,page.pageId)}</summary>
        <p className="source-search__snippet">{text.slice(Math.max(0,index-50),Math.min(text.length,index+query.trim().length+50))}</p>
        <details><summary>查看整页</summary><p className="source-search__page">{text}</p></details>
      </details>)}
      {results.quotes.slice(0,Math.max(0,limit-results.pages.length)).map(item=><div key={item.id}>
        <p>引文归属：{item.target.kind==='record'?recordName(item.target.id):item.target.kind==='relation'?'关系':'其他对象'} · {sourceName(item.locator.sourceId)}</p>
        <RecordCitations snapshot={snapshot} items={[item]} title={sourceName(item.locator.sourceId)}/>
      </div>)}
      {total>limit&&<button type="button" onClick={()=>setLimit(limit+20)}>更多结果（剩余 {total-limit}）</button>}
    </>}
  </section>;
}

import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SourceComparison} from '../../apps/web-react/src/SourceComparison';
import type {CitationLocator,SourceVersionEntity} from '../../packages/citation-engine/src/index';
import '../../apps/web-react/src/style.css';

const longText='开头🌙原文。\n'+Array.from({length:65},(_,i)=>`第 ${i+1} 行长文，记录不同材料的上下文。`).join('\n')+'\n相同🌙句子\r\n接续\n间隔\n相同🌙句子\n接续\n最后一句。';
const versions:SourceVersionEntity[]=[
  {sourceId:'a',versionId:'a1',label:'初版',pages:[{pageId:'p1',label:'首页',text:longText},{pageId:'p2',label:'次页',text:'另一页。'}]},
  {sourceId:'a',versionId:'a2',label:'修订版',pages:[{pageId:'p1',text:'修订版本。'}]},
  {sourceId:'b',versionId:'b1',label:'译本',pages:[{pageId:'p1',text:'资料乙的原文末尾'}]},
];
const query=new URLSearchParams(location.search);
const selected=query.has('scopedblank')?[{...versions[0],pages:[{pageId:'blank',text:'  '}]},versions[2]]:query.has('scopedone')?[{...versions[0],pages:versions[0].pages!.slice(0,1)},versions[2]]:query.has('one')?[{...versions[0],pages:versions[0].pages!.slice(0,1)}]:
  query.has('pages')?[versions[0]]:query.has('versions')?[{...versions[0],pages:versions[0].pages!.slice(0,1)},versions[1]]:versions;
const snapshot={sources:new Map([['a',{id:'a'}],['b',{id:'b'}]]),sourceVersions:new Map(selected.map((v,i)=>[String(i),v])),citations:new Map()};
function Fixture(){
  const [quotes,setQuotes]=useState<CitationLocator[]>([]);
  const [reveal,setReveal]=useState<{locator:CitationLocator}>();
  return <>
    <div id="frame"><SourceComparison snapshot={snapshot} sourceTitle={id=>id==='a'?'资料甲':'资料乙'} linked={new Set([query.has('scoped')?'missing':'a'])} scoped={query.has('scoped')||query.has('scopedone')||query.has('scopedlink')||query.has('scopedblank')}
      initial={query.has('scoped')||query.has('scopedone')||query.has('scopedlink')||query.has('scopedblank')?undefined:{sourceId:'a',versionId:'a1',pageId:'p1'}} quotes={quotes} onTake={locator=>setQuotes(items=>[...items,locator])} reveal={reveal}/></div>
    <div aria-label="摘录篮">{quotes.map((quote,index)=><button type="button" key={index} onClick={()=>setReveal({locator:quote})}>回到原文 {index+1}</button>)}</div>
    <output id="quotes">{JSON.stringify(quotes)}</output>
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

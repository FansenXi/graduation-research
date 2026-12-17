import React from 'react';
import {createRoot} from 'react-dom/client';
import {SourceSearch} from '../../apps/web-react/src/SourceSearch';
import {RecordSources} from '../../apps/web-react/src/RecordReading';
import {sourceVersionKey} from '../../packages/citation-engine/src/index';
import '../../apps/web-react/src/style.css';
const text='上午六点，桥西有白鹭三只，树林有斑鸠。';
const version={sourceId:'diary',versionId:'v1',label:'手记',pages:[{pageId:'p1',label:'第一页',text}]};
const locator={sourceId:'diary',versionId:'v1',pageId:'p1',excerpt:'桥西有白鹭三只',range:{start:5,end:12}};
const citation={id:'q1',target:{kind:'record' as const,id:'park'},status:'unverified' as const,locator,originalLocator:locator};
const evidence={sources:new Map([['diary',{id:'diary',title:'观鸟手记'}]]),sourceVersions:new Map([[sourceVersionKey('diary','v1'),version]]),citations:new Map([['q1',citation]])};
const record={id:'egret',typeId:'bird',fields:{name:'白鹭'}};
const graph={sources:evidence.sources,records:new Map([[record.id,record]])};
const sourceName=()=> '观鸟手记', recordName=(id:string)=>id==='park'?'湿地公园':'白鹭';
createRoot(document.getElementById('root')!).render(<>
  <RecordSources record={record as never} snapshot={graph as never} citations={evidence} title="白鹭" sourceName={sourceName} recordName={recordName}/>
  <SourceSearch snapshot={evidence} sourceName={sourceName} recordName={recordName}/>
</>);

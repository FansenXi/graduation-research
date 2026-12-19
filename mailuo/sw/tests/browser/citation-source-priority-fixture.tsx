import React from 'react';
import {createRoot} from 'react-dom/client';
import {CitationComposer} from '../../apps/web-react/src/CitationComposer';
import {sourceVersionKey} from '../../packages/citation-engine/src/index';
const versions=[{sourceId:'linked-text',versionId:'v1',pages:[{pageId:'empty',text:''},{pageId:'p',text:'关联正文'}]},
  {sourceId:'linked-text',versionId:'v2',pages:[{pageId:'p',text:''}]},
  {sourceId:'other',versionId:'v1',pages:[{pageId:'p',text:'其他正文'}]}];
const snapshot={sources:new Map(['linked-empty','linked-text','other'].map(id=>[id,{id,title:id}])),
  sourceVersions:new Map(versions.map(v=>[sourceVersionKey(v.sourceId,v.versionId),v])),citations:new Map()};
const props={snapshot,sourceTitle:(id:string)=>id,onSetCitation:()=>{}};
createRoot(document.getElementById('root')!).render(<>
  <section aria-label="无关联"><CitationComposer {...props} target={{kind:'record',id:'a'}} linked={new Set()}/></section>
  <section aria-label="多条关联"><CitationComposer {...props} target={{kind:'record',id:'b'}} linked={new Set(['linked-empty','linked-text'])}/></section>
  <section aria-label="仅有无正文关联"><CitationComposer {...props} target={{kind:'record',id:'c'}} linked={new Set(['linked-empty'])}/></section>
</>);

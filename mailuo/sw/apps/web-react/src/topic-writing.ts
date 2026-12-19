import type {RecordEntity} from '../../../packages/core-model/src/index.js';
import {citationLocatorKey,checkCitation,sourceVersionKey,type CitationLocator} from '../../../packages/citation-engine/src/index.js';
import type {TopicEdit} from '../../../packages/workspace-commands/src/topic-edit.js';
import type {TopicExtract} from '../../../packages/workspace-commands/src/index.js';
import type {CitationEvidenceSnapshot} from './CitationEvidence';
import type {CitationEdit} from './citation-workspace';

export interface SourcePage {sourceId:string;versionId:string;pageId:string}
export interface WritingSession {
  scope:string;revision:number;viewId:string;
  record?:RecordEntity;summary?:string;parentId?:string;title?:string;linked?:ReadonlySet<string>;
  initial?:SourcePage;selection?:CitationLocator;layerId?:string;noteOnly?:boolean;
  /** Ephemeral reading context. Only record can be updated. */
  comparedRecordId?:string;
}
export type WritingEdit={created?:{recordId:string;nodeId:string;parentId:string|null;viewId:string;quoteCount:number};operations:unknown[]};

export function excerptTitle(excerpt:string){
  // Keep the complete first line editable. Visual clipping must never
  // replace the end of an author's text with a saved ellipsis.
  return excerpt.trim().split(/\r|\n/u,1)[0]!.trim();
}

/** The independent note and citations belong to the record. Only the new
 * display, if requested, belongs to the selected layer and parent. */
export function writingEdit(session:WritingSession,snapshot:CitationEvidenceSnapshot,note:string,
    selections:readonly CitationLocator[],destination?:{name:string;layerId:string;parentId:string|null}):WritingEdit{
  const record=session.record;
  const used=new Set<string>();
  if(!destination&&record)for(const item of snapshot.citations.values()){
    if(item.target.kind==='record'&&item.target.id===record.id)used.add(citationLocatorKey(item.locator));
  }
  const quotes=selections.map(locator=>{
    const key=citationLocatorKey(locator);
    if(used.has(key))throw Error('同一主题已引用这段原文。');
    used.add(key);
    const version=snapshot.sourceVersions.get(sourceVersionKey(locator.sourceId,locator.versionId));
    if(!version||!locator.excerpt?.trim()||!locator.range||
        checkCitation(locator,{original:version}).original.comparison!=='match')throw Error('这段选文与原页不一致，请重新选取。');
    return {id:'citation:'+crypto.randomUUID(),locator};
  });
  if(destination){
    if(!destination.name.trim()||!destination.layerId)throw Error('请填写主题名称并选择图层。');
    const ids={typeId:'record.default.'+crypto.randomUUID(),recordId:'user:'+crypto.randomUUID(),nodeId:'node-display:'+crypto.randomUUID()};
    const common={...ids,viewId:session.viewId,name:destination.name.trim(),...(note.trim()?{note}:{})};
    const created={...ids,viewId:session.viewId,parentId:destination.parentId,quoteCount:quotes.length};
    if(!quotes.length){
      // A note is the author's own writing. Never turn it into fabricated source evidence.
      if(!record||!session.parentId||session.parentId!==destination.parentId)throw Error('请先选取原文。');
      const child:TopicEdit={type:'topic.edit',action:'child',displayId:session.parentId,...common};
      return {created,operations:[child]};
    }
    const extract:TopicExtract={type:'topic.extract',...common,layerId:destination.layerId,parentId:destination.parentId,quotes};
    return {created,operations:[extract]};
  }
  if(!record)throw Error('请重新选择主题。');
  if(record.mailuoNote!==undefined&&typeof record.mailuoNote!=='string')throw Error('笔记格式无法识别，已保留原内容。');
  const operations:unknown[]=[];
  if(note!==(record.mailuoNote??''))operations.push({type:'record.upsert',expectedRevision:record.revision??0,value:{...record,mailuoNote:note}});
  for(const {id,locator} of quotes)operations.push({type:'citation.set',value:{
    id,locator,originalLocator:structuredClone(locator),target:{kind:'record',id:record.id},status:'unverified',
  }} satisfies CitationEdit);
  if(!operations.length)throw Error('没有新的笔记或引文。');
  return {operations};
}

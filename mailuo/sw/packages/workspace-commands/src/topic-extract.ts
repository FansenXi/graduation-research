import {checkCitation,parseCitationLocator,parseSourceVersions,prepareCitationBatchV2,sourceVersionKey,
  type CitationLocator} from '../../citation-engine/src/index.js';
import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import {mayContainIdentity} from './identity-reservations.js';
import {applyTopicExtractItem} from './topic-outline.js';

export type TopicExtract={type:'topic.extract';viewId:string;layerId:string;parentId:string|null;recordId:string;nodeId:string;
  typeId:string;name:string;quotes:Array<{id:string;locator:CitationLocator}>;note?:string};

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const id=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const required=['type','viewId','layerId','parentId','recordId','nodeId','typeId','name','quotes'];

/** Prepare a single record, its display, and its source citations as one
 * candidate. The caller validates and publishes that complete candidate. */
export function applyTopicExtract(workspace:Record<string,unknown>,op:TopicExtract):Record<string,unknown>{
  if(!object(op)||required.some(key=>!Object.hasOwn(op,key))||Object.keys(op).some(key=>!required.includes(key)&&key!=='note')||
    op.type!=='topic.extract'||!id(op.viewId)||!id(op.layerId)||!id(op.recordId)||!id(op.nodeId)||!id(op.typeId)||
    !id(op.name)||(op.parentId!==null&&!id(op.parentId))||!Array.isArray(op.quotes)||!op.quotes.length||
    (Object.hasOwn(op,'note')&&typeof op.note!=='string'))
    throw Error('提炼命令无效或包含未知字段。');
  if(workspace.format!=='mailuo-workspace'||!['0.5.2','0.5.3'].includes(String(workspace.formatVersion)))
    throw Error('提炼引用需要 0.5.2 或 0.5.3 工作区。');

  const versions=parseSourceVersions(workspace.sourceVersions??[],'workspace.sourceVersions');
  const versionsById=new Map(versions.map(version=>[sourceVersionKey(version.sourceId,version.versionId),version]));
  const ids=new Set<string>(),locations=new Set<string>();
  const citations=op.quotes.map((quote,index)=>{
    if(!object(quote)||Object.keys(quote).length!==2||!Object.hasOwn(quote,'id')||!Object.hasOwn(quote,'locator')||!id(quote.id))
      throw Error('引文无效或包含未知字段。');
    if(ids.has(quote.id))throw Error('引文标识重复。');
    ids.add(quote.id);
    const locator=parseCitationLocator(quote.locator,`quotes[${index}].locator`),range=locator.range!;
    const location=JSON.stringify([locator.sourceId,locator.versionId,locator.pageId,range.start,range.end]);
    if(locations.has(location))throw Error('引文位置重复。');
    locations.add(location);
    const version=versionsById.get(sourceVersionKey(locator.sourceId,locator.versionId));
    const check=checkCitation(locator,{original:version}).original;
    if(check.availability!=='available')throw Error('引文的来源版本或页面正文不可用。');
    if(check.comparison!=='match')throw Error('引文范围与原文不一致。');
    return {type:'citation.set',value:{id:quote.id,target:{kind:'record',id:op.recordId},locator,status:'unverified'}};
  });
  if(mayContainIdentity(workspace,text=>ids.has(text))){
    const occupied=indexWorkspaceIdentityOccurrences(workspace);
    if([...ids].some(value=>occupied.has(value,{domain:'citation'})))throw Error('引文标识已被使用。');
  }

  let candidate=applyTopicExtractItem(workspace,op);
  if(op.note){
    const records=candidate.records as Record<string,unknown>[];
    candidate={...candidate,records:[...records.slice(0,-1),{...records.at(-1)!,mailuoNote:op.note}]};
  }
  // Citation operations share the existing V2 validator and persistence
  // semantics; V3 uses the same resource model through its V2 projection.
  const result=prepareCitationBatchV2({...candidate,formatVersion:'0.5.2'},citations).workspace;
  return {...result,formatVersion:workspace.formatVersion};
}

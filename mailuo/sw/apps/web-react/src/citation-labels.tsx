import type {SourceVersionEntity,TextRange} from '../../../packages/citation-engine/src/index.js';

export function versionName(versions:readonly SourceVersionEntity[],versionId:string|undefined){
  const index=versions.findIndex(version=>version.versionId===versionId);
  return index<0?'版本不可得':versions[index]?.label?.trim()||`第 ${index+1} 版`;
}
export function pageName(version:SourceVersionEntity|undefined,pageId:string){
  const index=version?.pages?.findIndex(page=>page.pageId===pageId)??-1;
  return pageLabel(pageId,index>=0?version?.pages?.[index]?.label:undefined,index);
}
export function pageLabel(pageId:string,label:unknown,index:number){
  return typeof label==='string'&&label.trim()?label:/^(p\s*)?\d+$/i.test(pageId)?`第 ${pageId.replace(/^p\s*/i,'')} 页`:
    index>=0?`第 ${index+1} 页`:'原页';
}
export function nearbyText(points:readonly string[],range:TextRange){
  const from=Math.max(0,range.start-24),to=Math.min(points.length,range.end+24);
  return <>{from>0&&'…'}{points.slice(from,range.start).join('')}<strong>{points.slice(range.start,range.end).join('')}</strong>{points.slice(range.end,to).join('')}{to<points.length&&'…'}</>;
}

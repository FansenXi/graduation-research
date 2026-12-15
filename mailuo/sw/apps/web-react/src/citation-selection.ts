import type {TextRange} from '../../../packages/citation-engine/src/index.js';

export interface PageExcerpt {excerpt:string;range?:TextRange}

/** DOM ranges count UTF-16 units. Store the exact span in Unicode code points,
 * including leading spaces and newlines, without searching for its first occurrence. */
export function excerptAt(text:string,start:number,end:number):PageExcerpt|undefined{
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>text.length||start>=end)return;
  const splitsPair=(at:number)=>at>0&&(text.codePointAt(at-1)??0)>0xffff;
  if(splitsPair(start)||splitsPair(end))return;
  const excerpt=text.slice(start,end);
  if(!excerpt.trim())return;
  let first=0,last=0;
  for(const _ of text.slice(0,start))first++;
  for(const _ of excerpt)last++;
  return {excerpt,range:{start:first,end:first+last}};
}

export function selectedExcerpt(element:HTMLElement,text:string):PageExcerpt|undefined{
  const selection=element.ownerDocument.getSelection();
  if(!selection||selection.rangeCount!==1||selection.isCollapsed)return;
  const range=selection.getRangeAt(0);
  if(!element.contains(range.commonAncestorContainer)||element.textContent!==text)return;
  const prefix=range.cloneRange();
  prefix.setStart(element,0);
  prefix.setEnd(range.startContainer,range.startOffset);
  const start=prefix.toString().length;
  return excerptAt(text,start,start+range.toString().length);
}

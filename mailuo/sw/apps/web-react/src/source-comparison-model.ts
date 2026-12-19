import {listSourceVersions,checkCitation,type CitationLocator,type SourceVersionEntity,type TextRange} from '../../../packages/citation-engine/src/index.js';
import {excerptAt} from './citation-selection';

export const textPages=(version:SourceVersionEntity|undefined)=>version?.pages?.filter(page=>typeof page.text==='string')??[];
export const readablePages=(version:SourceVersionEntity|undefined)=>textPages(version).filter(page=>!!page.text?.trim());
export const hasText=(version:SourceVersionEntity)=>readablePages(version).length>0;
export function resolveLocation(versions:readonly SourceVersionEntity[],sources:readonly string[],choice?:Partial<Pick<CitationLocator,'sourceId'|'versionId'|'pageId'>>){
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

/** A textarea displays CR and CRLF as LF. Compact boundary maps preserve the
 * original UTF-16 and code-point offsets without rescanning a page per match. */
export interface ReaderText {text:string;original:string;originalOffsets:Uint32Array;originalPoints:Uint32Array}
export interface ReaderSelection {excerpt:string;range:TextRange;start:number;end:number}
export interface ReaderMatches {starts:Uint32Array;length:number;query:string}

export function makeReaderText(original:string):ReaderText{
  const text=original.replace(/\r\n?/g,'\n');
  const originalOffsets=new Uint32Array(text.length+1),originalPoints=new Uint32Array(text.length+1);
  let raw=0,visible=0,points=0;
  while(raw<original.length){
    const first=original.charCodeAt(raw);
    if(first===13){
      const length=original.charCodeAt(raw+1)===10?2:1;
      raw+=length;points+=length;visible++;
      originalOffsets[visible]=raw;originalPoints[visible]=points;
    }else{
      const length=original.codePointAt(raw)!>0xffff?2:1;
      if(length===2){
        originalOffsets[visible+1]=raw+1;originalPoints[visible+1]=points;
      }
      raw+=length;visible+=length;points++;
      originalOffsets[visible]=raw;originalPoints[visible]=points;
    }
  }
  return {text,original,originalOffsets,originalPoints};
}

export function readerSelection(reader:ReaderText,start:number,end:number):ReaderSelection|undefined{
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>reader.text.length||start>=end)return;
  const from=reader.originalOffsets[start]!,to=reader.originalOffsets[end]!;
  const splitsPair=(at:number)=>at>0&&(reader.original.codePointAt(at-1)??0)>0xffff;
  if(splitsPair(from)||splitsPair(to))return;
  const excerpt=reader.original.slice(from,to);
  if(!excerptAt(excerpt,0,excerpt.length))return;
  return {excerpt,range:{start:reader.originalPoints[start]!,end:reader.originalPoints[end]!},start,end};
}

/** Find overlapping exact visible matches. Materialize only the active excerpt. */
export function readerMatches(reader:ReaderText,query:string):ReaderMatches{
  const displayed=query.replace(/\r\n?/g,'\n');
  let starts=new Uint32Array(Math.min(256,reader.text.length+1)),length=0;
  if(displayed.trim()){
    let from=0,found:number;
    while((found=reader.text.indexOf(displayed,from))!==-1){
      const end=found+displayed.length;
      const splitsPair=(at:number)=>at>0&&(reader.text.codePointAt(at-1)??0)>0xffff;
      if(!splitsPair(found)&&!splitsPair(end)){
        if(length===starts.length){
          const next=new Uint32Array(Math.min(reader.text.length+1,Math.max(1,starts.length*2)));
          next.set(starts);starts=next;
        }
        starts[length++]=found;
      }
      from=found+1;
    }
  }
  return {starts,length,query:displayed};
}
export function readerMatch(reader:ReaderText,matches:ReaderMatches,index:number):ReaderSelection|undefined{
  if(index<0||index>=matches.length)return;
  const start=matches.starts[index]!;
  return readerSelection(reader,start,start+matches.query.length);
}

/** Only an exact match to the stored source range may be revealed. */
export function readerReveal(reader:ReaderText,locator:CitationLocator,version:SourceVersionEntity):ReaderSelection|undefined{
  if(!locator.range||!locator.excerpt)return;
  const valid=checkCitation(locator,{original:version}).original.highlight;
  if(!valid)return;
  const lowerBound=(point:number)=>{
    let low=0,high=reader.originalPoints.length;
    while(low<high){const middle=(low+high)>>>1;if(reader.originalPoints[middle]!<point)low=middle+1;else high=middle;}
    return low;
  };
  // An older locator may begin inside CRLF. Show the shared newline while
  // retaining the exact original locator and excerpt.
  let start=lowerBound(valid.start),end=lowerBound(valid.end);
  if(reader.originalPoints[start]!==valid.start)start=Math.max(0,start-1);
  return {excerpt:locator.excerpt,range:{start:valid.start,end:valid.end},start,end};
}

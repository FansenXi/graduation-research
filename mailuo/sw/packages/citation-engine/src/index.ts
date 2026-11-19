/**
 * Ephemeral inputs for checking a quotation against page text. These types do
 * not define a stored source, claim, citation or workspace format.
 *
 * Text offsets count Unicode code points, starting at zero, with an exclusive
 * end. A supplementary character counts as one; a combining mark or variation
 * selector counts separately. Comparison is exact: no Unicode, case,
 * punctuation, newline or whitespace normalization is performed.
 */
export interface TextRange {readonly start:number; readonly end:number;}
export interface CitationAnchor {
  readonly sourceId:string;
  readonly versionId:string;
  /** Stable page identity selected by the caller, not an inferred printed page label. */
  readonly pageId:string;
  readonly range?:TextRange|null;
  /** Missing or empty excerpts remain uncheckable; a paraphrase is not an excerpt. */
  readonly excerpt?:string|null;
}
export interface TextPage {readonly pageId:string; readonly text?:string|null;}
export interface TextVersion {
  readonly sourceId:string;
  readonly versionId:string;
  /** Missing pages means no text is available; an empty list means no page was found. */
  readonly pages?:readonly TextPage[]|null;
}

export type PageAvailability = 'available'|'version-unavailable'|'source-mismatch'|'version-mismatch'|'text-unavailable'|'page-missing';
export type PositionComparison = 'not-checked'|'excerpt-missing'|'range-missing'|'range-out-of-bounds'|'match'|'mismatch';
export type CandidateState = 'not-checked'|'none'|'unique'|'multiple';
export type HighlightReason = 'match'|'not-checkable'|'locator-mismatch'|'different-page'|'ambiguous'|'original-anchor-mismatch'|'version-conflict';
export interface PageCheck {
  readonly pageId:string;
  readonly availability:PageAvailability;
  readonly comparison:PositionComparison;
  /** Present only when this specific version and range can safely be highlighted. */
  readonly highlight:TextRange|null;
}
export interface TargetCheck extends PageCheck {
  /** Candidates are scoped to this page and are suggestions, never a changed binding. */
  readonly candidates:{readonly state:CandidateState;readonly ranges:readonly TextRange[]};
  readonly samePage:boolean;
  readonly highlightReason:HighlightReason;
}
export interface CitationCheck {
  readonly original:PageCheck;
  readonly target:TargetCheck;
  /** Compares supplied page texts only when source, version and page IDs are the same. */
  readonly sameVersionPage:'consistent'|'conflict'|'not-comparable';
}
export interface CitationVersions {
  readonly original?:TextVersion|null;
  readonly target?:TextVersion|null;
  /** If omitted, look at the page ID stored in the original locator. */
  readonly targetPageId?:string;
}

const textId=(value:unknown,label:string):string=>{
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
  return value;
};
function validateRange(range:TextRange|null|undefined):void {
  if(range===undefined||range===null)return;
  if(typeof range!=='object'||!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.start<0||range.end<=range.start)
    throw Error('citation range must be a non-empty half-open range of non-negative code point offsets');
}
function validateVersion(version:TextVersion|null|undefined,label:string):void {
  if(version===undefined||version===null)return;
  if(typeof version!=='object'||Array.isArray(version))throw Error(`${label} must be a text version`);
  textId(version.sourceId,`${label}.sourceId`);textId(version.versionId,`${label}.versionId`);
  if(version.pages===undefined||version.pages===null)return;
  if(!Array.isArray(version.pages))throw Error(`${label}.pages must be an array`);
  const seen=new Set<string>();
  for(const page of version.pages){
    if(!page||typeof page!=='object'||Array.isArray(page))throw Error(`${label} has an invalid page`);
    const id=textId(page.pageId,`${label} pageId`);
    if(seen.has(id))throw Error(`${label} has duplicate page ID ${id}`);
    if(page.text!==undefined&&page.text!==null&&typeof page.text!=='string')throw Error(`${label} page ${id} text must be a string`);
    seen.add(id);
  }
}
function pageOf(reference:CitationAnchor,version:TextVersion|null|undefined,pageId:string,original:boolean):{availability:PageAvailability;text?:string} {
  if(!version)return {availability:'version-unavailable'};
  if(version.sourceId!==reference.sourceId)return {availability:'source-mismatch'};
  if(original&&version.versionId!==reference.versionId)return {availability:'version-mismatch'};
  if(version.pages===undefined||version.pages===null)return {availability:'text-unavailable'};
  const page=version.pages.find(item=>item.pageId===pageId);
  if(!page)return {availability:'page-missing'};
  if(page.text===undefined||page.text===null)return {availability:'text-unavailable'};
  return {availability:'available',text:page.text};
}
function compare(text:string|undefined,reference:CitationAnchor):PositionComparison {
  if(text===undefined)return 'not-checked';
  if(reference.excerpt===undefined||reference.excerpt===null||reference.excerpt==='')return 'excerpt-missing';
  if(reference.range===undefined||reference.range===null)return 'range-missing';
  const points=Array.from(text),{start,end}=reference.range;
  if(end>points.length)return 'range-out-of-bounds';
  return points.slice(start,end).join('')===reference.excerpt?'match':'mismatch';
}

/** Find all exact matches, including overlaps, in linear time over code points. */
function findRanges(text:string,excerpt:string):TextRange[]{
  const haystack=Array.from(text),needle=Array.from(excerpt),prefix=new Array<number>(needle.length).fill(0);
  for(let i=1,j=0;i<needle.length;i++){
    while(j>0&&needle[i]!==needle[j])j=prefix[j-1]!;
    if(needle[i]===needle[j])j++;
    prefix[i]=j;
  }
  const found:TextRange[]=[];
  for(let i=0,j=0;i<haystack.length;i++){
    while(j>0&&haystack[i]!==needle[j])j=prefix[j-1]!;
    if(haystack[i]===needle[j])j++;
    if(j===needle.length){found.push({start:i-j+1,end:i+1});j=prefix[j-1]!;}
  }
  return found;
}
function candidates(text:string|undefined,excerpt:string|null|undefined):TargetCheck['candidates']{
  if(text===undefined||excerpt===undefined||excerpt===null||excerpt==='')return {state:'not-checked',ranges:[]};
  const ranges=findRanges(text,excerpt);
  return {state:ranges.length===0?'none':ranges.length===1?'unique':'multiple',ranges};
}

/**
 * Check the original and requested version independently. A candidate never
 * changes the anchor. The target is highlightable only at the existing range,
 * on the same page, when its exact excerpt is unique on that page. A supplied
 * old version that contradicts the stored anchor also suppresses the target
 * highlight. Two different texts under the same version/page identity suppress
 * both highlights because neither copy can be authenticated here.
 * This compares supplied text; it does not authenticate a version or certify a
 * historical claim. Old sources without text or excerpts remain uncheckable.
 */
export function checkCitation(reference:CitationAnchor,versions:CitationVersions):CitationCheck {
  if(!reference||typeof reference!=='object'||Array.isArray(reference))throw Error('citation anchor must be an object');
  textId(reference.sourceId,'citation sourceId');textId(reference.versionId,'citation versionId');textId(reference.pageId,'citation pageId');
  if(reference.excerpt!==undefined&&reference.excerpt!==null&&typeof reference.excerpt!=='string')throw Error('citation excerpt must be a string');
  validateRange(reference.range);
  if(!versions||typeof versions!=='object'||Array.isArray(versions))throw Error('citation versions must be an object');
  validateVersion(versions.original,'original version');validateVersion(versions.target,'target version');
  const targetPageId=versions.targetPageId===undefined?reference.pageId:textId(versions.targetPageId,'target pageId');
  const originalPage=pageOf(reference,versions.original,reference.pageId,true);
  const targetPage=pageOf(reference,versions.target,targetPageId,false);
  const originalComparison=compare(originalPage.text,reference),targetComparison=compare(targetPage.text,reference);
  const samePage=targetPageId===reference.pageId;
  const comparable=samePage&&originalPage.availability==='available'&&targetPage.availability==='available'&&
    versions.original?.versionId===versions.target?.versionId;
  const sameVersionPage:CitationCheck['sameVersionPage']=!comparable?'not-comparable':originalPage.text===targetPage.text?'consistent':'conflict';
  const found=candidates(targetPage.text,reference.excerpt);
  const originalMismatch=originalPage.availability==='available'&&['mismatch','range-out-of-bounds'].includes(originalComparison);
  let reason:HighlightReason;
  if(sameVersionPage==='conflict')reason='version-conflict';
  else if(originalMismatch)reason='original-anchor-mismatch';
  else if(!samePage)reason='different-page';
  else if(targetComparison==='mismatch'||targetComparison==='range-out-of-bounds')reason='locator-mismatch';
  else if(targetComparison!=='match')reason='not-checkable';
  else if(found.state==='multiple')reason='ambiguous';
  else reason='match';
  const range=()=>reference.range?{start:reference.range.start,end:reference.range.end}:null;
  return {
    original:{pageId:reference.pageId,availability:originalPage.availability,comparison:originalComparison,
      highlight:originalComparison==='match'&&sameVersionPage!=='conflict'?range():null},
    target:{pageId:targetPageId,availability:targetPage.availability,comparison:targetComparison,
      highlight:reason==='match'?range():null,candidates:found,samePage,highlightReason:reason},
    sameVersionPage,
  };
}

/**
 * Citation version checking kernel.
 *
 * The first half defines ephemeral inputs for checking a quotation against page
 * text; the second half adds the P05 persisted resource shapes and their strict
 * parsers/resolvers (`sourceVersions[]`, `citations[]`). They do not define a
 * workspace container: the workspace/command layer carries the resources, and
 * decision 002's lossless V2 codec is the exchange owner.
 *
 * Text offsets count Unicode code points, starting at zero, with an exclusive
 * end. A supplementary character counts as one; a combining mark or variation
 * selector counts separately. Comparison is exact: no Unicode, case,
 * punctuation, newline or whitespace normalization is performed.
 */
/** A source version is distinct from a historical source record. */
export interface SourceVersionPage {pageId:string;text?:string|null;[key:string]:unknown;}
export interface SourceVersionEntity {sourceId:string;versionId:string;label?:string;pages?:SourceVersionPage[]|null;[key:string]:unknown;}
export interface CitationRange {start:number;end:number;[key:string]:unknown;}
export interface CitationLocator {sourceId:string;versionId:string;pageId:string;range?:CitationRange|null;excerpt?:string|null;[key:string]:unknown;}
export interface CitationEntity {
  id:string;target:{kind:'relation'|'record';id:string;[key:string]:unknown};
  locator:CitationLocator;originalLocator:CitationLocator;history?:CitationLocator[];
  status:'unverified'|'verified';[key:string]:unknown;
}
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

/* ------------------------------------------------------------------------- *
 * Persisted P05 resources (workspace V2 exchange layer)
 * Source versions are immutable text snapshots keyed by (sourceId,versionId).
 * Citations bind a target to exactly one registered version location; the
 * binding only changes through an explicit `citation.reverify` confirmation.
 * ------------------------------------------------------------------------- */

/** Stable snapshot-map key for one registered source version. */
export function sourceVersionKey(sourceId:string,versionId:string):string{
  textId(sourceId,'source version sourceId');
  textId(versionId,'source version versionId');
  return JSON.stringify([sourceId,versionId]);
}

function cloneObject(raw:unknown,where:string):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error(`${where} must be an object`);
  return structuredClone(raw) as Record<string,unknown>;
}
function optionalString(value:unknown,where:string):string|undefined{
  if(value===undefined)return undefined;
  if(typeof value!=='string')throw Error(`${where} must be a string`);
  return value;
}
function parseSourceVersionPages(raw:unknown,where:string):SourceVersionPage[]|null|undefined{
  if(raw===undefined||raw===null)return raw;
  if(!Array.isArray(raw))throw Error(`${where}.pages must be an array or null`);
  const seen=new Set<string>();
  return raw.map((entry,index)=>{
    const page=cloneObject(entry,`${where}.pages[${index}]`);
    const pageId=textId(page.pageId,`${where}.pages[${index}].pageId`);
    if(seen.has(pageId))throw Error(`${where} has duplicate page ID ${pageId}`);
    if(page.text!==undefined&&page.text!==null&&typeof page.text!=='string')throw Error(`${where}.pages[${index}].text must be a string or null`);
    seen.add(pageId);
    return {...page,pageId} as SourceVersionPage;
  });
}

/** Validate one stored source version. Unknown extra fields are preserved. */
export function parseSourceVersion(raw:unknown,where='source version'):SourceVersionEntity{
  const value=cloneObject(raw,where);
  const sourceId=textId(value.sourceId,`${where}.sourceId`);
  const versionId=textId(value.versionId,`${where}.versionId`);
  const label=optionalString(value.label,`${where}.label`);
  const pages=parseSourceVersionPages(value.pages,where);
  return {...value,sourceId,versionId,...(label===undefined?{}:{label}),...(pages===undefined?{}:{pages})} as SourceVersionEntity;
}
/** Validate a stored source-version list; one body per (sourceId,versionId). */
export function parseSourceVersions(raw:unknown,where='source versions'):SourceVersionEntity[]{
  if(!Array.isArray(raw))throw Error(`${where} must be an array`);
  const versions=raw.map((entry,index)=>parseSourceVersion(entry,`${where}[${index}]`));
  const seen=new Set<string>();
  for(const version of versions){
    const key=sourceVersionKey(version.sourceId,version.versionId);
    if(seen.has(key))throw Error(`${where} has duplicate source version ${key}`);
    seen.add(key);
  }
  return versions;
}
export function sourceVersionMap(versions:readonly SourceVersionEntity[]):Map<string,SourceVersionEntity>{
  return new Map(versions.map(version=>[sourceVersionKey(version.sourceId,version.versionId),structuredClone(version)]));
}

function parseCitationRange(raw:unknown,where:string):CitationRange{
  if(raw===undefined||raw===null)throw Error(`${where}.range is required for a stored citation`);
  const range=cloneObject(raw,where);
  if(!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||
    (range.start as number)<0||(range.end as number)<=(range.start as number))
    throw Error(`${where}.range must be a non-empty half-open range of non-negative code point offsets`);
  return {...range,start:range.start as number,end:range.end as number};
}

/**
 * Validate a stored citation locator. A stored citation always names a source,
 * a registered version, a stable page, an explicit code-point range and the
 * excerpt it claims; parsers never normalize or rewrite the excerpt.
 */
export function parseCitationLocator(raw:unknown,where='citation locator'):CitationLocator{
  const value=cloneObject(raw,where);
  const sourceId=textId(value.sourceId,`${where}.sourceId`);
  const versionId=textId(value.versionId,`${where}.versionId`);
  const pageId=textId(value.pageId,`${where}.pageId`);
  if(typeof value.excerpt!=='string'||!value.excerpt)throw Error(`${where}.excerpt must be a non-empty excerpt and is never rewritten automatically`);
  const range=parseCitationRange(value.range,where);
  return {...value,sourceId,versionId,pageId,range,excerpt:value.excerpt};
}
function parseHistory(raw:unknown,where:string):CitationLocator[]{
  if(raw===undefined)return [];
  if(!Array.isArray(raw))throw Error(`${where}.history must be an array`);
  return raw.map((entry,index)=>parseCitationLocator(entry,`${where}.history[${index}]`));
}

/** Validate one stored version-bound citation; unknown extra fields are preserved. */
export function parseCitation(raw:unknown,where='citation'):CitationEntity{
  const value=cloneObject(raw,where);
  const id=textId(value.id,`${where}.id`);
  const targetValue=cloneObject(value.target,`${where}.target`);
  if(targetValue.kind!=='relation'&&targetValue.kind!=='record')throw Error(`${where}.target.kind must be relation or record`);
  const targetId=textId(targetValue.id,`${where}.target.id`);
  const locator=parseCitationLocator(value.locator,`${where}.locator`);
  const originalLocator=value.originalLocator===undefined
    ?structuredClone(locator)
    :parseCitationLocator(value.originalLocator,`${where}.originalLocator`);
  if(originalLocator.sourceId!==locator.sourceId)throw Error(`${where}.originalLocator.sourceId must match the current locator source`);
  const history=parseHistory(value.history,where);
  for(const [index,locatorEntry] of history.entries())
    if(locatorEntry.sourceId!==locator.sourceId)throw Error(`${where}.history[${index}].sourceId must match the current locator source`);
  const status=value.status===undefined?'unverified':value.status;
  if(status!=='unverified'&&status!=='verified')throw Error(`${where}.status must be unverified or verified`);
  return {...value,id,target:{...targetValue,kind:targetValue.kind,id:targetId},locator,originalLocator,
    ...(history.length?{history}:{}),status} as CitationEntity;
}
/** Validate a stored citation list with unique IDs. */
export function parseCitations(raw:unknown,where='citations'):CitationEntity[]{
  if(!Array.isArray(raw))throw Error(`${where} must be an array`);
  const citations=raw.map((entry,index)=>parseCitation(entry,`${where}[${index}]`));
  const seen=new Set<string>();
  for(const citation of citations){
    if(seen.has(citation.id))throw Error(`${where} has duplicate citation ID ${citation.id}`);
    seen.add(citation.id);
  }
  return citations;
}

export interface CitationReferenceContext {sourceIds:ReadonlySet<string>;relationIds:ReadonlySet<string>;recordIds:ReadonlySet<string>;}
export function sourceVersionText(version:SourceVersionEntity|null|undefined,pageId:string):string|undefined{
  const page=version?.pages?.find(item=>item.pageId===pageId);
  return page?.text===undefined||page?.text===null?undefined:page.text;
}
export function citationLocatorKey(locator:CitationLocator):string{
  return JSON.stringify([locator.sourceId,locator.versionId,locator.pageId,locator.range?.start??null,locator.range?.end??null,locator.excerpt??null]);
}

/**
 * Cross-resource checks applied on workspace load and command execution:
 * (a) one body per (sourceId,versionId); (b) citation targets exist;
 * (c) every locator version is registered under the same source;
 * (d) range is a code-point half-open interval inside the page text and
 * (e) excerpt is present and never rewritten. Failures reject the whole batch
 * and name the resource position.
 */
export function validateCitationResources(
  refs:CitationReferenceContext,
  sourceVersions:readonly SourceVersionEntity[],
  citations:readonly CitationEntity[],
):void{
  const versions=new Map<string,SourceVersionEntity>();
  for(const [index,version] of sourceVersions.entries()){
    const where=`sourceVersions[${index}]`;
    if(!refs.sourceIds.has(version.sourceId))throw Error(`${where} refers to missing source ${version.sourceId}`);
    const key=sourceVersionKey(version.sourceId,version.versionId);
    if(versions.has(key))throw Error(`${where} duplicates source version ${key}`);
    versions.set(key,version);
  }
  const citationIds=new Set<string>();
  for(const [index,citation] of citations.entries()){
    const where=`citations[${index}]`;
    if(citationIds.has(citation.id))throw Error(`${where} duplicates citation ID ${citation.id}`);
    citationIds.add(citation.id);
    const targetMissing=citation.target.kind==='relation'
      ?!refs.relationIds.has(citation.target.id)
      :!refs.recordIds.has(citation.target.id);
    if(targetMissing)throw Error(`${where} targets missing ${citation.target.kind} ${citation.target.id}`);
    const locators:[string,CitationLocator][]=[['locator',citation.locator],['originalLocator',citation.originalLocator]];
    citation.history?.forEach((locator,historyIndex)=>locators.push([`history[${historyIndex}]`,locator]));
    for(const [label,locator] of locators){
      if(!refs.sourceIds.has(locator.sourceId))throw Error(`${where}.${label} refers to missing source ${locator.sourceId}`);
      const version=versions.get(sourceVersionKey(locator.sourceId,locator.versionId));
      if(!version)throw Error(`${where}.${label} refers to unregistered source version ${locator.versionId} of ${locator.sourceId}`);
      const pageText=sourceVersionText(version,locator.pageId);
      // An archived catalogue locator may lack full text. Keep it uncheckable
      // instead of inventing source text or refusing old evidence.
      if(pageText===undefined)continue;
      const codePoints=Array.from(pageText).length;
      if(locator.range&&locator.range.end>codePoints)
        throw Error(`${where}.${label}.range ends at ${locator.range.end} but page text has ${codePoints} code points`);
    }
  }
}

/** Visible state derived from the current resources; never persisted. */
export type CitationEvidenceState='verified'|'needs-relocation'|'unavailable';
export interface CitationEvidence {
  readonly citationId:string;
  readonly state:CitationEvidenceState;
  readonly originalVersion?:SourceVersionEntity;
  readonly targetVersion?:SourceVersionEntity;
  readonly targetVersionId?:string;
  readonly check:CitationCheck;
  /** Original locator followed by every superseded locator, for old-version review. */
  readonly previousLocators:readonly CitationLocator[];
}
function textVersionOf(version:SourceVersionEntity):TextVersion{
  return {sourceId:version.sourceId,versionId:version.versionId,
    ...(version.pages===undefined?{}:{pages:version.pages===null?null:version.pages.map(page=>({pageId:page.pageId,text:page.text}))})};
}
export function listSourceVersions(versions:readonly SourceVersionEntity[],sourceId:string):SourceVersionEntity[]{
  return versions.filter(version=>version.sourceId===sourceId);
}
/**
 * Resolve the conservative highlight state for one citation. The target defaults
 * to the last registered version of the source (in registration order); an
 * explicit targetVersionId lets the reader check another version. A candidate is
 * a suggestion only: `check.target.highlight` stays null unless the stored range
 * and excerpt still agree on the checked version.
 */
export function resolveCitationEvidence(
  citation:CitationEntity,
  sourceVersions:readonly SourceVersionEntity[],
  targetVersionId?:string,
):CitationEvidence{
  const versions=listSourceVersions(sourceVersions,citation.locator.sourceId);
  const originalVersion=versions.find(version=>version.versionId===citation.locator.versionId);
  const resolvedTargetId=targetVersionId??versions.at(-1)?.versionId;
  const targetVersion=resolvedTargetId===undefined?undefined:versions.find(version=>version.versionId===resolvedTargetId);
  let check=checkCitation(citation.locator,{
    original:originalVersion?textVersionOf(originalVersion):undefined,
    target:targetVersion?textVersionOf(targetVersion):undefined,
  });
  // A target match cannot establish an old binding when its original page
  // is unavailable. A candidate may still be offered for human review.
  if(check.original.comparison!=='match'&&check.target.highlight)
    check={...check,target:{...check.target,highlight:null,highlightReason:'not-checkable'}};
  // A human-confirmed binding identifies a specific range in its own version,
  // even when another identical excerpt occurs elsewhere on that page.
  if(citation.status==='verified'&&targetVersion?.versionId===citation.locator.versionId&&
    check.original.comparison==='match'&&check.target.comparison==='match'&&check.target.highlightReason==='ambiguous'&&citation.locator.range)
    check={...check,target:{...check.target,highlight:{start:citation.locator.range.start,end:citation.locator.range.end},highlightReason:'match'}};
  const state:CitationEvidenceState=check.original.availability!=='available'?'unavailable':check.target.highlightReason==='match'?'verified'
    :['locator-mismatch','ambiguous','original-anchor-mismatch','version-conflict','different-page'].includes(check.target.highlightReason)
      ?'needs-relocation'
      :'unavailable';
  const seen=new Set<string>();
  const previousLocators:CitationLocator[]=[];
  for(const locator of [citation.originalLocator,...(citation.history??[])]){
    const key=citationLocatorKey(locator);
    if(seen.has(key))continue;
    seen.add(key);previousLocators.push(locator);
  }
  return {citationId:citation.id,state,originalVersion,targetVersion,targetVersionId:resolvedTargetId,check,previousLocators};
}

const identifierSchema={type:'string',pattern:'\\S'};
const locatorSchema={type:'object',required:['sourceId','versionId','pageId','range','excerpt'],properties:{
  sourceId:identifierSchema,versionId:identifierSchema,pageId:identifierSchema,excerpt:{type:'string',minLength:1},
  range:{type:'object',required:['start','end'],properties:{start:{type:'integer',minimum:0},end:{type:'integer',minimum:1}}},
}};
/** These commands operate only on a validated 0.5.2 workspace. */
export const citationOperationRegistry={
  'source.version.upsert':{type:'source.version.upsert',description:'Register an immutable source text version in a V2 workspace.',
    input:{type:'object',required:['type','value'],additionalProperties:false,properties:{type:{const:'source.version.upsert'},value:{
      type:'object',required:['sourceId','versionId'],properties:{sourceId:identifierSchema,versionId:identifierSchema,label:{type:'string'},
        pages:{oneOf:[{type:'array',items:{type:'object',required:['pageId'],properties:{pageId:identifierSchema,text:{type:['string','null']}}}},{type:'null'}]}},
    }}}},
  'citation.set':{type:'citation.set',description:'Create an unverified citation in a V2 workspace.',
    input:{type:'object',required:['type','value'],additionalProperties:false,properties:{type:{const:'citation.set'},value:{
      type:'object',required:['id','target','locator'],properties:{id:identifierSchema,target:{type:'object',required:['kind','id'],properties:{kind:{enum:['relation','record']},id:identifierSchema}},
        locator:locatorSchema,originalLocator:locatorSchema,history:{type:'array',maxItems:0},status:{const:'unverified'}},
    }}}},
  'citation.reverify':{type:'citation.reverify',description:'Explicitly confirm a matching location and keep the earlier binding; same-version corrections require expectedLocator.',
    input:{type:'object',required:['type','id','expectedVersionId','locator'],additionalProperties:false,properties:{
      type:{const:'citation.reverify'},id:identifierSchema,expectedVersionId:identifierSchema,locator:locatorSchema,expectedLocator:locatorSchema,
    }}},
} as const;
type V2Workspace=Record<string,unknown>&{format:string;formatVersion:string;exchange:unknown;records:unknown[];relations:unknown[];sources:unknown[]};
export interface CitationResourceChange {kind:'source-version'|'citation';id:string;before:{present:false}|{present:true;value:unknown};after:{present:false}|{present:true;value:unknown};}
export interface PreparedCitationResources {workspace:V2Workspace;changes:CitationResourceChange[];}
function sameJson(left:unknown,right:unknown):boolean{
  if(Object.is(left,right))return true;
  if(Array.isArray(left)||Array.isArray(right))return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((value,index)=>sameJson(value,right[index]));
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>,keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&sameJson(a[key],b[key]));
}
function ids(raw:unknown[],label:string):Set<string>{
  return new Set(raw.map((item,index)=>textId(cloneObject(item,`${label}[${index}]`).id,`${label}[${index}].id`)));
}
function onlyKeys(value:Record<string,unknown>,allowed:readonly string[],where:string):void{
  for(const key of Object.keys(value))if(!allowed.includes(key))throw Error(`${where}.${key} is not supported`);
}
function entry<T extends {id:string}>(list:readonly T[],id:string):T|undefined{return list.find(item=>item.id===id);}
function locatorEqual(left:CitationLocator,right:CitationLocator):boolean{return citationLocatorKey(left)===citationLocatorKey(right);}

/**
 * Apply citation operations to a cloned V2 workspace. The caller must first
 * validate the workspace with decodeWorkspaceV2 and validate the result again
 * before publishing. Existing unrelated JSON values are copied unchanged.
 */
export function prepareCitationBatchV2(input:unknown,operations:unknown):PreparedCitationResources{
  const workspace=cloneObject(input,'workspace') as V2Workspace;
  const exchange=workspace.exchange as {format?:unknown;version?:unknown}|null;
  if(workspace.format!=='mailuo-workspace'||workspace.formatVersion!=='0.5.2'||!exchange||exchange.format!=='mailuo-exchange'||exchange.version!==1)
    throw Error('citation operations require a validated 0.5.2 workspace');
  if(!Array.isArray(workspace.records)||!Array.isArray(workspace.relations)||!Array.isArray(workspace.sources))throw Error('invalid workspace graph resources');
  if(!Array.isArray(operations)||!operations.length)throw Error('citation operations must be a nonempty array');
  const versionsRaw=workspace.sourceVersions===undefined?[]:structuredClone(workspace.sourceVersions);
  const citationsRaw=workspace.citations===undefined?[]:structuredClone(workspace.citations);
  if(!Array.isArray(versionsRaw)||!Array.isArray(citationsRaw))throw Error('workspace citation resources must be arrays');
  let versions=parseSourceVersions(versionsRaw,'workspace.sourceVersions'),citations=parseCitations(citationsRaw,'workspace.citations');
  const refs={recordIds:ids(workspace.records,'workspace.records'),relationIds:ids(workspace.relations,'workspace.relations'),sourceIds:ids(workspace.sources,'workspace.sources')};
  validateCitationResources(refs,versions,citations);
  const targets=new Map<string,{kind:'source-version'|'citation';id:string;before:unknown}>();
  for(const [index,raw] of operations.entries()){
    const where=`operations[${index}]`,op=cloneObject(raw,where);
    if(op.type==='source.version.upsert'){
      onlyKeys(op,['type','value'],where);
      const next=parseSourceVersion(op.value,`${where}.value`),key=sourceVersionKey(next.sourceId,next.versionId);
      const previous=versions.find(item=>sourceVersionKey(item.sourceId,item.versionId)===key);
      if(previous&&!sameJson(previous.pages??null,next.pages??null))throw Error(`source.version.upsert: source version ${key} already has different text; register a new versionId`);
      if(!refs.sourceIds.has(next.sourceId))throw Error(`source.version.upsert: missing source ${next.sourceId}`);
      if(!targets.has(`source-version:${key}`))targets.set(`source-version:${key}`,{kind:'source-version',id:key,before:previous===undefined?undefined:structuredClone(versionsRaw[versions.indexOf(previous)])});
      const nextRaw=previous?{...cloneObject(versionsRaw[versions.indexOf(previous)],`workspace.sourceVersions[${versions.indexOf(previous)}]`),...cloneObject(op.value,`${where}.value`)}:structuredClone(op.value);
      if(previous)versionsRaw[versions.indexOf(previous)]=nextRaw;else versionsRaw.push(nextRaw);
      versions=parseSourceVersions(versionsRaw,'workspace.sourceVersions');
    }else if(op.type==='citation.set'){
      onlyKeys(op,['type','value'],where);
      const next=parseCitation(op.value,`${where}.value`);
      if(entry(citations,next.id))throw Error(`citation.set: citation ${next.id} already exists; re-locate only with citation.reverify`);
      if(next.status!=='unverified'||(next.history?.length??0)!==0||!locatorEqual(next.originalLocator,next.locator))
        throw Error('citation.set requires an unverified original locator without prior history');
      if(!targets.has(`citation:${next.id}`))targets.set(`citation:${next.id}`,{kind:'citation',id:next.id,before:undefined});
      citationsRaw.push(next);citations=parseCitations(citationsRaw,'workspace.citations');
    }else if(op.type==='citation.reverify'){
      onlyKeys(op,['type','id','expectedVersionId','expectedLocator','locator'],where);
      const id=textId(op.id,`${where}.id`),expectedVersion=textId(op.expectedVersionId,`${where}.expectedVersionId`);
      const current=entry(citations,id);if(!current)throw Error(`citation.reverify: missing citation ${id}`);
      if(current.locator.versionId!==expectedVersion)throw Error(`citation.reverify: stale citation version: expected ${expectedVersion}, actual ${current.locator.versionId}`);
      const next=parseCitationLocator(op.locator,`${where}.locator`);
      if(op.expectedLocator!==undefined&&!locatorEqual(parseCitationLocator(op.expectedLocator,`${where}.expectedLocator`),current.locator))throw Error('citation.reverify: stale citation locator');
      if(next.versionId===current.locator.versionId&&op.expectedLocator===undefined)throw Error('citation.reverify within one version requires expectedLocator');
      if(next.sourceId!==current.locator.sourceId)throw Error('citation.reverify: the source cannot change when re-locating');
      if(next.excerpt!==current.locator.excerpt)throw Error('citation.reverify: the excerpt must stay unchanged when re-locating');
      const originalVersion=versions.find(item=>item.sourceId===current.locator.sourceId&&item.versionId===current.locator.versionId);
      const target=versions.find(item=>item.sourceId===next.sourceId&&item.versionId===next.versionId);
      if(!target)throw Error(`citation.reverify: unregistered source version ${next.versionId} of ${next.sourceId}`);
      const originalCheck=checkCitation(current.locator,{original:originalVersion?textVersionOf(originalVersion):undefined});
      if(originalCheck.original.availability!=='available')throw Error('citation.reverify: original version text is unavailable');
      const pageText=sourceVersionText(target,next.pageId);
      if(pageText===undefined)throw Error(`citation.reverify: page ${next.pageId} of ${next.versionId} has no text`);
      const points=Array.from(pageText),range=next.range!;
      if(range.end>points.length)throw Error(`citation.reverify: range ends at ${range.end} but page text has ${points.length} code points`);
      if(points.slice(range.start,range.end).join('')!==next.excerpt)throw Error('citation.reverify: the confirmed range text does not match the stored excerpt');
      const position=citations.findIndex(item=>item.id===id);
      if(!targets.has(`citation:${id}`))targets.set(`citation:${id}`,{kind:'citation',id,before:structuredClone(citationsRaw[position])});
      const rawCurrent=cloneObject(citationsRaw[position],`workspace.citations[${position}]`);
      citationsRaw[position]={...rawCurrent,originalLocator:rawCurrent.originalLocator??structuredClone(current.originalLocator),
        locator:next,...(!locatorEqual(current.locator,next)?{history:[...(current.history??[]),structuredClone(current.locator)]}:{}),status:'verified'};
      citations=parseCitations(citationsRaw,'workspace.citations');
    }else throw Error(`${where}.type is not a supported V2 citation operation`);
  }
  validateCitationResources(refs,versions,citations);
  const changes:CitationResourceChange[]=[];
  for(const target of targets.values()){
    const after=target.kind==='citation'?citationsRaw[citations.findIndex(item=>item.id===target.id)]
      :versionsRaw[versions.findIndex(item=>sourceVersionKey(item.sourceId,item.versionId)===target.id)];
    if(sameJson(target.before,after))continue;
    changes.push({kind:target.kind,id:target.id,before:target.before===undefined?{present:false}:{present:true,value:structuredClone(target.before)},
      after:after===undefined?{present:false}:{present:true,value:structuredClone(after)}});
  }
  if(changes.some(change=>change.kind==='source-version'))workspace.sourceVersions=versionsRaw;
  if(changes.some(change=>change.kind==='citation'))workspace.citations=citationsRaw;
  return {workspace,changes};
}

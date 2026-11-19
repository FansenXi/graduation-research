import assert from 'node:assert/strict';
import {checkCitation} from '../../dist/citation-engine/src/index.js';

// All examples are synthetic. Offsets are zero-based, half-open Unicode code
// points: supplementary characters count once; combining marks and variation
// selectors count separately. No character or whitespace normalization occurs.
const version=(versionId,pages,sourceId='source:synthetic')=>({sourceId,versionId,...(pages===undefined?{}:{pages})});
const page=(pageId,text)=>({pageId,text});
const anchor=(excerpt,range,pageId='p77')=>({sourceId:'source:synthetic',versionId:'v1',pageId,excerpt,range});
const text=(versionId,value,pageId='p77')=>version(versionId,[page(pageId,value)]);
const check=(ref,original,target,targetPageId)=>checkCitation(ref,{original,target,...(targetPageId===undefined?{}:{targetPageId})});
const span=(start,end)=>({start,end});

{
  const ref=anchor('甲段',span(2,4));
  const result=check(ref,text('v1','前言甲段尾'),text('v2','前言甲段尾'));
  assert.equal(result.original.availability,'available');
  assert.equal(result.original.comparison,'match');
  assert.deepEqual(result.original.highlight,span(2,4));
  assert.equal(result.target.comparison,'match');
  assert.equal(result.target.candidates.state,'unique');
  assert.deepEqual(result.target.candidates.ranges,[span(2,4)]);
  assert.deepEqual(result.target.highlight,span(2,4));
  assert.equal(result.target.highlightReason,'match');
  assert.notEqual(result.original.highlight,result.target.highlight,'output ranges do not share mutable object identity');
}
{
  // The printed page is unchanged but the two OCR paragraphs exchange order.
  const ref=anchor('甲段',span(0,2));
  const result=check(ref,text('v1','甲段\n乙段'),text('v2','乙段\n甲段'));
  assert.equal(result.original.comparison,'match');
  assert.deepEqual(result.original.highlight,span(0,2));
  assert.equal(result.target.availability,'available');
  assert.equal(result.target.comparison,'mismatch');
  assert.equal(result.target.highlightReason,'locator-mismatch');
  assert.equal(result.target.highlight,null);
  assert.deepEqual(result.target.candidates,{state:'unique',ranges:[span(3,5)]});
  assert.deepEqual(ref.range,span(0,2),'a candidate does not rebind the original citation');
}
{
  const ref=anchor('甲段',span(0,2));
  const noOld=check(ref,undefined,text('v2','甲段'));
  assert.equal(noOld.original.availability,'version-unavailable');
  assert.equal(noOld.original.comparison,'not-checked');
  assert.equal(noOld.target.comparison,'match');
  assert.deepEqual(noOld.target.highlight,span(0,2));
  assert.equal(check(ref,version('v1'),text('v2','甲段')).original.availability,'text-unavailable');
  assert.equal(check(ref,version('v1',[]),text('v2','甲段')).original.availability,'page-missing');
  assert.equal(check(ref,text('v1','甲段'),undefined).target.availability,'version-unavailable');
  const noText=check(ref,text('v1','甲段'),version('v2'));
  assert.equal(noText.target.availability,'text-unavailable');
  assert.equal(noText.target.candidates.state,'not-checked');
  assert.equal(noText.target.highlight,null);
  const missingPage=check(ref,text('v1','甲段'),version('v2',[]));
  assert.equal(missingPage.target.availability,'page-missing');
  assert.equal(missingPage.target.comparison,'not-checked');
  assert.equal(missingPage.target.highlight,null);
  const missingPageText=check(ref,text('v1','甲段'),version('v2',[page('p77',null)]));
  assert.equal(missingPageText.target.availability,'text-unavailable');
  const emptyPage=check(ref,text('v1','甲段'),text('v2',''));
  assert.equal(emptyPage.target.availability,'available');
  assert.equal(emptyPage.target.comparison,'range-out-of-bounds');
  assert.equal(emptyPage.target.candidates.state,'none');
}
{
  // Legacy references can keep their page without claiming an excerpt exists.
  const ref=anchor(null,span(0,2));
  const result=check(ref,text('v1','甲段'),text('v2','甲段'));
  assert.equal(result.original.availability,'available');
  assert.equal(result.original.comparison,'excerpt-missing');
  assert.equal(result.target.comparison,'excerpt-missing');
  assert.equal(result.target.candidates.state,'not-checked');
  assert.equal(result.target.highlight,null);
  const noRange=check(anchor('甲段',null),text('v1','甲段'),text('v2','甲段'));
  assert.equal(noRange.original.comparison,'range-missing');
  assert.equal(noRange.target.comparison,'range-missing');
  assert.equal(noRange.target.candidates.state,'unique');
  assert.equal(noRange.target.highlight,null,'a unique candidate is not an approved range');
}
{
  const ref=anchor('同文',span(0,2));
  const result=check(ref,text('v1','同文。'),text('v2','同文。同文'));
  assert.equal(result.target.comparison,'match');
  assert.equal(result.target.candidates.state,'multiple');
  assert.deepEqual(result.target.candidates.ranges,[span(0,2),span(3,5)]);
  assert.equal(result.target.highlight,null);
  assert.equal(result.target.highlightReason,'ambiguous');
  assert.deepEqual(result.original.highlight,span(0,2),'the original version retains its own bound location');
  const overlapping=check(anchor('aba',span(0,3)),text('v1','aba'),text('v2','ababa'));
  assert.deepEqual(overlapping.target.candidates.ranges,[span(0,3),span(2,5)]);
  assert.equal(overlapping.target.highlight,null);
}
{
  const moved=check(anchor('甲',span(3,4)),text('v1','前三二甲'),text('v2','甲'));
  assert.equal(moved.target.comparison,'range-out-of-bounds');
  assert.deepEqual(moved.target.candidates,{state:'unique',ranges:[span(0,1)]});
  assert.equal(moved.target.highlight,null);
  const wrongOld=check(anchor('甲乙',span(0,2)),text('v1','丙丁'),text('v2','甲乙'));
  assert.equal(wrongOld.original.comparison,'mismatch');
  assert.equal(wrongOld.target.comparison,'match');
  assert.equal(wrongOld.target.highlightReason,'original-anchor-mismatch');
  assert.equal(wrongOld.target.highlight,null);
}
{
  // Astral characters are one code point even though JS strings use two UTF-16 units.
  const supplementary=check(anchor('𠮷乙',span(1,3)),text('v1','甲𠮷乙X'),text('v2','甲𠮷乙X'));
  assert.deepEqual(supplementary.target.highlight,span(1,3));
  const changedGlyph=check(anchor('𠮷乙',span(1,3)),text('v1','甲𠮷乙X'),text('v2','甲吉乙X'));
  assert.equal(changedGlyph.target.comparison,'mismatch');
  assert.equal(changedGlyph.target.candidates.state,'none');
  assert.equal(changedGlyph.target.highlight,null);
  // The decomposed e + accent + variation selector is three code points.
  const original='A😀e\u0301\uFE0FB',quote='e\u0301\uFE0F';
  const decomposed=check(anchor(quote,span(2,5)),text('v1',original),text('v2',original));
  assert.deepEqual(decomposed.target.highlight,span(2,5));
  const composed=check(anchor(quote,span(2,5)),text('v1',original),text('v2','A😀é\uFE0FB'));
  assert.equal(composed.target.comparison,'mismatch');
  assert.equal(composed.target.candidates.state,'none');
  assert.equal(composed.target.highlight,null);
  const lineEnding=check(anchor('甲\r\n乙',span(0,4)),text('v1','甲\r\n乙'),text('v2','甲\n乙'));
  assert.equal(lineEnding.target.candidates.state,'none');
  assert.equal(lineEnding.target.highlight,null);
}
{
  const ref=anchor('甲',span(0,1));
  const wrongSource=check(ref,text('v1','甲'),version('v2',[page('p77','甲')],'another-source'));
  assert.equal(wrongSource.target.availability,'source-mismatch');
  assert.equal(wrongSource.target.comparison,'not-checked');
  assert.equal(wrongSource.target.highlight,null);
  const wrongOldSource=check(ref,version('v1',[page('p77','甲')],'another-source'),text('v2','甲'));
  assert.equal(wrongOldSource.original.availability,'source-mismatch');
  assert.equal(wrongOldSource.original.highlight,null);
  const wrongOld=check(ref,text('v0','甲'),text('v2','甲'));
  assert.equal(wrongOld.original.availability,'version-mismatch');
  assert.equal(wrongOld.original.highlight,null);
  const changedPage=check(ref,text('v1','甲'),text('v2','甲','p78'),'p78');
  assert.equal(changedPage.target.samePage,false);
  assert.equal(changedPage.target.comparison,'match');
  assert.equal(changedPage.target.highlightReason,'different-page');
  assert.equal(changedPage.target.highlight,null,'an explicitly searched different page is only a candidate');
  const sameIdDifferentText=check(ref,text('v1','甲乙'),text('v1','甲丙'));
  assert.equal(sameIdDifferentText.target.comparison,'match');
  assert.equal(sameIdDifferentText.sameVersionPage,'conflict');
  assert.equal(sameIdDifferentText.original.highlight,null);
  assert.equal(sameIdDifferentText.target.highlightReason,'version-conflict');
  assert.equal(sameIdDifferentText.target.highlight,null);
  assert.equal(check(ref,text('v1','甲乙'),text('v1','甲乙')).sameVersionPage,'consistent');
}
{
  const ref=Object.freeze({...anchor('甲',Object.freeze(span(0,1)))});
  const old=Object.freeze({...text('v1','甲'),pages:Object.freeze([Object.freeze(page('p77','甲'))])});
  const newer=Object.freeze({...text('v2','乙甲'),pages:Object.freeze([Object.freeze(page('p77','乙甲'))])});
  const before=JSON.stringify({ref,old,newer});
  checkCitation(ref,Object.freeze({original:old,target:newer}));
  assert.equal(JSON.stringify({ref,old,newer}),before);
  assert.throws(()=>checkCitation(anchor('甲',span(-1,1)),{original:old,target:newer}),/range/);
  assert.throws(()=>checkCitation(anchor('甲',span(1,1)),{original:old,target:newer}),/range/);
  assert.throws(()=>checkCitation(anchor('甲',span(0,1.5)),{original:old,target:newer}),/range/);
  assert.throws(()=>checkCitation(anchor('甲',span(0,1)),{original:old,target:version('v2',[page('p77','甲'),page('p77','乙')])}),/duplicate page ID/);
  assert.throws(()=>checkCitation({...ref,sourceId:''},{original:old,target:newer}),/sourceId/);
}
console.log('PASS exact citation version comparison, old availability, conservative candidates and Unicode code-point offsets');

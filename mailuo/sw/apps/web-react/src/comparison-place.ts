// Session-only navigation data. Never store source text, labels or note drafts.
const groups=['direct','common','primary','partner'] as const;
export type ComparisonGroup=typeof groups[number];
export type ComparisonPlace={
  displayId:string;recordId:string;
  open:ComparisonGroup[];evidence:string[];locations:string[];
  scrollTop:number;anchor?:{recordId:string;offset:number};
};
const position=(v:number)=>Number.isFinite(v)&&Math.abs(v)<=1e7;
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512;

export function cleanComparison(raw:ComparisonPlace|undefined):ComparisonPlace|undefined{
  if(!raw||!id(raw.recordId)||!id(raw.displayId)||!Array.isArray(raw.open))return;
  const clean=(ids:unknown)=>Array.isArray(ids)?ids.filter(id).slice(0,32):[];
  const anchor=raw.anchor;
  return {recordId:raw.recordId,displayId:raw.displayId,open:groups.filter(group=>raw.open.includes(group)),
    evidence:clean(raw.evidence),locations:clean(raw.locations),
    scrollTop:position(raw.scrollTop)?Math.max(0,raw.scrollTop):0,
    ...(anchor&&id(anchor.recordId)&&position(anchor.offset)?{anchor:{recordId:anchor.recordId,offset:anchor.offset}}:{})};
}

// Sampling is explicit on exit. Scrolling and opening an item cause no writes.
export function captureComparison(body:HTMLElement,recordId:string,displayId:string):ComparisonPlace{
  const open=Array.from(body.querySelectorAll<HTMLDetailsElement>('[data-comparison-group][open]'),
    el=>el.dataset.comparisonGroup as ComparisonGroup);
  const expanded=(className:string)=>Array.from(body.querySelectorAll<HTMLElement>(
    '[data-comparison-record]:has(> .'+className+'[open])'),el=>el.dataset.comparisonRecord!);
  const scrollTop=body.scrollTop;
  const result:ComparisonPlace={recordId,displayId,open,scrollTop,
    evidence:expanded('ob-evidence'),locations:expanded('ob-positions')};
  if(scrollTop>0){
    const box=body.getBoundingClientRect();
    for(const row of body.querySelectorAll<HTMLElement>('[data-comparison-record]')){
      const rect=row.getBoundingClientRect();
      if(rect.height&&rect.bottom>box.top&&rect.top<box.bottom){
        result.anchor={recordId:row.dataset.comparisonRecord!,offset:rect.top-box.top};
        break;
      }
    }
  }
  return result;
}

export function restoreComparison(body:HTMLElement,place:ComparisonPlace){
  for(const group of body.querySelectorAll<HTMLDetailsElement>('[data-comparison-group]'))
    group.open=place.open.includes(group.dataset.comparisonGroup as ComparisonGroup);
  let anchor:HTMLElement|undefined;
  for(const row of body.querySelectorAll<HTMLElement>('[data-comparison-record]')){
    const record=row.dataset.comparisonRecord!;
    for(const entry of row.querySelectorAll<HTMLDetailsElement>(':scope > details')){
      if(entry.classList.contains('ob-evidence'))entry.open=place.evidence.includes(record);
      if(entry.classList.contains('ob-positions'))entry.open=place.locations.includes(record);
    }
    if(record===place.anchor?.recordId)anchor=row;
  }
  // The text may wrap differently when the width changes. Prefer the same
  // record at the same offset over a raw scroll position in that case.
  const rect=anchor?.getBoundingClientRect();
  body.scrollTop=rect?.height&&place.anchor?
    body.scrollTop+rect.top-body.getBoundingClientRect().top-place.anchor.offset:place.scrollTop;
}

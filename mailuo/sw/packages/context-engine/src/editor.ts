import type {ContextMembership, ContextReferenceContext, HistoricalClaim, ResearchContextDocument, ResearchSection} from './types.js';
import {parseResearchContextDocument} from './validation.js';

export type ContextEditOp =
  | {type:'context.update';patch:Partial<Pick<ResearchContextDocument['context'],'label'|'description'|'status'|'focusRecordIds'>>}
  | {type:'section.add';section:ResearchSection}
  | {type:'section.update';id:string;patch:Partial<Pick<ResearchSection,'label'|'description'|'typeId'>>}
  | {type:'section.remove';id:string}
  | {type:'membership.add';membership:ContextMembership}
  | {type:'membership.update';id:string;patch:Partial<Pick<ContextMembership,'role'|'reason'|'status'>>}
  | {type:'membership.move';id:string;direction:-1|1}
  | {type:'membership.remove';id:string}
  | {type:'anchor.add';anchor:ResearchContextDocument['anchors'][number]}
  | {type:'anchor.review';id:string;status:'draft'|'in_review'|'published'}
  | {type:'claim.add';claim:HistoricalClaim}
  | {type:'path.add';path:ResearchContextDocument['paths'][number]}
  | {type:'view.add';view:ResearchContextDocument['views'][number]};

export class ContextEditor {
  private doc:ResearchContextDocument;
  private past:ResearchContextDocument[]=[];
  private future:ResearchContextDocument[]=[];
  private revision:number;
  readonly history:{revision:number;author:string;at:string;summary:string;ops:number}[]=[];
  constructor(initial:ResearchContextDocument, private readonly refs:ContextReferenceContext, private readonly author='context-editor', private readonly clock:()=>string=()=>new Date().toISOString()){
    this.doc=parseResearchContextDocument(initial,refs);
    this.revision=this.doc.context.version;
    this.history.push(...this.doc.context.revisionHistory);
  }
  snapshot():ResearchContextDocument{return structuredClone(this.doc);}
  get current(){return this.doc;}
  apply(ops:ContextEditOp[],summary='context edit'):ResearchContextDocument{
    if(!ops.length)throw Error('empty context transaction');
    const next=structuredClone(this.doc);
    for(const op of ops)applyOp(next,op);
    next.context.version=this.revision+1;
    next.context.updatedAt=this.clock();
    next.context.revisionHistory.push({revision:next.context.version,author:this.author,at:next.context.updatedAt,summary,ops:ops.length});
    const validated=parseResearchContextDocument(next,this.refs);
    this.past.push(this.doc);this.future=[];
    this.doc=validated;this.revision=validated.context.version;
    this.history.push(validated.context.revisionHistory[validated.context.revisionHistory.length-1]!);
    return this.snapshot();
  }
  undo():ResearchContextDocument{
    const previous=this.past.pop();
    if(!previous)return this.snapshot();
    this.future.push(this.doc);this.doc=previous;this.revision=previous.context.version;return this.snapshot();
  }
  redo():ResearchContextDocument{
    const next=this.future.pop();
    if(!next)return this.snapshot();
    this.past.push(this.doc);this.doc=next;this.revision=next.context.version;return this.snapshot();
  }
}

function applyOp(doc:ResearchContextDocument,op:ContextEditOp):void{
  if(op.type==='context.update'){
    if(op.patch.label!==undefined)doc.context.label=op.patch.label;
    if(op.patch.description!==undefined)doc.context.description=op.patch.description;
    if(op.patch.status!==undefined)doc.context.status=op.patch.status;
    if(op.patch.focusRecordIds!==undefined)doc.context.focusRecordIds=[...new Set(op.patch.focusRecordIds)];
    return;
  }
  if(op.type==='section.add'){
    if(doc.sections.some(section=>section.id===op.section.id))throw Error(`duplicate section ${op.section.id}`);
    if(op.section.contextId!==doc.context.id)throw Error('section contextId must match context');
    doc.sections.push(op.section);doc.context.sectionIds.push(op.section.id);return;
  }
  if(op.type==='section.update'){
    const section=doc.sections.find(item=>item.id===op.id);if(!section)throw Error(`section ${op.id} not found`);
    Object.assign(section,op.patch);return;
  }
  if(op.type==='section.remove'){
    const section=doc.sections.find(item=>item.id===op.id);if(!section)throw Error(`section ${op.id} not found`);
    const removed=new Set(section.membershipIds);
    doc.sections=doc.sections.filter(item=>item.id!==op.id);
    doc.memberships=doc.memberships.filter(item=>!removed.has(item.id));
    doc.context.sectionIds=doc.context.sectionIds.filter(id=>id!==op.id);
    doc.context.claimIds=doc.context.claimIds.filter(id=>doc.claims.some(claim=>claim.id===id));
    return;
  }
  if(op.type==='membership.add'){
    const membership=op.membership;
    if(doc.memberships.some(item=>item.id===membership.id))throw Error(`duplicate membership ${membership.id}`);
    if(membership.contextId!==doc.context.id)throw Error('membership contextId must match context');
    const section=doc.sections.find(item=>item.id===membership.sectionId);if(!section)throw Error(`section ${membership.sectionId} not found`);
    doc.memberships.push(membership);section.membershipIds.push(membership.id);return;
  }
  if(op.type==='membership.update'){
    const membership=doc.memberships.find(item=>item.id===op.id);if(!membership)throw Error(`membership ${op.id} not found`);
    Object.assign(membership,op.patch);return;
  }
  if(op.type==='membership.move'){
    const membership=doc.memberships.find(item=>item.id===op.id);if(!membership)throw Error(`membership ${op.id} not found`);
    const section=doc.sections.find(item=>item.id===membership.sectionId);if(!section)throw Error(`section ${membership.sectionId} not found`);
    const index=section.membershipIds.indexOf(membership.id);const target=index+op.direction;
    if(target<0||target>=section.membershipIds.length)return;
    [section.membershipIds[index],section.membershipIds[target]]=[section.membershipIds[target]!,section.membershipIds[index]!];
    membership.order=target;
    const siblings=section.membershipIds.map(id=>doc.memberships.find(item=>item.id===id)).filter((item):item is ContextMembership=>!!item).sort((left,right)=>section.membershipIds.indexOf(left.id)-section.membershipIds.indexOf(right.id));
    siblings.forEach((item,order)=>{item.order=order;});
    return;
  }
  if(op.type==='membership.remove'){
    const membership=doc.memberships.find(item=>item.id===op.id);if(!membership)throw Error(`membership ${op.id} not found`);
    doc.memberships=doc.memberships.filter(item=>item.id!==op.id);
    for(const section of doc.sections)section.membershipIds=section.membershipIds.filter(id=>id!==op.id);
    return;
  }
  if(op.type==='anchor.add'){
    if(doc.anchors.some(item=>item.id===op.anchor.id))throw Error(`duplicate anchor ${op.anchor.id}`);
    doc.anchors.push(op.anchor);doc.context.anchorIds.push(op.anchor.id);return;
  }
  if(op.type==='anchor.review'){
    const anchor=doc.anchors.find(item=>item.id===op.id);if(!anchor)throw Error(`anchor ${op.id} not found`);
    anchor.status=op.status;return;
  }
  if(op.type==='claim.add'){
    if(doc.claims.some(item=>item.id===op.claim.id))throw Error(`duplicate claim ${op.claim.id}`);
    doc.claims.push(op.claim);doc.context.claimIds.push(op.claim.id);return;
  }
  if(op.type==='path.add'){
    if(doc.paths.some(item=>item.id===op.path.id))throw Error(`duplicate path ${op.path.id}`);
    doc.paths.push(op.path);doc.context.pathIds.push(op.path.id);return;
  }
  if(op.type==='view.add'){
    if(doc.views.some(item=>item.id===op.view.id))throw Error(`duplicate view ${op.view.id}`);
    doc.views.push(op.view);doc.context.viewIds.push(op.view.id);return;
  }
}

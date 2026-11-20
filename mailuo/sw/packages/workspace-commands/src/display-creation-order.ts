import {decodeWorkspaceV3,DISPLAY_CREATION_ORDER_KEY,type PortablePackV3} from '../../package-io/src/index.js';
import {inspectAuthoredDisplay,parseAuthoredDisplay,resolveAuthoredLayerNavigation,
  type AuthoredLayerNavigationInput,type AuthoredLayerNavigationResult} from '../../view-engine/src/index.js';
import type {AuthoredDisplayConfig,ViewDefinition} from '../../core-model/src/index.js';
import {sameValue} from './value-equality.js';

/** This ledger belongs to one authored view. It records order, not identity. */
export {DISPLAY_CREATION_ORDER_KEY};
const FORMAT='mailuo-node-display-creation-order';
type Entry={nodeDisplayId:string;order:number};
type Ledger={format:typeof FORMAT;version:1;entries:Entry[]};
export type DisplayCreationOrderIssue=
  |{kind:'unsupported-order'}
  |{kind:'display-missing';nodeDisplayId:string}
  |{kind:'duplicate-display';nodeDisplayId:string}
  |{kind:'duplicate-order';order:number;nodeDisplayIds:string[]};
export interface DisplayCreationOrderInspection {
  status:'absent'|'available'|'occupied';orders:Map<string,number>;issues:DisplayCreationOrderIssue[];
}
export interface DisplayCreationOrderOptions {mode:'single'|'unordered'|'auto';}
export class DisplayCreationOrderConflictError extends Error {
  constructor(viewId:string,nodeDisplayId:string){
    super(`view ${viewId}: creation order conflict for ${nodeDisplayId} must be resolved before removing another display`);
    this.name='DisplayCreationOrderConflictError';
  }
}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const own=(v:object,key:string)=>Object.hasOwn(v,key);
const exact=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).every(key=>keys.includes(key));
const data=(config:AuthoredDisplayConfig)=>config as unknown as Record<string,unknown>;

function parseLedger(value:unknown):Ledger|undefined{
  if(!object(value)||!exact(value,['format','version','entries'])||value.format!==FORMAT||value.version!==1||!Array.isArray(value.entries))return;
  const entries:Entry[]=[];
  for(const item of value.entries){
    if(!object(item)||!exact(item,['nodeDisplayId','order'])||!text(item.nodeDisplayId)||
      !Number.isSafeInteger(item.order)||Number(item.order)<0||Object.is(item.order,-0))return;
    entries.push({nodeDisplayId:item.nodeDisplayId,order:Number(item.order)});
  }
  return {format:FORMAT,version:1,entries};
}

/** Recognize only the complete versioned ledger shape, without inferring trust. */
export function isRecognizedDisplayCreationOrder(value:unknown):boolean{return parseLedger(value)!==undefined;}

/**
 * Only live displays with unambiguous recorded values enter the returned map.
 * Old displays, unordered batches and any conflicting records remain unknown.
 */
export function readDisplayCreationOrder(config:AuthoredDisplayConfig):DisplayCreationOrderInspection{
  const value=data(config),orders=new Map<string,number>(),issues:DisplayCreationOrderIssue[]=[];
  if(!own(value,DISPLAY_CREATION_ORDER_KEY))return {status:'absent',orders,issues};
  const ledger=parseLedger(value[DISPLAY_CREATION_ORDER_KEY]);
  if(!ledger)return {status:'occupied',orders,issues:[{kind:'unsupported-order'}]};
  const live=new Set(config.nodeDisplays.map(node=>node.id)),byId=new Map<string,Entry[]>(),byOrder=new Map<number,Set<string>>();
  for(const entry of ledger.entries){
    if(!live.has(entry.nodeDisplayId))issues.push({kind:'display-missing',nodeDisplayId:entry.nodeDisplayId});
    const ids=byId.get(entry.nodeDisplayId)??[];ids.push(entry);byId.set(entry.nodeDisplayId,ids);
    const sameOrder=byOrder.get(entry.order)??new Set<string>();sameOrder.add(entry.nodeDisplayId);byOrder.set(entry.order,sameOrder);
  }
  for(const [id,entries] of byId)if(entries.length>1)issues.push({kind:'duplicate-display',nodeDisplayId:id});
  for(const [order,ids] of byOrder)if(ids.size>1)issues.push({kind:'duplicate-order',order,nodeDisplayIds:[...ids]});
  for(const [id,entries] of byId){
    const entry=entries[0]!;
    if(live.has(id)&&entries.length===1&&byOrder.get(entry.order)?.size===1)orders.set(id,entry.order);
  }
  return {status:'available',orders,issues};
}

/** Resolve candidates from the view's recorded order, never from caller-supplied rankings. */
export function resolveLayerNavigationWithCreationOrder(input:Omit<AuthoredLayerNavigationInput,'creationOrder'>):AuthoredLayerNavigationResult{
  const inspected=readDisplayCreationOrder(input.config);
  return resolveAuthoredLayerNavigation({...input,creationOrder:inspected.orders});
}

/** Reject JavaScript values that serialization would discard or rewrite. */
function requireJson(value:unknown,path:string,seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(!value||typeof value!=='object'||seen.has(value))throw Error(`${path} is not a preservable JSON value`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(Array.isArray(value)&&key==='length')continue;
    if(!descriptor.enumerable||!own(descriptor,'value'))throw Error(`${path} contains a non-data property`);
  }
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} has an unsupported array property`);
    for(let i=0;i<value.length;i++){if(!own(value,String(i)))throw Error(`${path} has an array hole`);requireJson(value[i],`${path}[${i}]`,seen);}
  }else for(const [key,item] of Object.entries(value))requireJson(item,`${path}.${key}`,seen);
  seen.delete(value);
}

type ViewChange={viewId:string;before?:AuthoredDisplayConfig;after:AuthoredDisplayConfig;added:string[];removed:string[]};
function authored(view:ViewDefinition|undefined):ReturnType<typeof inspectAuthoredDisplay>|undefined{
  return view?inspectAuthoredDisplay(view):undefined;
}

function describeChange(viewId:string,before:AuthoredDisplayConfig|undefined,after:AuthoredDisplayConfig):ViewChange{
  const oldData=before?data(before):{},newData=data(after);
  if(own(oldData,DISPLAY_CREATION_ORDER_KEY)!==own(newData,DISPLAY_CREATION_ORDER_KEY)||
    !sameValue(oldData[DISPLAY_CREATION_ORDER_KEY],newData[DISPLAY_CREATION_ORDER_KEY]))
    throw Error(`view ${viewId} creation order was changed outside the allocator`);
  const oldNodes=new Map((before?.nodeDisplays??[]).map(node=>[node.id,node]));
  const newNodes=new Map(after.nodeDisplays.map(node=>[node.id,node]));
  for(const [id,node] of oldNodes){const item=newNodes.get(id);if(item&&item.entityId!==node.entityId)throw Error(`node display ${id} changed entity identity`);}
  return {viewId,before,after,added:[...newNodes.keys()].filter(id=>!oldNodes.has(id)),
    removed:[...oldNodes.keys()].filter(id=>!newNodes.has(id))};
}

function applyChange(change:ViewChange,assign:boolean):AuthoredDisplayConfig{
  const output=structuredClone(change.after),values=data(output),old=change.before?data(change.before):{};
  const hasLedger=own(old,DISPLAY_CREATION_ORDER_KEY),ledger=hasLedger?parseLedger(old[DISPLAY_CREATION_ORDER_KEY]):undefined;
  if(hasLedger&&!ledger&&(change.added.length||change.removed.length))throw Error(`view ${change.viewId} creation order is occupied or unsupported`);
  if(ledger){
    for(const id of change.added)if(ledger.entries.some(entry=>entry.nodeDisplayId===id))throw Error(`node display ${id} conflicts with a reserved order record`);
    ledger.entries=ledger.entries.filter(entry=>!change.removed.includes(entry.nodeDisplayId));
    values[DISPLAY_CREATION_ORDER_KEY]=ledger;
    if(change.removed.length&&change.before){
      const previouslyTrusted=readDisplayCreationOrder(change.before).orders;
      const stillLive=new Set(change.before.nodeDisplays.map(node=>node.id));
      for(const id of readDisplayCreationOrder(output).orders.keys())
        if(stillLive.has(id)&&!previouslyTrusted.has(id))throw new DisplayCreationOrderConflictError(change.viewId,id);
    }
  }
  if(assign&&change.added.length){
    const current=ledger??{format:FORMAT,version:1,entries:[]};
    const max=current.entries.reduce((value,entry)=>Math.max(value,entry.order),-1);
    if(!Number.isSafeInteger(max+1))throw Error('creation order limit reached');
    current.entries.push({nodeDisplayId:change.added[0]!,order:max+1});
    values[DISPLAY_CREATION_ORDER_KEY]=current;
  }else if(ledger)values[DISPLAY_CREATION_ORDER_KEY]=ledger;
  return output;
}

/** Pure view-level preparation for an already validated V3 authoring transaction. */
export function prepareAuthoredDisplayCreationOrder(before:AuthoredDisplayConfig|undefined,candidate:AuthoredDisplayConfig,
  options:DisplayCreationOrderOptions):AuthoredDisplayConfig{
  if(before!==undefined)requireJson(before,'authored display');
  requireJson(candidate,'candidate display');requireJson(options,'options');
  if(!options||!['single','unordered','auto'].includes(options.mode)||Object.keys(options).some(key=>key!=='mode'))throw Error('invalid creation order mode');
  const old=before===undefined?undefined:parseAuthoredDisplay(before),next=parseAuthoredDisplay(candidate);
  if(before!==undefined&&!old||!next)throw Error('unsupported authored display');
  const change=describeChange('current',old,next),assign=options.mode==='single'||options.mode==='auto'&&change.added.length===1;
  if(options.mode==='single'&&change.added.length!==1)throw Error('single creation requires exactly one new display');
  return applyChange(change,assign);
}

/**
 * Attach order to a candidate produced by an existing workspace command.
 * Both inputs stay unchanged. The caller must publish this candidate with the
 * graph/view operation under the same workspace revision CAS and history step.
 */
export async function prepareWorkspaceDisplayCreationOrder(before:unknown,candidate:unknown,options:DisplayCreationOrderOptions):Promise<PortablePackV3>{
  requireJson(before,'workspace');requireJson(candidate,'candidate');requireJson(options,'options');
  if(!options||!['single','unordered','auto'].includes(options.mode)||Object.keys(options).some(key=>key!=='mode'))throw Error('invalid creation order mode');
  const capturedBefore=structuredClone(before),capturedCandidate=structuredClone(candidate),capturedOptions=structuredClone(options);
  const prior=await decodeWorkspaceV3(JSON.stringify(capturedBefore)),next=await decodeWorkspaceV3(JSON.stringify(capturedCandidate));
  if(prior.raw.id!==next.raw.id)throw Error('workspace identity changed');
  const changes:ViewChange[]=[],beforeViews=new Map(prior.views.map(view=>[view.id,view]));
  for(const view of next.views){
    const oldView=beforeViews.get(view.id),previous=authored(oldView),current=authored(view);
    if(previous?.status==='occupied'||current?.status==='occupied'){
      if(!sameValue(oldView?.authoredDisplay,view.authoredDisplay))throw Error(`view ${view.id} has an unsupported authored display`);
      continue;
    }
    if(current?.status!=='authored'){
      if(previous?.status==='authored')throw Error(`view ${view.id} removed its authored display`);
      continue;
    }
    changes.push(describeChange(view.id,previous?.status==='authored'?previous.config:undefined,current.config));
  }
  const addedCount=changes.reduce((count,item)=>count+item.added.length,0);
  if(options.mode==='single'&&addedCount!==1)throw Error('single creation requires exactly one new display');
  const assign=options.mode==='single'||options.mode==='auto'&&addedCount===1;
  const result=structuredClone(next.raw);
  for(const change of changes){
    const output=applyChange(change,assign);
    const target=result.views.find(view=>view.id===change.viewId);
    if(!target)throw Error(`view ${change.viewId} became unavailable`);
    target.authoredDisplay=output;
  }
  const checked=(await decodeWorkspaceV3(JSON.stringify(result))).raw;
  requireJson(before,'workspace');requireJson(candidate,'candidate');requireJson(options,'options');
  if(!sameValue(before,capturedBefore)||!sameValue(candidate,capturedCandidate)||!sameValue(options,capturedOptions))
    throw Error('workspace or candidate changed during creation order preparation');
  return checked;
}

/**
 * Finalize a V3 transaction. Only an explicit authoring transaction may use
 * `single`; ordinary view edits must leave the incoming ledger unchanged.
 */
export async function finalizeWorkspaceDisplayCreationOrder(before:unknown,candidate:unknown,mode:'single'|'unordered'='unordered'):Promise<PortablePackV3>{
  requireJson(before,'workspace');requireJson(candidate,'candidate');
  const capturedBefore=structuredClone(before),capturedCandidate=structuredClone(candidate);
  const prior=await decodeWorkspaceV3(JSON.stringify(capturedBefore)),next=await decodeWorkspaceV3(JSON.stringify(capturedCandidate));
  const normalized=structuredClone(next.raw),previousViews=new Map(prior.raw.views.map(view=>[view.id,view]));
  const valueOf=(view:ViewDefinition|undefined)=>{
    const config=view?.authoredDisplay;
    return object(config)&&own(config,DISPLAY_CREATION_ORDER_KEY)
      ?{present:true,value:config[DISPLAY_CREATION_ORDER_KEY]}:{present:false};
  };
  for(const view of normalized.views){
    const config=view.authoredDisplay;
    if(!object(config))continue;
    const previous=valueOf(previousViews.get(view.id));
    if(previous.present)config[DISPLAY_CREATION_ORDER_KEY]=structuredClone(previous.value);
    else delete config[DISPLAY_CREATION_ORDER_KEY];
  }
  const result=await prepareWorkspaceDisplayCreationOrder(prior.raw,normalized,{mode});
  const expectedViews=new Map(result.views.map(view=>[view.id,view]));
  for(const view of next.raw.views){
    const actual=valueOf(view),old=valueOf(previousViews.get(view.id)),expected=valueOf(expectedViews.get(view.id));
    if(mode==='single'?!sameValue(actual,expected):!sameValue(actual,old))
      throw Error(`view ${view.id} creation order requires an explicit creation transaction`);
  }
  requireJson(before,'workspace');requireJson(candidate,'candidate');
  if(!sameValue(before,capturedBefore)||!sameValue(candidate,capturedCandidate))throw Error('workspace or candidate changed during creation order preparation');
  return result;
}

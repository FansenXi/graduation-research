/** Identity of an author-visible input, scoped to the actual opened project. */
export interface LiveInputTarget {
  readonly session:string;
  readonly kind:'record'|'relation'|'source'|'layer'|'position'|'batch-field'|'batch-position'|'context'|'canvas'|'style'|'context-pin';
  readonly path:readonly unknown[];
}

export interface LiveInputReceipt<T=unknown> {
  readonly sequence:number;
  readonly target:LiveInputTarget;
  readonly groupId:string;
  readonly value:T;
  readonly previous?:T;
}

export type LiveInputState='composing'|'queued'|'failed'|'unknown';
interface Entry {receipt:LiveInputReceipt;state:LiveInputState;}
interface Group {bindings?:Map<Map<string,unknown>,Set<string>>;targetKey:string;baseline?:unknown;hasBaseline:boolean;closed:boolean;committed:boolean;historyId:string;}
export class LiveInputValidationError extends Error {constructor(message:string){super(message);this.name='LiveInputValidationError';}}
interface ScheduledInput {
  key:string;
  replaceable?:boolean;
  follows?:number;
  failure?:string;
  receipt:LiveInputReceipt;execute:()=>Promise<void>;onError?:(error:unknown)=>void;state:'ready'|'running'|'failed'|'invalid'|'unknown';waiters:{resolve:()=>void;reject:(error:unknown)=>void}[];}

/** Field identities use stable element IDs when the document contains keyed arrays. */
export function changedInputPaths(before:unknown,after:unknown,equal:(a:unknown,b:unknown)=>boolean):string[]{
  const paths:string[]=[];
  const walk=(a:unknown,b:unknown,path:string)=>{
    if(equal(a,b))return;
    if(Array.isArray(a)&&Array.isArray(b)){
      const keyed=(items:unknown[])=>items.every(item=>item&&typeof item==='object'&&!Array.isArray(item)&&typeof (item as {id?:unknown}).id==='string')&&new Set(items.map(item=>(item as {id:string}).id)).size===items.length;
      if(keyed(a)&&keyed(b)){const left=new Map(a.map(item=>[(item as {id:string}).id,item])),right=new Map(b.map(item=>[(item as {id:string}).id,item]));
        if(!equal([...left.keys()],[...right.keys()]))paths.push(JSON.stringify([path,'order']));
        for(const id of [...new Set([...left.keys(),...right.keys()])].sort())walk(left.get(id),right.get(id),JSON.stringify([path,'id',id]));return;}
    }
    if(a&&b&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b)){
      const left=a as Record<string,unknown>,right=b as Record<string,unknown>;
      for(const key of [...new Set([...Object.keys(left),...Object.keys(right)])].sort())walk(left[key],right[key],JSON.stringify([path,key]));
    }else paths.push(path);
  };
  walk(before,after,'');return paths;
}

/** Merge a field-scoped input onto a newer document without overwriting other fields. */
export function mergeLiveInput(base:unknown,desired:unknown,current:unknown,equal:(a:unknown,b:unknown)=>boolean):unknown{
  if(equal(base,desired))return structuredClone(current);
  if(equal(base,current)||equal(desired,current))return structuredClone(desired);
  if(Array.isArray(base)&&Array.isArray(desired)&&Array.isArray(current)){
    const ids=(items:unknown[])=>items.every(item=>item&&typeof item==='object'&&!Array.isArray(item)&&typeof (item as {id?:unknown}).id==='string')?items.map(item=>(item as {id:string}).id):undefined;
    const a=ids(base),b=ids(desired),c=ids(current);
    if(a&&b&&c&&new Set(a).size===a.length&&equal(a,b)&&equal(a,c))return base.map((item,index)=>mergeLiveInput(item,desired[index],current[index],equal));
    throw Error('专题结构已变化，请保留输入并检查冲突。');
  }
  if(base&&desired&&current&&typeof base==='object'&&typeof desired==='object'&&typeof current==='object'&&!Array.isArray(base)&&!Array.isArray(desired)&&!Array.isArray(current)){
    const a=base as Record<string,unknown>,b=desired as Record<string,unknown>,c=current as Record<string,unknown>,result:Record<string,unknown>={};
    for(const key of new Set([...Object.keys(a),...Object.keys(b),...Object.keys(c)])){const value=mergeLiveInput(a[key],b[key],c[key],equal);if(value!==undefined)Object.defineProperty(result,key,{value,enumerable:true,configurable:true,writable:true});}
    return result;
  }
  throw Error('专题字段已被修改，请保留输入并检查冲突。');
}

/**
 * Tracks accepted input independently of asynchronous project publications.
 * ProjectService remains responsible for request identity, receipts and writes.
 */
export class LiveInputCoordinator {
  #sequence=0;
  #latest=new Map<string,Entry>();
  #earlier=new Map<number,Entry>();
  #groups=new Map<string,Group>();
  #outstanding=new Map<number,string>();
  #scheduled=new Map<number,ScheduledInput>();
  #suspended=new Map<string,unknown>();
  #pumping=false;
  #idle:Promise<void>=Promise.resolve();
  static key(target:LiveInputTarget):string{return JSON.stringify([target.session,target.kind,target.path]);}

  /**
   * Absolute field values from one focus may supersede the adjacent, unstarted
   * value. Never compact mutations, retries, composition or a focus boundary.
   * Superseded callers finish locally. Only the surviving job confirms a write.
   */
  scheduleLatest(receipt:LiveInputReceipt,execute:()=>Promise<void>,onError?:(error:unknown)=>void):Promise<void>{
    const previous=this.#scheduled.get(receipt.sequence-1);
    const key=LiveInputCoordinator.key(receipt.target);
    const latest=this.#latest.get(key);
    const replaceable=receipt.sequence===this.#sequence&&receipt.previous===undefined&&
      latest?.receipt===receipt&&latest.state==='queued'&&!this.#groups.get(receipt.groupId)?.closed&&
      !this.#suspended.has(receipt.target.session)&&!this.#scheduled.has(receipt.sequence);
    const adjacent=replaceable&&previous?.replaceable&&previous.receipt.groupId===receipt.groupId&&previous.key===key;
    const follows=adjacent?(previous.state==='running'?previous.receipt.sequence:previous.follows):undefined;
    if(adjacent&&previous.state==='ready'){
      this.#scheduled.delete(previous.receipt.sequence);
      this.settle(previous.receipt,'applied');
      for(const waiter of previous.waiters.splice(0))waiter.resolve();
    }
    const completion=this.schedule(receipt,execute,onError);
    const job=this.#scheduled.get(receipt.sequence);
    if(replaceable&&job&&(job.state==='ready'||job.state==='running')){
      job.replaceable=true;job.follows=follows;
    }
    return completion;
  }

  /** Execute accepted, valid intents in sequence. An uncertain publication pauses its session. */
  schedule(receipt:LiveInputReceipt,execute:()=>Promise<void>,onError?:(error:unknown)=>void):Promise<void>{
    let job=this.#scheduled.get(receipt.sequence);
    if(!job){
      const key=LiveInputCoordinator.key(receipt.target);
      for(const old of this.#scheduled.values()){
        if(old.key!==key)continue;
        if(old.state==='invalid')this.discardReceipt(old.receipt);
        else if(old.state==='failed'&&old.receipt.groupId===receipt.groupId)this.#removeScheduled(old.receipt.sequence);
      }
      job={key,receipt,execute,onError,state:'ready',waiters:[]};
      this.#scheduled.set(receipt.sequence,job);
    }else if(job.state==='failed'){
      job.execute=execute;job.onError=onError;job.state='ready';
    }
    const paused=this.#suspended.get(receipt.target.session);
    if(paused)return Promise.reject(paused);
    const blocker=this.#blockedBy(job);
    if(blocker)return Promise.reject(this.#earlierError(blocker));
    const result=new Promise<void>((resolve,reject)=>job.waiters.push({resolve,reject}));
    this.#startPump();return result;
  }
  #blockedBy(job:ScheduledInput){
    for(const old of this.#scheduled.values()){
      if(old.state==='failed'&&old.receipt.sequence<job.receipt.sequence&&old.key===job.key)return old;
    }
  }
  #earlierError(job:ScheduledInput){
    return Error('请先处理同一字段较早的输入。'+(job.failure??''));
  }
  #nextReady(){
    let next:ScheduledInput|undefined;
    for(const item of this.#scheduled.values()){
      if(item.state!=='ready'||this.#suspended.has(item.receipt.target.session))continue;
      if((!next||item.receipt.sequence<next.receipt.sequence)&&!this.#blockedBy(item))next=item;
    }
    return next;
  }
  #reject(job:ScheduledInput,error:unknown){
    job.replaceable=false;
    try{job.onError?.(error);}catch{/* A notification cannot change the publication result. */}
    for(const waiter of job.waiters.splice(0))waiter.reject(error);
  }
  #fail(job:ScheduledInput,error:unknown){
    if(error instanceof Error&&error.name==='ProjectEditOutcomeError'){
      job.state=(error as Error&{originating?:boolean}).originating===false?'ready':'unknown';
      this.#suspended.set(job.receipt.target.session,error);
      this.#reject(job,error);
      for(const later of this.#scheduled.values())if(later.receipt.target.session===job.receipt.target.session)
        for(const waiter of later.waiters.splice(0))waiter.reject(error);
      return;
    }
    if(error instanceof LiveInputValidationError){
      // A transient empty/invalid value has not been sent. A later correction
      // can run normally, so its caller must not observe a spurious rejection.
      job.state='invalid';this.#reject(job,error);return;
    }
    job.state='failed';
    job.failure=error instanceof Error?error.message:undefined;
    this.#reject(job,error);
    for(const later of this.#scheduled.values()){
      if(later.state!=='ready'||later.receipt.sequence<=job.receipt.sequence||later.key!==job.key)continue;
      if(later.follows===job.receipt.sequence){
        // Only the surviving absolute value from this uninterrupted focus
        // can be retried. Do not replay an obsolete prefix automatically.
        this.#scheduled.delete(job.receipt.sequence);
        later.state='failed';later.failure=job.failure;
        this.#reject(later,error);
      }else{
        for(const waiter of later.waiters.splice(0))waiter.reject(this.#earlierError(job));
      }
    }
  }
  #startPump():void{
    if(this.#pumping)return;
    this.#pumping=true;
    this.#idle=(async()=>{
      try{
        for(let job=this.#nextReady();job;job=this.#nextReady()){
          job.state='running';
          try{
            await job.execute();
            this.#scheduled.delete(job.receipt.sequence);
            for(const old of this.#scheduled.values()){
              if(old.state==='invalid'&&old.receipt.sequence<job.receipt.sequence&&old.key===job.key)this.discardReceipt(old.receipt);
            }
            for(const waiter of job.waiters.splice(0))waiter.resolve();
          }catch(error){this.#fail(job,error);}
        }
      }finally{this.#pumping=false;}
    })();
  }
  /** A newer keystroke may share the focus, but cannot take ownership of an in-flight publication. */
  isPublishing(receipt:LiveInputReceipt):boolean{
    const job=this.#scheduled.get(receipt.sequence);
    if(job?.receipt!==receipt||job.state!=='running')return false;
    // Retries and resumed publications can have settled their original waiters.
    return this.#outstanding.has(receipt.sequence)||this.latest(receipt.target)===receipt||this.#earlier.get(receipt.sequence)?.receipt===receipt;
  }
  /** Recovery controls belong to inputs that cannot advance on their own.
   * Pending inputs still guard against navigation and stale writes. */
  advancing(receipt:LiveInputReceipt,composing=false):boolean{
    if(composing){
      const entry=this.#latest.get(LiveInputCoordinator.key(receipt.target));
      if(entry?.receipt===receipt&&entry.state==='composing'&&!this.#groups.get(receipt.groupId)?.closed)return true;
    }
    const job=this.#scheduled.get(receipt.sequence);
    if(!job||job.receipt!==receipt||this.#suspended.has(receipt.target.session))return false;
    if(job.state==='running')return true;
    if(job.state!=='ready')return false;
    return !this.#blockedBy(job);
  }
  async idle():Promise<void>{await this.#idle;}
  hasUnprocessed(session:string):boolean{return [...this.#scheduled.values()].some(job=>job.receipt.target.session===session&&job.state!=='failed'&&job.state!=='invalid');}
  uncertain(session:string):LiveInputReceipt|undefined{return [...this.#scheduled.values()].find(job=>job.receipt.target.session===session&&job.state==='unknown')?.receipt;}
  /** A trusted receipt settles only its own request; unpublished superseded values need no replay. */
  resume(session:string,original:LiveInputReceipt|undefined,outcome:'committed'|'not-committed'):void{
    const uncertain=original??this.uncertain(session);
    if(uncertain){const job=this.#scheduled.get(uncertain.sequence);if(job?.state==='unknown'){
      const superseded=this.pending(session).some(item=>item.groupId===uncertain.groupId&&item.sequence>uncertain.sequence);
      if(outcome==='committed'||superseded)this.#scheduled.delete(uncertain.sequence);else job.state='ready';
    }}
    this.#suspended.delete(session);this.#startPump();
  }

  accept<T>(target:LiveInputTarget,groupId:string,value:T,composing=false,previous?:T):LiveInputReceipt<T>{
    const key=LiveInputCoordinator.key(target),group=this.#groups.get(groupId);
    if(group&&(group.closed||group.targetKey!==key))throw Error('输入焦点与编辑目标不一致');
    if(!group)this.#groups.set(groupId,{targetKey:key,hasBaseline:false,closed:false,committed:false,historyId:groupId});
    const earlier=this.#latest.get(key);if(earlier&&earlier.receipt.groupId!==groupId){
      if(earlier.state==='failed'&&!this.#scheduled.has(earlier.receipt.sequence))this.#outstanding.delete(earlier.receipt.sequence);else this.#earlier.set(earlier.receipt.sequence,earlier);
    }else if(earlier&&(earlier.state==='composing'||earlier.state==='failed'&&!this.#scheduled.has(earlier.receipt.sequence)))this.#outstanding.delete(earlier.receipt.sequence);
    const receipt={sequence:++this.#sequence,target:structuredClone(target),groupId,value:structuredClone(value),...(previous===undefined?{}:{previous:structuredClone(previous)})};
    this.#latest.set(key,{receipt,state:composing?'composing':'queued'});this.#outstanding.set(receipt.sequence,groupId);if(earlier&&earlier.receipt.groupId!==groupId)this.#collect(earlier.receipt.groupId);return receipt;
  }
  /** Initial acceptance only needs to retain the first value for this focus. */
  rememberBaseline(receipt:LiveInputReceipt,baseline:unknown):void{
    const group=this.#groups.get(receipt.groupId);
    if(!group||group.targetKey!==LiveInputCoordinator.key(receipt.target))throw Error('输入焦点已失效');
    if(!group.hasBaseline){group.baseline=structuredClone(baseline);group.hasBaseline=true;}
  }
  captureBaseline(receipt:LiveInputReceipt,baseline:unknown):unknown{
    this.rememberBaseline(receipt,baseline);
    return structuredClone(this.#groups.get(receipt.groupId)!.baseline);
  }
  /** Bind auxiliary panel state to the same focus as its input and recovery receipts. */
  bindFocus<T>(groupId:string,store:Map<string,T>,key:string,value:T):void{
    const group=this.#groups.get(groupId);
    if(!group)return;
    const bindings=group.bindings??=new Map();
    let keys=bindings.get(store);
    if(!keys){keys=new Set();bindings.set(store,keys);}
    keys.add(key);
    store.set(key,value);
  }
  #collect(groupId:string):void{
    const group=this.#groups.get(groupId);
    if(!group?.closed||[...this.#outstanding.values()].includes(groupId)||
        [...this.#latest.values(),...this.#earlier.values()].some(item=>item.receipt.groupId===groupId))return;
    for(const [store,keys] of group.bindings??[])for(const key of keys)store.delete(key);
    this.#groups.delete(groupId);
  }
  close(groupId:string):void{const group=this.#groups.get(groupId);if(group)group.closed=true;this.#collect(groupId);}
  group(groupId:string):Readonly<{committed:boolean;historyId:string}>|undefined{return this.#groups.get(groupId);}
  markCommitted(groupId:string,committed:boolean):void{const group=this.#groups.get(groupId);if(group)group.committed=committed;}
  rebase(groupId:string):void{const group=this.#groups.get(groupId);if(group){group.hasBaseline=false;group.baseline=undefined;group.committed=false;group.historyId=crypto.randomUUID();}}
  recoverHistory(historyId:string,canContinue:boolean):void{for(const [id,group] of this.#groups)if(group.historyId===historyId){if(canContinue)group.committed=true;else this.rebase(id);return;}}
  latest<T>(target:LiveInputTarget):LiveInputReceipt<T>|undefined{return this.#latest.get(LiveInputCoordinator.key(target))?.receipt as LiveInputReceipt<T>|undefined;}
  state(target:LiveInputTarget):LiveInputState|undefined{return this.#latest.get(LiveInputCoordinator.key(target))?.state;}
  settle(receipt:LiveInputReceipt,result:'applied'|'failed'|'unknown'):boolean{
    const key=LiveInputCoordinator.key(receipt.target),entry=this.#latest.get(key);
    this.#outstanding.delete(receipt.sequence);
    if(!entry||entry.receipt.sequence!==receipt.sequence){const old=this.#earlier.get(receipt.sequence);if(old){if(result==='applied')this.#earlier.delete(receipt.sequence);else old.state=result;}this.#collect(receipt.groupId);return false;}
    if(result==='applied')this.#latest.delete(key);else entry.state=result;
    this.#collect(receipt.groupId);
    return true;
  }
  retry(receipt:LiveInputReceipt):boolean{const latest=this.#latest.get(LiveInputCoordinator.key(receipt.target)),entry=latest?.receipt.sequence===receipt.sequence?latest:this.#earlier.get(receipt.sequence);if(!entry)return false;entry.state='queued';this.#outstanding.set(receipt.sequence,receipt.groupId);return true;}
  #removeScheduled(sequence:number):void{const job=this.#scheduled.get(sequence);if(!job||job.state==='running'||job.state==='unknown')return;this.#scheduled.delete(sequence);for(const waiter of job.waiters.splice(0))waiter.reject(Error('输入已明确放弃。'));}
  canRetryScheduled(receipt:LiveInputReceipt):boolean{return this.#scheduled.get(receipt.sequence)?.state==='failed'&&!this.#suspended.has(receipt.target.session);}
  hasValidScheduled(receipt:LiveInputReceipt):boolean{const job=this.#scheduled.get(receipt.sequence);return !!job&&job.state!=='invalid';}
  retryScheduled(receipt:LiveInputReceipt):boolean{const job=this.#scheduled.get(receipt.sequence);if(!job||job.state!=='failed'||this.#suspended.has(receipt.target.session))return false;job.state='ready';this.#startPump();return true;}
  discardReceipt(receipt:LiveInputReceipt):void{const key=LiveInputCoordinator.key(receipt.target),latest=this.#latest.get(key);if(latest?.receipt.sequence===receipt.sequence){this.#latest.delete(key);const earlier=[...this.#earlier.values()].filter(item=>LiveInputCoordinator.key(item.receipt.target)===key).sort((a,b)=>b.receipt.sequence-a.receipt.sequence)[0];if(earlier){this.#earlier.delete(earlier.receipt.sequence);this.#latest.set(key,earlier);}}else this.#earlier.delete(receipt.sequence);this.#outstanding.delete(receipt.sequence);this.#removeScheduled(receipt.sequence);this.#collect(receipt.groupId);this.#startPump();}
  canDiscardUnpublishedEarlier(receipt:LiveInputReceipt):boolean{const key=LiveInputCoordinator.key(receipt.target),earlier=[...this.#scheduled.values()].filter(job=>job.receipt.sequence<receipt.sequence&&LiveInputCoordinator.key(job.receipt.target)===key);return earlier.length>0&&earlier.every(job=>job.receipt.groupId===receipt.groupId&&(job.state==='ready'||job.state==='failed'));}
  discardEarlier(receipt:LiveInputReceipt):void{const key=LiveInputCoordinator.key(receipt.target);for(const [sequence,entry] of this.#earlier){if(sequence<receipt.sequence&&entry.receipt.groupId===receipt.groupId&&LiveInputCoordinator.key(entry.receipt.target)===key){this.#earlier.delete(sequence);this.#outstanding.delete(sequence);this.#removeScheduled(sequence);this.#collect(entry.receipt.groupId);}}for(const job of this.#scheduled.values())if(job.receipt.sequence<receipt.sequence&&job.receipt.groupId===receipt.groupId&&LiveInputCoordinator.key(job.receipt.target)===key){this.#outstanding.delete(job.receipt.sequence);this.#removeScheduled(job.receipt.sequence);}}
  discard(target:LiveInputTarget):void{const key=LiveInputCoordinator.key(target),entries=[...this.#earlier.values(),...this.#latest.values()].filter(item=>LiveInputCoordinator.key(item.receipt.target)===key);this.#latest.delete(key);for(const entry of entries){this.#earlier.delete(entry.receipt.sequence);this.#outstanding.delete(entry.receipt.sequence);this.#removeScheduled(entry.receipt.sequence);this.#collect(entry.receipt.groupId);}}
  entries(kind:LiveInputTarget['kind']):readonly Readonly<Entry>[]{return [...this.#earlier.values(),...this.#latest.values()].filter(item=>item.receipt.target.kind===kind).sort((a,b)=>a.receipt.sequence-b.receipt.sequence);}
  pending(session:string):readonly LiveInputReceipt[]{return [...this.#earlier.values(),...this.#latest.values()].map(entry=>entry.receipt).filter(item=>item.target.session===session).sort((a,b)=>a.sequence-b.sequence);}
  all(kind:LiveInputTarget['kind']):readonly LiveInputReceipt[]{return this.entries(kind).map(entry=>entry.receipt);}
}

/** Compatibility with the panels' existing [session, object, field] identities. */
export class EntityInputChannel {
  private readonly inputs:LiveInputCoordinator;
  private readonly kind:LiveInputTarget['kind'];
  constructor(inputs:LiveInputCoordinator,kind:LiveInputTarget['kind']){this.inputs=inputs;this.kind=kind;}
  private target(key:string):LiveInputTarget{const [session,...path]=JSON.parse(key) as [string,...unknown[]];return {session,kind:this.kind,path};}
  accept(key:string,groupId:string,value:string,composing=false,previous?:string){const target=this.target(key),earlier=this.inputs.latest<string>(target);return this.inputs.accept(target,groupId,value,composing,previous??(earlier&&earlier.groupId!==groupId&&this.inputs.hasValidScheduled(earlier)?earlier.value:undefined));}
  get(key:string):string|undefined{return this.inputs.latest<string>(this.target(key))?.value;}
  receipt(key:string):LiveInputReceipt<string>|undefined{return this.inputs.latest<string>(this.target(key));}
  state(key:string):LiveInputState|undefined{return this.inputs.state(this.target(key));}
  captureBaseline(receipt:LiveInputReceipt,baseline:unknown):unknown{return this.inputs.captureBaseline(receipt,baseline);}
  markCommitted(groupId:string,committed:boolean):void{this.inputs.markCommitted(groupId,committed);}
  has(key:string):boolean{return this.inputs.latest(this.target(key))!==undefined;}
  delete(key:string):boolean{const target=this.target(key),had=this.inputs.latest(target)!==undefined;this.inputs.discard(target);return had;}
  keys():IterableIterator<string>{return new Set(this.inputs.all(this.kind).map(item=>JSON.stringify([item.target.session,...item.target.path])))[Symbol.iterator]();}
  entries():readonly Readonly<Entry>[]{return this.inputs.entries(this.kind);}
  settle(receipt:LiveInputReceipt,result:'applied'|'failed'|'unknown'):boolean{return this.inputs.settle(receipt,result);}
  retry(receipt:LiveInputReceipt):boolean{return this.inputs.retry(receipt);}
  close(groupId:string):void{this.inputs.close(groupId);}
}

/** A coordinate editor shares a display but keeps independent X and Y focus identities. */
export class PositionInputChannel {
  private readonly channel:EntityInputChannel;
  private readonly incomplete=new WeakSet<LiveInputReceipt<string>>();
  private readonly baselines=new WeakMap<LiveInputReceipt,unknown>();
  constructor(privateInputs:LiveInputCoordinator){this.channel=new EntityInputChannel(privateInputs,'position');}
  private axisKey(key:string,axis:'x'|'y'):string{return JSON.stringify([...(JSON.parse(key) as unknown[]),axis]);}
  accept(key:string,axis:'x'|'y',groupId:string,value:{x:string;y:string}){return this.channel.accept(this.axisKey(key,axis),groupId,JSON.stringify(value));}
  receipt(key:string,axis:'x'|'y'){return this.channel.receipt(this.axisKey(key,axis));}
  deleteAxis(key:string,axis:'x'|'y'):boolean{return this.channel.delete(this.axisKey(key,axis));}
  getAxis(key:string,axis:'x'|'y'):string|undefined{const item=this.receipt(key,axis);return item?(JSON.parse(item.value) as {x:string;y:string})[axis]:undefined;}
  captureBaseline(input:LiveInputReceipt,baseline:unknown){const captured=this.channel.captureBaseline(input,baseline);this.baselines.set(input,captured);return captured;}
  settleIncomplete(input:LiveInputReceipt<string>){
    const axis=input.target.path.at(-1),point=JSON.parse(input.value) as {x:string;y:string};
    if(axis==='x'||axis==='y'){const other=axis==='x'?'y':'x',own=point[axis],missing=point[other];if(typeof own==='string'&&own.trim()&&Number.isFinite(Number(own))&&typeof missing==='string'&&!missing.trim())this.incomplete.add(input);}
    return this.channel.settle(input,'failed');
  }
  preparePublish(input:LiveInputReceipt<string>){this.incomplete.delete(input);}
  includedIncomplete(input:LiveInputReceipt<string>,position:{x:number;y:number}|undefined):{axis:'x'|'y';value:number}|undefined{
    const axis=input.target.path.at(-1);if(input.target.kind!=='position'||axis!=='x'&&axis!=='y')return;
    const other=axis==='x'?'y':'x',key=JSON.stringify([input.target.session,...input.target.path.slice(0,-1)]),candidate=this.receipt(key,other);
    if(!candidate||candidate.sequence>=input.sequence||!this.incomplete.has(candidate)||this.channel.state(this.axisKey(key,other))!=='failed')return;
    const requested=JSON.parse(input.value) as {x:string;y:string},prior=JSON.parse(candidate.value) as {x:string;y:string},raw=prior[other];
    if(typeof raw!=='string'||!raw.trim()||!Number.isFinite(Number(raw))||typeof requested[other]!=='string'||!requested[other].trim()||!Number.isFinite(Number(requested[other]))||Number(requested[other])!==Number(raw))return;
    const baseline=this.baselines.get(candidate),actual=position?.[other],base=typeof baseline==='string'&&baseline.trim()?Number(baseline):undefined;
    if(actual!==base&&actual!==Number(raw))throw Error('坐标目标已被修改，请检查并处理尚未生效的输入。');
    return {axis:other,value:Number(raw)};
  }
  confirmIncluded(input:LiveInputReceipt<string>,position:{x:number;y:number}):boolean{
    const axis=input.target.path.at(-1);if(input.target.kind!=='position'||axis!=='x'&&axis!=='y')return false;
    const requested=JSON.parse(input.value) as {x:string;y:string},own=requested[axis];if(typeof own!=='string'||!own.trim()||!Number.isFinite(Number(own))||Number(own)!==position[axis])return false;
    const other=axis==='x'?'y':'x',key=JSON.stringify([input.target.session,...input.target.path.slice(0,-1)]),candidate=this.receipt(key,other);
    if(!candidate||candidate.sequence>=input.sequence||!this.incomplete.has(candidate)||this.channel.state(this.axisKey(key,other))!=='failed')return false;
    const point=JSON.parse(candidate.value) as {x:string;y:string},raw=point[other];
    if(typeof raw!=='string'||!raw.trim()||!Number.isFinite(Number(raw))||Number(raw)!==position[other])return false;
    this.incomplete.delete(candidate);return this.channel.settle(candidate,'applied');
  }
  settle(input:LiveInputReceipt,result:'applied'|'failed'|'unknown'){this.incomplete.delete(input as LiveInputReceipt<string>);return this.channel.settle(input,result);}
  close(groupId:string){this.channel.close(groupId);}
  get(key:string):{x:string;y:string}|undefined{const items=(['x','y'] as const).flatMap(axis=>{const item=this.receipt(key,axis);return item?[item]:[];}).sort((a,b)=>b.sequence-a.sequence);if(!items.length)return undefined;return JSON.parse(items[0]!.value) as {x:string;y:string};}
  has(key:string):boolean{return !!this.receipt(key,'x')||!!this.receipt(key,'y');}
  delete(key:string):boolean{const x=this.channel.delete(this.axisKey(key,'x')),y=this.channel.delete(this.axisKey(key,'y'));return x||y;}
  *keys():IterableIterator<string>{const seen=new Set<string>();for(const key of this.channel.keys()){const parts=JSON.parse(key) as unknown[];parts.pop();const parent=JSON.stringify(parts);if(!seen.has(parent)){seen.add(parent);yield parent;}}}
}

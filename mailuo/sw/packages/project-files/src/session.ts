/** Format-independent editing session. The supplied codec validates complete bytes. */
export interface ProjectFileTarget {
  /** Return null when the source has been removed. */
  read():Promise<Uint8Array|null>;
  /** Atomically publish a complete new file and fail if the target already exists. */
  createNew(bytes:Uint8Array):Promise<void|{warning?:string}>;
  /** Compare the exact current SHA-256 and atomically replace only on a match. */
  replaceIfUnchanged?(expectedSha256:string,bytes:Uint8Array):Promise<
    {status:'saved';warning?:string;backup?:string}|{status:'conflict';actual:string|null;backup?:string}
  >;
  /** Best effort: back up, stage and recheck; there remains a final race. */
  replaceWithChecks?(expectedSha256:string,bytes:Uint8Array):Promise<
    {status:'saved';warning?:string;backup:string}|{status:'conflict';actual:string|null;backup?:string}
  >;
}
export type ProjectBytesValidator=(bytes:Uint8Array)=>Promise<void>;
export interface ProjectSessionOptions {validate:ProjectBytesValidator;source?:ProjectFileTarget;}
export interface ProjectSessionState {bytes:Uint8Array;revision:number;dirty:boolean;sourceVersion:string;}
export type ProjectSaveResult=ProjectSessionState & {capability:'atomic-conditional'|'optimistic-check';backup?:string;warning?:string};
export class ProjectSourceChangedError extends Error{
  constructor(readonly expected:string,readonly actual:string|null,readonly backup?:string){
    super('source file changed; keep the draft and reopen, compare or save a copy');this.name='ProjectSourceChangedError';
  }
}
export class ProjectWriteError extends Error{
  readonly backup?:string;
  readonly outcome:'not-committed'|'unknown';
  constructor(message:string,options:{cause?:unknown;backup?:string;outcome:'not-committed'|'unknown'}){
    super(message,{cause:options.cause});this.name='ProjectWriteError';this.backup=options.backup;this.outcome=options.outcome;
  }
}
export type SourceStatus=
  | {status:'unbound'}
  | {status:'unchanged';expected:string;actual:string}
  | {status:'changed';expected:string;actual:string|null};
export interface ProjectDraftRecord {
  format:'mailuo-project-draft';version:1;revision:number;
  baselineBase64:string;baselineSha256:string;draftBase64:string;draftSha256:string;
}

const bytesCopy=(value:Uint8Array):Uint8Array=>{
  if(!(value instanceof Uint8Array))throw Error('project bytes must be a Uint8Array');
  return Uint8Array.from(value);
};
const sameBytes=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((byte,index)=>byte===b[index]);
async function sha256(value:Uint8Array):Promise<string>{
  const bytes=Uint8Array.from(value);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
function base64(value:Uint8Array):string{
  let text='';for(let i=0;i<value.length;i+=8192)text+=String.fromCharCode(...value.subarray(i,i+8192));
  return btoa(text);
}
function unbase64(value:unknown,label:string):Uint8Array{
  if(typeof value!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw Error(`invalid ${label} base64`);
  let text:string;try{text=atob(value);}catch{throw Error(`invalid ${label} base64`);}
  if(btoa(text)!==value)throw Error(`invalid ${label} base64`);
  return Uint8Array.from(text,char=>char.charCodeAt(0));
}
function checkVersion(value:unknown,label:string):asserts value is string{
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value))throw Error(`invalid ${label} checksum`);
}

/**
 * Mutable state stays in this object; public byte arrays are independent copies.
 * A successful save records the bytes actually written, even if a newer edit
 * was staged while the write was in flight.
 */
export class ProjectSession {
  private constructor(
    private baseline:Uint8Array,private draft:Uint8Array,private sourceVersion:string,
    private revision:number,private requiresSave:boolean,private readonly validate:ProjectBytesValidator,
    private source?:ProjectFileTarget,
  ){}
  private saving=false;

  static async open(bytes:Uint8Array,options:ProjectSessionOptions):Promise<ProjectSession>{
    if(typeof options?.validate!=='function')throw Error('a project byte validator is required');
    const initial=bytesCopy(bytes);await options.validate(bytesCopy(initial));
    return new ProjectSession(initial,bytesCopy(initial),await sha256(initial),0,!options.source,options.validate,options.source);
  }
  static async recover(record:ProjectDraftRecord,options:ProjectSessionOptions):Promise<ProjectSession>{
    if(typeof options?.validate!=='function')throw Error('a project byte validator is required');
    if(!record||typeof record!=='object'||record.format!=='mailuo-project-draft'||record.version!==1||
      !Number.isSafeInteger(record.revision)||record.revision<0)throw Error('unsupported project draft');
    for(const key of Object.keys(record))if(!['format','version','revision','baselineBase64','baselineSha256','draftBase64','draftSha256'].includes(key))
      throw Error(`unsupported project draft field: ${key}`);
    checkVersion(record.baselineSha256,'baseline');checkVersion(record.draftSha256,'draft');
    const baseline=unbase64(record.baselineBase64,'baseline'),draft=unbase64(record.draftBase64,'draft');
    if(await sha256(baseline)!==record.baselineSha256)throw Error('baseline checksum mismatch');
    if(await sha256(draft)!==record.draftSha256)throw Error('draft checksum mismatch');
    await options.validate(bytesCopy(baseline));await options.validate(bytesCopy(draft));
    return new ProjectSession(baseline,draft,record.baselineSha256,record.revision,true,options.validate,options.source);
  }
  read():ProjectSessionState{
    return {bytes:bytesCopy(this.draft),revision:this.revision,dirty:this.requiresSave||!sameBytes(this.baseline,this.draft),sourceVersion:this.sourceVersion};
  }
  async setDraft(bytes:Uint8Array,expectedRevision:number):Promise<ProjectSessionState>{
    if(expectedRevision!==this.revision)throw Error('draft revision changed');
    if(!Number.isSafeInteger(this.revision+1))throw Error('draft revision limit reached');
    const next=bytesCopy(bytes);await this.validate(bytesCopy(next));
    if(expectedRevision!==this.revision)throw Error('draft revision changed');
    this.draft=next;this.revision++;return this.read();
  }
  discard(expectedRevision:number):ProjectSessionState{
    if(expectedRevision!==this.revision)throw Error('draft revision changed');
    if(!Number.isSafeInteger(this.revision+1))throw Error('draft revision limit reached');
    this.draft=bytesCopy(this.baseline);this.requiresSave=!this.source;this.revision++;return this.read();
  }
  /** A read detects an already changed source; only a conditional replace closes the race. */
  async checkSource():Promise<SourceStatus>{
    if(!this.source)return {status:'unbound'};
    const bytes=await this.source.read(),actual=bytes===null?null:await sha256(bytesCopy(bytes));
    if(actual===this.sourceVersion)return {status:'unchanged',expected:this.sourceVersion,actual};
    return {status:'changed',expected:this.sourceVersion,actual};
  }
  async exportDraft():Promise<ProjectDraftRecord>{
    const baseline=bytesCopy(this.baseline),draft=bytesCopy(this.draft),revision=this.revision;
    return {format:'mailuo-project-draft',version:1,revision,
      baselineBase64:base64(baseline),baselineSha256:await sha256(baseline),
      draftBase64:base64(draft),draftSha256:await sha256(draft)};
  }
  /** Prepare a checked copy without changing the source, baseline or dirty state. */
  async exportCopy():Promise<{bytes:Uint8Array;revision:number}>{
    const bytes=bytesCopy(this.draft),revision=this.revision;
    await this.validate(bytesCopy(bytes));return {bytes,revision};
  }
  async save():Promise<ProjectSaveResult>{
    if(this.saving)throw Error('a project save is already in progress');
    if(!this.source)throw Error('project has no source; save a new copy');
    this.saving=true;
    const source=this.source,expected=this.sourceVersion,next=bytesCopy(this.draft);
    try{
      const observed=await source.read(),actual=observed===null?null:await sha256(bytesCopy(observed));
      if(actual!==expected)throw new ProjectSourceChangedError(expected,actual);
      if(!source.replaceIfUnchanged&&!source.replaceWithChecks)throw Error('conditional atomic replace unavailable; save a new copy');
      await this.validate(bytesCopy(next));
      const version=await sha256(next),capability=source.replaceIfUnchanged?'atomic-conditional':'optimistic-check';
      const result=source.replaceIfUnchanged?await source.replaceIfUnchanged(expected,bytesCopy(next)):
        await source.replaceWithChecks!(expected,bytesCopy(next));
      if(result.status==='conflict')throw new ProjectSourceChangedError(expected,result.actual,result.backup);
      if(result.status!=='saved')throw Error('invalid conditional replace result');
      this.baseline=next;this.sourceVersion=version;this.requiresSave=false;
      return {...this.read(),capability,...(result.backup?{backup:result.backup}:{}),...(result.warning?{warning:result.warning}:{})};
    }finally{this.saving=false;}
  }
  async saveAs(target:ProjectFileTarget):Promise<ProjectSessionState & {warning?:string}>{
    if(this.saving)throw Error('a project save is already in progress');
    if(!target||typeof target.createNew!=='function'||typeof target.read!=='function')throw Error('invalid new project target');
    this.saving=true;const next=bytesCopy(this.draft);
    try{
      await this.validate(bytesCopy(next));const version=await sha256(next);
      const result=await target.createNew(bytesCopy(next));
      this.baseline=next;this.sourceVersion=version;this.source=target;this.requiresSave=false;
      return {...this.read(),...(result?.warning?{warning:result.warning}:{})};
    }finally{this.saving=false;}
  }
}
export async function openProjectSession(bytes:Uint8Array,options:ProjectSessionOptions):Promise<ProjectSession>{return ProjectSession.open(bytes,options);}
export async function restoreProjectDraft(record:ProjectDraftRecord,options:ProjectSessionOptions):Promise<ProjectSession>{return ProjectSession.recover(record,options);}

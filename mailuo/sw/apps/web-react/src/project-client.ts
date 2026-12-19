import {commitHeaders,readCommitReply,type CommitWorkspaceText} from './commit-workspace';
import type {HistoryAction} from '../../../packages/workspace-commands/src/history-contract';

export interface RemoteProjectSnapshot {
  capabilities?:{directFieldIntent?:boolean;directCanvasNode?:boolean;directRecordCreation?:boolean;directSourceCreation?:boolean;directLayerEdit?:boolean;directCanvasLink?:boolean;directPositionOffset?:boolean;directPositionOffsetFreeze?:boolean};
  defaultViewId?:string;
  openedFromFile?:boolean;
  projectId:string;
  name:string;
  revision:number;
  workspace:Readonly<Record<string,unknown>>;
  canUndo:boolean;
  canRedo:boolean;
  readOnly:boolean;
}
export interface RemoteProjectConnection extends RemoteProjectSnapshot {sessionId:string;clientId:string;}
export type ProjectSessionSource={kind:'new'|'file'|'unknown'}|{kind:'checkpoint';parentSessionId:string;checkpointId:string;sourceRevision:number};
export interface RemoteProjectListing {sessionId:string;projectId?:string;name?:string;revision?:number;canUndo?:boolean;canRedo?:boolean;createdAt?:string|null;source?:ProjectSessionSource;checkpoints?:{id:string;name:string;revision:number;createdAt:string|null}[];error?:string;}
export interface RemoteHistoryRequest {expectedRevision:number;requestId:string;action:HistoryAction;}
export interface RemoteCommitResult extends RemoteProjectSnapshot {
  status:'committed'|'unchanged';
  activeEditGroupId?:string;
  receipt?:{requestId:string;committedRevision:number;replayed:boolean};
}

/** Keep the exact request when transport fails; retry must not allocate a new identity. */
export class ProjectResultUnknown extends Error {
  constructor(readonly request:RemoteHistoryRequest) {
    super('操作结果尚未确认。请恢复连接并核对原请求，暂勿重复操作。');
    this.name='ProjectResultUnknown';
  }
}
export class ProjectHistoryNotCommitted extends Error {
  constructor(readonly projectId:string,readonly revision:number){
    super('项目版本已变化，本次操作未提交。');
    this.name='ProjectHistoryNotCommitted';
  }
}
export class ProjectPlanResultUnknown extends Error {
  constructor(readonly path:string,readonly request:unknown) {
    super('操作结果尚未确认。请恢复连接并核对原请求，暂勿重复操作。');this.name='ProjectPlanResultUnknown';
  }
}
export function usesDirectCommit(path:string|undefined,direct:boolean){
  return path==='commit-layer-visibility'||direct&&['commit-field-intent','commit-canvas-node','commit-canvas-link',
    'commit-position-offset','commit-record-creation','commit-source-authoring','commit-layer-action'].includes(path??'');
}
export class ProjectPlanExpired extends Error {
  constructor(path?:string,direct=false){super(usesDirectCommit(path,direct)?'工作区已变化，请重新操作。':'原预览已失效，请保留输入并重新预览。');this.name='ProjectPlanExpired';}
}
export interface PendingProjectRequest {version:1;sessionId:string;clientId:string;path:string;request:unknown;}

// One handoff per in-flight commit. The request belongs to the transport,
// never to a mutable form. Neither the project snapshot nor the client keeps
// the request body after the caller releases the handoff.
interface Reservation {client:ProjectClient;path:string;request:unknown;raw:string}
const reservations=new WeakMap<CommitWorkspaceText,Reservation>();
function reservationOf(exchange:CommitWorkspaceText|undefined,client:ProjectClient,path:string){
  const value=exchange&&reservations.get(exchange);
  return value?.client===client&&value.path===path?value:undefined;
}
export function submittedPlan(exchange:CommitWorkspaceText,client:ProjectClient,path:string,fallback:unknown){
  return reservationOf(exchange,client,path)?.request??fallback;
}

export class ProjectClient {
  private constructor(private readonly token:string,readonly sessionId:string,readonly clientId:string,readonly resumedPending=false) {}

  private static token():string {
    const token=document.querySelector<HTMLMetaElement>('meta[name="mailuo-service-token"]')?.content;
    if(!token)throw Error('本机项目服务不可用');
    return token;
  }
  private static async send(token:string,path:string,init:RequestInit={}):Promise<Response> {
    const headers=new Headers(init.headers);headers.set('Authorization',`Bearer ${token}`);
    return fetch(path,{...init,headers,cache:'no-store'});
  }
  private static async value<T>(response:Response):Promise<T> {
    const value=await response.json();
    if(!response.ok)throw Error(typeof value?.error==='string'?value.error:'项目服务操作失败');
    return value as T;
  }
  private rememberClient():void{sessionStorage.setItem(`mailuo.service-client.v1:${this.sessionId}`,this.clientId);}
  private get pendingKey(){return `mailuo.pending-request.v1:${this.sessionId}`;}
  pending():PendingProjectRequest|undefined{
    const raw=sessionStorage.getItem(this.pendingKey);
    return raw?this.decodePending(raw):undefined;
  }
  private decodePending(raw:string):PendingProjectRequest{
    const value=JSON.parse(raw) as PendingProjectRequest;
    if(value.version!==1||value.sessionId!==this.sessionId||typeof value.clientId!=='string'||typeof value.path!=='string'||!value.request)
      throw Error('待核对的请求记录无效，请保留当前数据。');
    return value;
  }
  private pendingText(path:string,body:string):string{
    // Both fragments are JSON.stringify results. Embed the exact wire body
    // as the last member of the existing v1 record, without encoding it twice.
    const header=JSON.stringify({version:1,sessionId:this.sessionId,clientId:this.clientId,path});
    return header.slice(0,-1)+',"request":'+body+'}';
  }
  private reserve(path:string,request:unknown){
    const existing=this.pending(),body=JSON.stringify(request);
    if(!body)throw Error('待保存的请求无效。');
    if(existing&&(existing.path!==path||JSON.stringify(existing.request)!==body))throw Error('请先核对先前请求的结果。');
    const raw=this.pendingText(path,body);
    if(!existing)sessionStorage.setItem(this.pendingKey,raw);
    return {body,recovering:!!existing,reservation:{client:this,path,request,raw}};
  }
  private release(path:string,request:unknown,reservation?:Reservation):void{
    const raw=sessionStorage.getItem(this.pendingKey);
    if(!raw)return;
    if(reservation&&reservation.request===request&&reservation.raw===raw){
      sessionStorage.removeItem(this.pendingKey);
      return;
    }
    const body=JSON.stringify(request);
    // Read storage again, even after success. A later writer may own it.
    // Recovered sessions may have a different client ID or key order.
    if(body?.[0]!=='{'||raw!==this.pendingText(path,body)){
      const existing=this.decodePending(raw);
      if(existing.path!==path||JSON.stringify(existing.request)!==body)return;
    }
    sessionStorage.removeItem(this.pendingKey);
  }
  acknowledge(path:string,request:unknown,exchange?:CommitWorkspaceText):void{
    const reservation=reservationOf(exchange,this,path);
    this.release(path,request,reservation);
    if(exchange&&reservation)reservations.delete(exchange);
  }
  static async list():Promise<RemoteProjectListing[]>{const token=this.token();return this.value(await this.send(token,'/api/sessions'));}
  static async create(name:string):Promise<{client:ProjectClient;snapshot:RemoteProjectConnection}> {
    const token=this.token(),response=await this.send(token,'/api/sessions',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
    const snapshot=await this.value<RemoteProjectConnection>(response);
    const client=new ProjectClient(token,snapshot.sessionId,snapshot.clientId);client.rememberClient();return {client,snapshot};
  }
  static async open(bytes:Uint8Array,fileName?:string):Promise<{client:ProjectClient;snapshot:RemoteProjectConnection}> {
    const token=this.token(),response=await this.send(token,'/api/sessions',{
      method:'POST',headers:{'Content-Type':'application/octet-stream',
        ...(fileName?{'X-Mailuo-Filename':encodeURIComponent(fileName)}:{})},body:bytes.slice().buffer as ArrayBuffer});
    const snapshot=await this.value<RemoteProjectConnection>(response).catch((error:unknown)=>{
      if(error instanceof Error){
        switch(error.message){
          case 'archive size invalid':case 'invalid central directory':case 'invalid zip entry':
            throw Error('项目文件不完整或已损坏。请重新下载，或选择另一份 .mlproj 文件。',{cause:error});
          case 'unsupported zip layout':case 'unsupported zip entry':case 'ZIP64 archive is not supported':
            throw Error('无法读取这种压缩格式。请选择由脉络导出的 .mlproj 文件。',{cause:error});
        }
      }
      throw error;
    });
    const client=new ProjectClient(token,snapshot.sessionId,snapshot.clientId);client.rememberClient();return {client,snapshot};
  }
  static async importWorkspace(bytes:Uint8Array,sourceName:string):Promise<{client:ProjectClient;snapshot:RemoteProjectConnection}>{
    const token=this.token(),response=await this.send(token,'/api/import',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Mailuo-Filename':encodeURIComponent(sourceName)},body:bytes.slice().buffer as ArrayBuffer});
    const snapshot=await this.value<RemoteProjectConnection>(response);
    const client=new ProjectClient(token,snapshot.sessionId,snapshot.clientId);client.rememberClient();return {client,snapshot};
  }
  static async resume(sessionId:string):Promise<{client:ProjectClient;snapshot:RemoteProjectConnection}> {
    const token=this.token(),pendingRaw=sessionStorage.getItem(`mailuo.pending-request.v1:${sessionId}`),pending=pendingRaw?JSON.parse(pendingRaw) as PendingProjectRequest:undefined;
    const previous=pending?.sessionId===sessionId&&typeof pending.clientId==='string'?pending.clientId:undefined;
    if(previous){
      const client=new ProjectClient(token,sessionId,previous,true),response=await client.request('snapshot');
      if(response.ok){const snapshot=await this.value<RemoteProjectSnapshot>(response);return {client,snapshot:{...snapshot,sessionId,clientId:previous}};}
      const failure=await response.json();
      if(response.status!==400||typeof failure?.error!=='string'||!failure.error.includes('项目客户端不存在'))throw Error(typeof failure?.error==='string'?failure.error:'无法连接项目会话');
    }
    const response=await this.send(token,`/api/sessions/${encodeURIComponent(sessionId)}/clients`,{method:'POST'});
    const snapshot=await this.value<RemoteProjectConnection>(response);
    const client=new ProjectClient(token,snapshot.sessionId,snapshot.clientId,!!pending);client.rememberClient();return {client,snapshot};
  }
  async freshClient():Promise<ProjectClient>{
    const response=await ProjectClient.send(this.token,`/api/sessions/${encodeURIComponent(this.sessionId)}/clients`,{method:'POST'});
    const connection=await ProjectClient.value<RemoteProjectConnection>(response),client=new ProjectClient(this.token,this.sessionId,connection.clientId);
    client.rememberClient();return client;
  }
  private async request(path:string,init:RequestInit={}):Promise<Response> {
    const headers=new Headers(init.headers);headers.set('X-Mailuo-Client',this.clientId);
    return ProjectClient.send(this.token,`/api/sessions/${encodeURIComponent(this.sessionId)}/${path}`,{...init,headers});
  }
  async snapshot():Promise<RemoteProjectSnapshot> {
    return ProjectClient.value(await this.request('snapshot'));
  }
  async revision():Promise<number>{
    const result=await ProjectClient.value<{revision:number}>(await this.request('revision'));
    if(!Number.isSafeInteger(result.revision)||result.revision<0)throw Error('项目修订不可用');
    return result.revision;
  }
  async preview(input:RemoteHistoryRequest):Promise<{revision:number;changes:unknown[]}> {
    return ProjectClient.value(await this.request('preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}));
  }
  async post<T>(path:string,input:unknown):Promise<T> {
    return ProjectClient.value(await this.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}));
  }
  async get<T>(path:string):Promise<T>{return ProjectClient.value(await this.request(path));}
  async postBytes(path:string,input:unknown):Promise<Uint8Array>{
    const response=await this.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
    if(!response.ok)return ProjectClient.value(response);
    return new Uint8Array(await response.arrayBuffer());
  }
  async commitPlan(path:string,input:unknown,base?:RemoteProjectSnapshot,encoded?:CommitWorkspaceText):Promise<RemoteCommitResult> {
    const request=structuredClone(input);let response:Response;
    const {body,recovering,reservation}=this.reserve(path,request);
    try{response=await this.request(path,{method:'POST',headers:commitHeaders(base),body});}
    catch{throw new ProjectPlanResultUnknown(path,request);}
    if(response.status>=500||response.status===408||response.status===429)throw new ProjectPlanResultUnknown(path,request);
    if(!response.ok){
      let failure:unknown;
      try{failure=await response.json();}catch{throw new ProjectPlanResultUnknown(path,request);}
      const message=typeof (failure as {error?:unknown})?.error==='string'?(failure as {error:string}).error:'项目服务操作失败';
      if(message==='操作预览已失效，请重新预览'){
        if(encoded)reservations.set(encoded,reservation);
        throw new ProjectPlanExpired(path,(request as {direct?:boolean})?.direct===true);
      }
      if(!recovering)this.release(path,request,reservation);
      throw Error(message);
    }
    try{
      const result=await readCommitReply(await response.json(),request,base,()=>this.snapshot(),encoded);
      if(encoded)reservations.set(encoded,reservation);
      return result;
    }catch{throw new ProjectPlanResultUnknown(path,request);}
  }
  /** New edits own their input until verification. Only hand the detached
   * request back alongside its reply or in the recovery error. */
  async commitAction(action:HistoryAction,base:RemoteProjectSnapshot,encoded:CommitWorkspaceText){
    const request={expectedRevision:base.revision,requestId:crypto.randomUUID(),action:structuredClone(action)};
    const result=await this.sendHistory(request,base,encoded);
    return {request,result};
  }
  /** Replay accepts an existing identity supplied by the caller. */
  async commit(input:RemoteHistoryRequest,base?:RemoteProjectSnapshot,encoded?:CommitWorkspaceText):Promise<RemoteCommitResult> {
    return this.sendHistory(structuredClone(input),base,encoded);
  }
  private async sendHistory(request:RemoteHistoryRequest,base?:RemoteProjectSnapshot,encoded?:CommitWorkspaceText):Promise<RemoteCommitResult>{
    const {body,recovering,reservation}=this.reserve('commit',request);
    let response:Response;
    try{response=await this.request('commit',{method:'POST',headers:commitHeaders(base),body});}
    catch{throw new ProjectResultUnknown(request);}
    if(response.status>=500||response.status===408||response.status===429)throw new ProjectResultUnknown(request);
    if(!response.ok){
      let failure:unknown;
      try{failure=await response.json();}catch{throw new ProjectResultUnknown(request);}
      if(!recovering)this.release('commit',request,reservation);
      if(response.status===409&&failure&&typeof failure==='object'){
        const proof=failure as Record<string,unknown>;
        if(proof.code==='history-not-committed'&&proof.requestId===request.requestId&&
          proof.expectedRevision===request.expectedRevision&&typeof proof.projectId==='string'&&
          typeof proof.revision==='number'&&Number.isSafeInteger(proof.revision)&&proof.revision>request.expectedRevision)
          throw new ProjectHistoryNotCommitted(proof.projectId,proof.revision);
      }
      throw Error(typeof (failure as {error?:unknown})?.error==='string'?(failure as {error:string}).error:'项目服务操作失败');
    }
    try{
      const result=await readCommitReply(await response.json(),request,base,()=>this.snapshot(),encoded);
      if(encoded)reservations.set(encoded,reservation);
      return result;
    }catch{throw new ProjectResultUnknown(request);}
  }
  async export(expectedRevision:number):Promise<{revision:number;bytes:Uint8Array}> {
    const response=await this.request('export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision})});
    if(!response.ok)return ProjectClient.value(response);
    const revision=Number(response.headers.get('X-Mailuo-Revision'));
    if(!Number.isSafeInteger(revision)||revision!==expectedRevision)throw Error('无法核对项目导出修订');
    return {revision,bytes:new Uint8Array(await response.arrayBuffer())};
  }
}

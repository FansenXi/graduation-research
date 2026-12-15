import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const code=await build({entryPoints:['apps/web-react/src/project-client.ts'],bundle:true,format:'esm',write:false});
const {ProjectClient,ProjectPlanResultUnknown,ProjectResultUnknown,submittedPlan}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));

function fixture(t){
  const storage=new Map(),sent=[],sessionId='会话 "ß"\\',clientId='client }"quoted"',client=new ProjectClient('token',sessionId,clientId);
  const key='mailuo.pending-request.v1:'+sessionId;
  const original=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  }});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'sessionStorage',original);else delete globalThis.sessionStorage;});
  let fail=false;
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    sent.push({body,reserved:storage.get(key)});
    if(fail)throw new TypeError('offline');
    return {status:200,ok:true,json:async()=>({status:'unchanged'})};
  });
  const request={requestId:'a',expectedRevision:0,action:{kind:'edit',operations:[
    {type:'record.set',fields:{title:'α ↔ "史料" }\n '+'个人笔记'.repeat(1024),a:undefined,b:null}},
  ]}};
  const record=(path,body=request)=>({version:1,sessionId,clientId,path,request:body});
  return {client,storage,key,sent,record,request,disconnect:()=>{fail=true;}};
}

test('commit and planned requests share the serialized body with storage and skip reparsing exact acknowledgements',async t=>{
  const {client,storage,key,sent,record,request}=fixture(t);
  const stringify=JSON.stringify,parse=JSON.parse,expected=stringify(request);
  let encodes=0,decodes=0;
  t.mock.method(JSON,'stringify',function(obj,...options){
    if(obj?.requestId==='a'||obj?.request?.requestId==='a')encodes++;
    return stringify(obj,...options);
  });
  t.mock.method(JSON,'parse',function(value,...options){
    if(value===storage.get(key))decodes++;
    return parse(value,...options);
  });
  for(const path of ['commit','commit-layer-action']){
    encodes=decodes=0;
    if(path==='commit')await client.commit(request);else await client.commitPlan(path,request);
    assert.deepEqual(sent.at(-1),{body:expected,reserved:stringify(record(path))});
    assert.equal(encodes,1);
    client.acknowledge(path,structuredClone(request));
    assert.equal(storage.has(key),false);
    assert.equal(decodes,0);
    assert.ok(encodes<=2);
  }
});

test('late acknowledgements cannot clear a different request or corrupt legacy recovery',async t=>{
  const {client,storage,key,sent,record,request}=fixture(t);
  const path='commit-field-intent';
  await client.commitPlan(path,request);
  const other=structuredClone(request);other.action.operations[0].fields.title='next';
  storage.set(key,JSON.stringify(record(path,other)));
  client.acknowledge(path,request);
  await assert.rejects(client.commitPlan(path,request),/先核对/);
  assert.equal(sent.length,1);assert.equal(client.pending().request.action.operations[0].fields.title,'next');
  const old=JSON.stringify({...record(path),clientId:'previous'},null,2);
  storage.set(key,old);
  await client.commitPlan(path,request);
  assert.equal(storage.get(key),old);
  client.acknowledge('commit',request);assert.equal(storage.get(key),old);
  client.acknowledge(path,request);assert.equal(storage.has(key),false);
  storage.set(key,'{}');
  assert.throws(()=>client.acknowledge(path,request),/无效/);
  assert.equal(storage.get(key),'{}');
  await assert.rejects(client.commitPlan(path,request),/无效/);
  assert.equal(sent.length,2);
});

test('lost replies retain a detached request with the exact bytes sent even if the caller edits its input',async t=>{
  const {client,key,storage,disconnect,sent,request}=fixture(t);
  disconnect();
  const body=JSON.stringify(request),call=client.commitPlan('commit-test',request);
  request.action.operations.length=0;
  await assert.rejects(call,error=>error instanceof ProjectPlanResultUnknown&&JSON.stringify(error.request)===body);
  assert.equal(sent[0].reserved,storage.get(key));assert.equal(sent[0].body,body);
  client.acknowledge('commit-test',request);assert.ok(storage.get(key));
  assert.equal(JSON.stringify(client.pending().request),body);
});

test('new history actions are detached once, then verified or recovered against the same original request',async t=>{
  const {client,request,sent,disconnect}=fixture(t);
  const {action}=request,original=structuredClone(action),clone=structuredClone;
  let copies=0;
  t.mock.method(globalThis,'structuredClone',(value,...args)=>{
    if(value?.kind==='edit'||value?.action?.kind==='edit')copies++;
    return clone(value,...args);
  });
  const running=client.commitAction(action,{revision:32});
  action.operations.length=0;
  const {request:captured,result}=await running;
  assert.equal(copies,1);assert.deepEqual(captured.action,original);
  assert.equal(captured.expectedRevision,32);assert.equal(result.status,'unchanged');
  assert.equal(sent[0].body,JSON.stringify(captured));
  client.acknowledge('commit',captured);
  assert.equal(client.pending(),undefined);
  disconnect();
  const lost=client.commitAction(original,{revision:33});
  original.operations[0].fields.title='next';
  await assert.rejects(lost,error=>{
    assert.ok(error instanceof ProjectResultUnknown);
    assert.equal(JSON.stringify(error.request),sent[1].body);
    assert.equal(JSON.stringify(client.pending().request),sent[1].body);
    assert.notEqual(error.request.requestId,captured.requestId);
    assert.equal(error.request.expectedRevision,33);
    assert.deepEqual(error.request.action,captured.action);return true;
  });
});

test('verified history acknowledges the reserved bytes once, without clearing a later writer',async t=>{
  const {client,storage,key,request,record}=fixture(t);
  const stringify=JSON.stringify;
  let encodes=0;
  t.mock.method(JSON,'stringify',function(obj,...args){
    if(obj?.action?.kind==='edit')encodes++;
    return stringify(obj,...args);
  });
  const exchange={};
  const first=await client.commitAction(request.action,{revision:0},exchange);
  assert.equal(encodes,1);
  client.acknowledge('commit',first.request,exchange);
  assert.equal(encodes,1);
  assert.equal(client.pending(),undefined);
  const second=await client.commitAction(request.action,{revision:1},exchange);
  const later=stringify(record('commit',{...second.request,requestId:'newer-writer'}));
  storage.set(key,later);
  client.acknowledge('commit',second.request,exchange);
  assert.equal(storage.get(key),later);
});


test('the exchange exposes a detached plan only after transport and only to the same owner and path',async t=>{
  const {client,request}=fixture(t);
  const path='commit-example',exchange={},original=structuredClone(request),unknown={};
  const pending=client.commitPlan(path,request,undefined,exchange);
  assert.equal(submittedPlan(exchange,client,path,unknown),unknown);
  request.action.operations.length=0;
  await pending;
  assert.equal(submittedPlan(exchange,client,'commit-other',unknown),unknown);
  assert.equal(submittedPlan(exchange,{},path,unknown),unknown);
  const captured=submittedPlan(exchange,client,path,unknown);
  assert.deepEqual(captured,original);
  client.acknowledge(path,captured,exchange);
  assert.equal(submittedPlan(exchange,client,path,unknown),unknown);
  assert.equal(client.pending(),undefined);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const code=await build({entryPoints:['apps/web-react/src/project-client.ts'],bundle:true,format:'esm',write:false});
const {ProjectClient,ProjectPlanResultUnknown}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));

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

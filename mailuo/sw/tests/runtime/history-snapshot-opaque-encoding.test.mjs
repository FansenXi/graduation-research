import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {deflateRawSync} from 'node:zlib';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {compactImageForStore} from '../../dist/workspace-commands/src/workspace-history.js';
import {readFrame,writeFrame,SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
function expectedBytes(record,compact,digest){
  const image={...record,serialized:compact},raw=Buffer.from(JSON.stringify(image));
  const common={format:'mailuo-history-journal',version:1,sequence:SNAPSHOT_INTERVAL,sessionDigest:digest};
  let body={...common,kind:'snapshot',image};
  if(raw.length>=64*1024&&raw.length<=4*1024*1024){
    const packed=deflateRawSync(raw,{level:1});
    if(4*Math.ceil(packed.length/3)+128<raw.length)
      body={...common,version:2,kind:'snapshot',codec:'deflate-raw',rawLength:raw.length,data:packed.toString('base64')};
  }
  return Buffer.from(JSON.stringify({...body,checksum:hash(JSON.stringify(body))})+'\n');
}

for(const large of [false,true])test(`snapshot keeps exact compact bytes with nested opaque fields (${large?'compressed':'plain'})`,async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),cas=store.compareAndSwap;
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store),workspace=structuredClone(fixture);
  if(large)workspace.extension={description:'资料与证据 🧩'.repeat(12000)};
  const session=await api.startWorkspaceSession('opaque-snapshot',workspace);
  let checked=0;
  store.compareAndSwap=async input=>{
    const compact=compactImageForStore(input.nextSerialized);assert.ok(compact);
    const digest=hash(input.nextSerialized),previous={image:{},chain:[{sequence:15,digest:'0'.repeat(64)}]};
    for(let depth=0;depth<24;depth++){
      let nested=JSON.parse('{"serialized":null,"__proto__":{"v":"保留"}}');
      for(let j=0;j<depth;j++)nested=j%2?[nested]:{[String(j)]:nested};
      const before={nested,quoted:'escape \\\" { [ } ] \\\" serialized \\n \ud800',empty:[]};
      if(depth===23)before.large='x'.repeat(100_000);
      const after={nested:[{serialized:null},'{}[]\\"'],value:depth};
      const record={sequence:SNAPSHOT_INTERVAL,before,serialized:input.nextSerialized,after};
      const frame=writeFrame(record,previous,{digest});
      assert.deepEqual(frame.bytes,expectedBytes(record,compact,digest));
      const reopened=await readFrame(SNAPSHOT_INTERVAL,async()=>frame.bytes);
      assert.equal(reopened.record.serialized,input.nextSerialized);
      assert.deepEqual(reopened.record.before,before);
      assert.deepEqual(reopened.record.after,after);
      checked++;
    }
    // A changed built-in serializer invalidates byte reuse. Compare with
    // JSON.stringify's actual behaviour while the hook is installed.
    const record={sequence:SNAPSHOT_INTERVAL,before:{nested:[{serialized:null}]},serialized:input.nextSerialized};
    Object.defineProperty(Array.prototype,'toJSON',{value(){return 'array override';},configurable:true});
    try{
      const frame=writeFrame(record,previous,{digest});
      assert.deepEqual(frame.bytes,expectedBytes(record,compact,digest));
    }finally{delete Array.prototype.toJSON;}
    const withHook={...record,toJSON(){return {sequence:this.sequence,serialized:this.serialized,nested:{serialized:null}};}};
    const hooked=writeFrame(withHook,previous,{digest});
    assert.deepEqual(hooked.bytes,expectedBytes(withHook,compact,digest));
    return cas(input);
  };
  const row=structuredClone(session.workspace.records[0]);row.fields.name='更新';
  const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:0,requestId:'edit',
    action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]}});
  await api.commitHistoryAction(session,plan);
  assert.equal(checked,24);
});

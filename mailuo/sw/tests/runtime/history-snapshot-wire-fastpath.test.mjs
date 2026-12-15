import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {compactImageForStore,compactWirePartsForStore,copyCompactWireForStore} from '../../dist/workspace-commands/src/workspace-history.js';
import {prepareLiveSnapshot,prepareStoreFrame,readFrame,SNAPSHOT_INTERVAL,writeFrame} from '../../tools/history-journal.mjs';
import {snapshotBlocks} from '../../tools/history-snapshot-blocks.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const frameBytes=body=>Buffer.from(JSON.stringify({...body,checksum:hash(JSON.stringify(body))})+'\n');

for(const size of ['small','compressed','above maximum'])test(`snapshot preserves exact compact image bytes with ${size} output and opaque metadata`,async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),cas=store.compareAndSwap;
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store);
  const extension=JSON.parse('{"__proto__":{"note":"保留"},"2":["\\ud800",null],"10":{"b":2,"a":1},"serialized":null}');
  if(size==='above maximum')extension.long='列🌲'.repeat(610000);
  if(size==='compressed')extension.long='多语言 🧩 "\\\n'.repeat(10000);
  const session=await api.startWorkspaceSession('wire-check',{...fixture,extension});
  let checked=0;
  store.compareAndSwap=async input=>{
    const compact=compactImageForStore(input.nextSerialized);
    assert.ok(compact);
    if(size!=='small'){
      const bytes=Buffer.from(input.nextSerialized),copy=Buffer.alloc(bytes.length+2,244);
      assert.equal(copyCompactWireForStore(input.nextSerialized,copy),false);
      assert.equal(copyCompactWireForStore(input.nextSerialized+' ',copy.subarray(1,-1)),false);
      assert.equal(copyCompactWireForStore(input.nextSerialized,copy.subarray(1,-1)),true);
      assert.deepEqual(copy.subarray(1,-1),bytes);
      assert.equal(copy[0],244);assert.equal(copy.at(-1),244);
      copy.fill(0);
    }
    for(const nestedMarker of [false,true]){
      // Exercise unknown keys both around the serialized member and within
      // metadata. The latter contains the same member name as the envelope.
      const opaque=JSON.parse(nestedMarker
        ?'{"z":{"serialized":null,"__proto__":{"x":"引文"}},"2":false,"a":"\\"serialized\\":null"}'
        :'{"z":{"serialized":"值"},"2":false,"a":"\\"serialized\\":null"}');
      const record={sequence:SNAPSHOT_INTERVAL,unknownBefore:opaque,serialized:input.nextSerialized,unknownAfter:[null,'😀']};
      const previous={image:{},chain:[{sequence:SNAPSHOT_INTERVAL-1,digest:'0'.repeat(64)}]};
      const digest=hash(input.nextSerialized),frame=writeFrame(record,previous,{digest});
      const image={...record,serialized:compact},raw=Buffer.from(JSON.stringify(image));
      const common={format:'mailuo-history-journal',version:1,sequence:SNAPSHOT_INTERVAL,sessionDigest:digest};
      let expected;
      if(raw.length>=64*1024&&raw.length<=4*1024*1024){
        const compressed=deflateRawSync(raw,{level:1});
        expected=4*Math.ceil(compressed.length/3)+128<raw.length
          ?frameBytes({...common,version:2,kind:'snapshot',codec:'deflate-raw',rawLength:raw.length,data:compressed.toString('base64')})
          :frameBytes({...common,kind:'snapshot',image});
      }else expected=frameBytes({...common,kind:'snapshot',image});
      assert.deepEqual(frame.bytes,expected);
      const decoded=JSON.parse(frame.bytes);
      assert.equal(decoded.version,size==='compressed'?2:1);
      assert.equal(frame.chain.at(-1).digest,hash(expected));
      if(decoded.version===2)assert.deepEqual(inflateRawSync(Buffer.from(decoded.data,'base64')),raw);
      if(size==='above maximum'){
        assert.equal(compactWirePartsForStore(input.nextSerialized+' '),undefined);
        const blocks=compactWirePartsForStore(input.nextSerialized);
        assert.ok(blocks.every(block=>typeof block==='string'||!ArrayBuffer.isView(block)&&Object.isFrozen(block)));
        const cached=blocks.find(block=>typeof block.copy==='function');
        if(process.getBuiltinModule){
          assert.ok(cached);
          // A destination with a custom setter cannot capture a private
          // cached view, or change the input of a concurrent compression.
          const output=Buffer.alloc(cached.length);
          output.set=()=>assert.fail('caller obtained a cache reference');
          cached.copy(output,0,0,output.length);
          output.fill(0);
        }
        const stored=await prepareStoreFrame(record,previous,{digest});
        assert.equal(JSON.parse(stored.bytes).version,3);
        assert.equal(stored.chain[0].digest,hash(stored.bytes));
        assert.ok(stored.bytes.buffer.byteLength<raw.byteLength);
        assert.deepEqual((await readFrame(SNAPSHOT_INTERVAL,async()=>stored.bytes)).record,record);
        const gate=Promise.withResolvers();
        let allocated=0;
        const allocate=n=>{allocated++;return Buffer.alloc(n);};
        const pending=prepareLiveSnapshot(record,gate.promise,allocate);
        // A second compression cannot start while the four lanes are
        // owned. No header, anchor or checksum may precede the proof.
        const available=()=>snapshotBlocks(raw.length,Buffer.alloc(0),[raw],Buffer.alloc(0));
        assert.equal(available(),undefined);
        assert.equal(allocated,0);
        gate.resolve({digest});
        const staged=await pending;
        assert.equal(allocated,1);
        assert.deepEqual(staged.bytes,stored.bytes);
        assert.deepEqual(staged.chain,stored.chain);
        assert.ok(available());
        const invalid=Promise.withResolvers();
        const aborted=prepareLiveSnapshot(record,invalid.promise,allocate);
        invalid.reject(Error('transition rejected'));
        const [,stage]=await Promise.allSettled([invalid.promise,aborted]);
        assert.equal(stage.status,'rejected');
        assert.match(stage.reason.message,/transition rejected/);
        assert.equal(allocated,1);
        assert.ok(available());
        assert.equal(await prepareLiveSnapshot({...record,sequence:record.sequence+1},Promise.resolve({digest}),allocate),undefined);
        assert.equal(await prepareLiveSnapshot(record,Promise.resolve(undefined),allocate),undefined);
        assert.equal(allocated,1);
      }
      const reopened=await readFrame(SNAPSHOT_INTERVAL,async()=>frame.bytes);
      assert.equal(reopened.record.serialized,input.nextSerialized);
      assert.deepEqual(reopened.record.unknownBefore,opaque);
      assert.deepEqual(reopened.record.unknownAfter,[null,'😀']);
      checked++;
    }
    return cas(input);
  };
  const row=structuredClone(session.workspace.records[0]);row.fields.name='更新后的记录';
  const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'edit',
    action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]}});
  const result=await api.commitHistoryAction(session,plan);
  assert.equal(result.session.workspace.records[0].fields.name,'更新后的记录');
  assert.equal(checked,2);
  const serialized=api.serializeWorkspaceSession(result.session);
  assert.equal(copyCompactWireForStore(serialized,Buffer.alloc(Buffer.byteLength(serialized))),false);
  assert.equal(compactWirePartsForStore(serialized),undefined);
});

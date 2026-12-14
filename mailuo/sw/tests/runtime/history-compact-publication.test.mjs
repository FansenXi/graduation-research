import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi,inspectWorkspaceHistorySession} from '../../dist/workspace-commands/src/index.js';
import {compactImageForStore} from '../../dist/workspace-commands/src/workspace-history.js';
import {writeFrame,packRecord,SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const hash=text=>createHash('sha256').update(text).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':
    JSON.stringify(value);

test('compact publications preserve ordered opaque JSON, canonical checksums and all journal bytes across undo and redo',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),cas=store.compareAndSwap;
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store);
  const extra=JSON.parse('{"z":true,"__proto__":{"note":"扩展"},"rows":[{"b":1,"a":2}],"10":1,"2":2}');
  let session=await api.startWorkspaceSession('private-image',{...fixture,extra});
  const first={sequence:0,serialized:api.serializeWorkspaceSession(session)};
  let previous={...packRecord(first),chain:[{sequence:0,digest:hash(JSON.stringify(first))}]};
  let staged;
  store.compareAndSwap=async input=>{
    const image=compactImageForStore(input.nextSerialized);
    assert.ok(image);
    assert.equal(compactImageForStore(input.nextSerialized+' '),undefined);
    assert.equal(JSON.stringify(image),input.nextSerialized);
    assert.equal(image.checksum,hash(canonical(JSON.parse(input.nextSerialized).state)));
    assert.throws(()=>{image.state.workspace.extra.rows[0].b=0;},TypeError);
    assert.throws(()=>{image.state.receipts.pop();},TypeError);
    assert.throws(()=>{image.checksum='';},TypeError);
    const record={sequence:image.state.revision,serialized:input.nextSerialized};
    staged=writeFrame(record,previous,{digest:hash(record.serialized)});
    return cas(input);
  };
  for(let i=1;i<=SNAPSHOT_INTERVAL+2;i++){
    const value=structuredClone(session.workspace.records[0]);
    value.fields.name='改名 '+i;
    const action=i===SNAPSHOT_INTERVAL?'undo':i===SNAPSHOT_INTERVAL+1?'redo':'edit';
    const step=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,
      requestId:'r'+i,action:action==='edit'?{kind:action,operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]}:{kind:action}});
    session=(await api.commitHistoryAction(session,step)).session;
    const serialized=api.serializeWorkspaceSession(session);
    assert.equal(compactImageForStore(serialized),undefined);
    const parsed=writeFrame({sequence:i,serialized},previous,{digest:hash(serialized)});
    assert.deepEqual(staged.bytes,parsed.bytes);
    assert.deepEqual(staged.chain,parsed.chain);
    assert.equal(JSON.stringify(session.workspace.extra),JSON.stringify(extra));
    previous=staged;
  }
  const serialized=api.serializeWorkspaceSession(session),inspection=await inspectWorkspaceHistorySession(serialized);
  assert.equal(inspection.digest,hash(serialized));
  assert.deepEqual(inspection.workspace,session.workspace);
  assert.equal(inspection.receipts.length,SNAPSHOT_INTERVAL+2);
  assert.throws(()=>{inspection.receipts[0].requestId='changed';},TypeError);
});

test('an oversized checksum pass preserves shared entries and returns the budget of dropped pieces',async()=>{
  const {historyTextCache}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const encode=historyTextCache(2*(64+2));
  const [a,b,c]=['a','b','c'].map(name=>Object.freeze({name}));
  const computed=[];
  const run=items=>encode(piece=>items.map(row=>piece(row,()=>{computed.push(row.name);return row.name;})).join(''));
  assert.equal(run([a,a,b,c]),'aabc');
  assert.deepEqual(computed.splice(0),['a','b','c']);
  assert.equal(run([c,b,a]),'cba');
  assert.deepEqual(computed.splice(0),['c']);
  assert.equal(run([b,c]),'bc');
  assert.deepEqual(computed.splice(0),['c']); // a is still reserved during this pass
  assert.equal(run([b,c]),'bc');
  assert.deepEqual(computed.splice(0),['c']);
  assert.equal(run([c,b]),'cb');
  assert.deepEqual(computed,[]);
  assert.throws(()=>encode(()=>{throw Error('abort');}),/abort/);
  assert.equal(run([b,c]),'bc');
  assert.deepEqual(computed,[]);
});

test('compact wire encoding preserves JSON bytes across shared tails, moved rows, opaque keys and changing length',async()=>{
  const {createCompactWriter}=await import('../../dist/workspace-commands/src/history-wire.js');
  const write=createCompactWriter();
  const a=Object.freeze(JSON.parse('{"__proto__":"🤝","b":"\u00E9","2":2,"1":1,"a":""}'));
  const b=Object.freeze({name:'换行\n\"反斜杠\\','':true});
  const c=Object.freeze({name:'替代\ud800'});
  let base={state:{},serialized:''};
  const long=Array.from({length:16400},(_,i)=>i%2?a:b);
  for(const [past,future,receipts] of [
    [[],[],[]],[[a],[],[b]],[[a,b,c],[],[b,c]],[[a,b],[c],[b,c,a]],
    [[a],[c,b],[b,c,a,c]],[long,[a],[b]],[long.slice(),[],[a,b]],[[c],[],[]],
  ]){
    const state=Object.freeze({workspace:{note:'🧩'},past:Object.freeze(past),future:Object.freeze(future),
      receipts:Object.freeze(receipts),untrustedRequestIds:[],extra:a});
    const envelope={format:'mailuo-workspace-history-session',version:3,state,checksum:'0'.repeat(64)};
    const serialized=write(envelope,state,base);
    assert.equal(serialized,JSON.stringify(envelope));
    assert.equal(write(envelope,state,{state,serialized:'altered'}),serialized);
    base={state,serialized};
  }
});

test('compact UTF-8 checksums match a single canonical encoding across unrelated histories and Unicode boundaries',async()=>{
  const sessions=await Promise.all(['甲','乙'].map(async label=>{
    const store=createInMemoryWorkspaceHistoryStore();
    store.compactHistory=true;
    const api=createWorkspaceHistoryApi(store);
    const extra=JSON.parse('{"__proto__":{"keep":true},"10":[],"2":[0,-1,1.25],"α":[false,null]}');
    extra['e\u0301😀']=[label,'é','e\u0301','\ud83e','\uddd0','🤝','漢字\n\t"\\',[],['',{}]];
    extra['\ud800']={empty:'',items:[{label}]};
    return {api,label,session:await api.startWorkspaceSession('same-id',{...fixture,extra})};
  }));
  for(let i=0;i<6;i++){
    await Promise.all(sessions.map(async run=>{
      const {session,api,label}=run;
      const row=structuredClone(session.workspace.records[0]);
      row.fields.name=label+' 👩🏾‍💻 '+i;
      const action=i===2?{kind:'undo'}:i===3?{kind:'redo'}:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]};
      const plan=await api.prepareHistoryAction(session,{workspaceId:'same-id',expectedRevision:i,requestId:'编号'+i,action});
      run.session=(await api.commitHistoryAction(session,plan)).session;
      const encoded=api.serializeWorkspaceSession(run.session);
      const {version,state,checksum}=JSON.parse(encoded);
      assert.equal(version,3);
      assert.equal(checksum,hash(canonical(state)));
      assert.equal(state.workspace.extra['e\u0301😀'][0],label);
      assert.deepEqual((await inspectWorkspaceHistorySession(encoded)).workspace,run.session.workspace);
    }));
  }
});

test('UTF-8 fragment accounting charges the complete backing store and frees old entries only after the pass',async()=>{
  const {historyTextCache}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const encode=historyTextCache(192+4);
  let count=0;
  const large=new Uint8Array(1000).subarray(0,3),small=new TextEncoder().encode('😀');
  const run=key=>encode(piece=>piece(key,()=>{count++;return key;}));
  assert.equal(run(large),large);
  assert.equal(run(large),large);
  assert.equal(count,2);
  assert.equal(run(small),small);
  assert.equal(run(small),small);
  assert.equal(count,3);
  assert.throws(()=>encode(()=>{throw Error('aborted');}),/aborted/);
  assert.equal(run(small),small);
  assert.equal(count,3);
});

test('compact ranges copy separators only inside identical contiguous rows as moving offsets change',async()=>{
  const {createCompactWriter}=await import('../../dist/workspace-commands/src/history-wire.js');
  const write=createCompactWriter();
  const rows=Array.from({length:12},(_,i)=>Object.freeze({label:'记录😀'+i}));
  let base={state:{},serialized:''};
  for(const positions of [[],[0,4,7,8,11],[1,10],[1,6,10],[2,3,4,7,8,9],[],[0,11]]){
    const past=Object.freeze(rows.map((r,i)=>positions.includes(i)?Object.freeze({name:'\n\\😀'.repeat(i+1)}):r));
    const state=Object.freeze({id:'变化'.repeat(positions.length),past,receipts:Object.freeze(rows.slice(0,10-positions.length))});
    const envelope={version:3,state,checksum:'f'.repeat(64)};
    const serialized=write(envelope,state,base);
    assert.equal(serialized,JSON.stringify(envelope));
    base={serialized,state};
  }
});

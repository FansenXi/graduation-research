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

test('newly packed stacks and receipt lists remain deeply frozen without materializing their values again',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),cas=store.compareAndSwap;
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store);
  let session=await api.startWorkspaceSession('packed-lists',fixture);
  const copied=new WeakSet(),values=Object.values;
  const checked=[];
  store.compareAndSwap=async input=>{
    const {state}=compactImageForStore(input.nextSerialized);
    for(const key of ['past','future','receipts']){
      const items=state[key];
      assert.ok(Object.isFrozen(items));
      for(const item of items){
        assert.ok(Object.isFrozen(item));
        if(item.action)assert.ok(Object.isFrozen(item.action));
      }
      if(items.length)checked.push([key,items]);
    }
    return cas(input);
  };
  try{
    Object.values=value=>{
      if(Array.isArray(value))copied.add(value);
      return values(value);
    };
    for(const kind of ['edit','edit','undo','redo']){
      const value=structuredClone(session.workspace.records[0]);
      value.fields.name='名称 '+session.revision;
      const action=kind==='edit'?{kind,operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]}:{kind};
      const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,
        requestId:'checked-'+session.revision,action});
      session=(await api.commitHistoryAction(session,plan)).session;
    }
  }finally{Object.values=values;}
  assert.deepEqual(new Set(checked.map(([key])=>key)),new Set(['past','future','receipts']));
  assert.deepEqual(checked.filter(([,items])=>copied.has(items)).map(([key])=>key),[]);
});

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

test('only an admitted local history with an exactly reproduced predecessor supplies a compact image',async()=>{
  const {inspectHistoryForStore,restoreCompactImageForStore:restore}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const store=createInMemoryWorkspaceHistoryStore();
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store);
  const id='restore-bytes';
  let state=await api.startWorkspaceSession(id,{...fixture,extension:JSON.parse('{"__proto__": {"other": ["组织","\\ud800"]}}')});
  const edit=async(action,requestId)=>{
    const planned=await api.prepareHistoryAction(state,{workspaceId:id,expectedRevision:state.revision,requestId,action});
    state=(await api.commitHistoryAction(state,planned)).session;
  };
  for(let i=0;i<2;i++){
    const value=structuredClone(state.workspace.records[0]);
    value.fields.name='名称'+i;
    await edit({kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]},'edit'+i);
  }
  await edit({kind:'undo'},'undo-1');
  const text=api.serializeWorkspaceSession(state),image=JSON.parse(text);
  assert.equal(image.version,3);
  // Evict the in-process read hint. An exported generation has just the
  // session string, with no journal image or separate checksum field.
  await api.startWorkspaceSession('another-session',fixture);
  const {pin,prepareImage}=await inspectHistoryForStore(text);
  assert.equal(prepareImage('0'.repeat(64)),undefined);
  const prepared=prepareImage();
  assert.equal(JSON.stringify(prepared.image),text);
  assert.ok(Object.isFrozen(prepared.image.state.past[0]));
  assert.equal(prepared.pin(0),undefined);
  assert.ok(prepared.pin(32*1024*1024));
  assert.equal(pin(0),undefined);
  const key=pin(32*1024*1024);assert.ok(key);
  assert.equal(restore({},image.checksum),undefined);
  assert.equal(restore(structuredClone(key),image.checksum),undefined);
  assert.equal(restore(key,'0'.repeat(64)),undefined);
  assert.equal(restore(key,'malformed'),undefined);
  const restored=restore(key,image.checksum);
  assert.equal(JSON.stringify(restored),text);
  assert.throws(()=>restored.state.past.pop(),TypeError);
  assert.throws(()=>{restored.state.workspace.records[0].fields.name='外部改动';},TypeError);
  // A different representation can have a valid canonical checksum. It
  // still must not be used as the source of byte offsets.
  const pretty=JSON.stringify(image,null,2);
  const checked=await inspectHistoryForStore(pretty);
  assert.equal(checked.prepareImage(),undefined);
  const other=checked.pin(32*1024*1024);
  assert.ok(other);assert.equal(restore(other,image.checksum),undefined);
  await edit({kind:'redo'},'redo-1');
  assert.equal(state.workspace.records[0].fields.name,'名称1');
  const next=api.serializeWorkspaceSession(state);
  assert.equal(JSON.parse(next).checksum,hash(canonical(JSON.parse(next).state)));
  await inspectWorkspaceHistorySession(next);
});

test('resetting fragment ownership frees the old budget and never substitutes an old object',async()=>{
  const {historyTextCache}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const pass=historyTextCache(70),a={},b={};
  let count=0;
  const run=target=>pass(encode=>encode(target,()=>String(++count)));
  assert.equal(run(a),'1');
  assert.equal(run(a),'1');
  pass.clear();
  assert.equal(run(b),'2');
  assert.equal(run(b),'2');
  pass.clear();
  assert.equal(run(a),'3');
});

test('a compact store starts with the same checked v2 bytes and rejects a forged initial document',async()=>{
  const {inspectCurrentHistoryForCreate}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const input={...fixture,extension:JSON.parse('{"z":["\\ud800","水"],"__proto__":{"kept":true},"12":2,"a":1}')};
  const a=createWorkspaceHistoryApi(),plain=await a.startWorkspaceSession('initial',input);
  const store=createInMemoryWorkspaceHistoryStore();store.compactHistory=true;
  const b=createWorkspaceHistoryApi(store);
  const copy=structuredClone(input);
  const started=b.startWorkspaceSession('initial',copy);
  copy.extension.z.length=0;
  const compact=await started,text=b.serializeWorkspaceSession(compact),envelope=JSON.parse(text);
  assert.equal(text,a.serializeWorkspaceSession(plain));
  assert.equal(envelope.version,2);
  assert.equal(envelope.checksum,hash(canonical(envelope.state)));
  assert.equal(JSON.stringify(compact.workspace),JSON.stringify(input));
  assert.equal((await inspectCurrentHistoryForCreate(text)).revision,0);
  assert.equal((await inspectCurrentHistoryForCreate(JSON.stringify(envelope,null,2))).revision,0);
  await assert.rejects(inspectCurrentHistoryForCreate(text.replace('"version":2,','"version":2,"version":3,')),/duplicate JSON key/);
  await assert.rejects(inspectCurrentHistoryForCreate(text.replace('水','火')),/checksum/);
  await assert.rejects(inspectCurrentHistoryForCreate(text.replace('"version":2,','"version":3,')),/current history format/);
  await assert.rejects(b.startWorkspaceSession('initial',{...input,id:'another'}),/already exists/);
  assert.equal(JSON.stringify((await b.loadWorkspaceSession('initial')).workspace),JSON.stringify(input));
});

test('canonical stack groups survive complete and partial undo runs, reordering and a new redo branch',async()=>{
  const {rowsPerGroup}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const store=createInMemoryWorkspaceHistoryStore();store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store),workspaceId='stack-group-boundaries';
  let session=await api.startWorkspaceSession(workspaceId,fixture);
  const start=structuredClone(session.workspace),seen=new Set();
  const commit=async action=>{
    const revision=session.revision+1,requestId='request-'+revision;
    const prepared=await api.prepareHistoryAction(session,{workspaceId,requestId,expectedRevision:revision-1,action});
    session=(await api.commitHistoryAction(session,prepared)).session;
    const serialized=api.serializeWorkspaceSession(session),envelope=JSON.parse(serialized);
    // The independent encoder neither consults indexes nor reuses bytes.
    assert.equal(envelope.checksum,hash(canonical(envelope.state)));
    assert.equal(envelope.state.revision,revision);
    assert.equal(envelope.state.receipts.length,revision);
    assert.equal(envelope.state.receipts.at(-1).requestId,requestId);
    assert.equal(envelope.version,3);
    seen.add(envelope.checksum);
  };
  const rename=async name=>{
    const value=structuredClone(session.workspace.records[0]);
    value.fields.name=name;
    await commit({kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]});
  };
  // Cross a full group on both stacks and keep a partial prefix when
  // the redo branch is discarded. Recheck every serialized state above.
  for(let i=1;i<=rowsPerGroup+31;i++)await rename('第'+i+'章「𠮷😀」');
  for(let i=0;i<rowsPerGroup;i++)await commit({kind:'undo'});
  assert.equal(session.workspace.records[0].fields.name,'第31章「𠮷😀」');
  for(let i=0;i<2;i++)await commit({kind:'redo'});
  await rename('新分支');assert.equal(session.canRedo,false);
  for(let i=0;i<34;i++)await commit({kind:'undo'});
  assert.deepEqual(session.workspace,start);
  assert.equal(seen.size,session.revision);
  await commit({kind:'redo'});assert.equal(session.workspace.records[0].fields.name,'第1章「𠮷😀」');
});

test('fixed-size history groups never retain a token for different rows in the same slots',async()=>{
  const {createHistoryGroupIndex,rowsPerGroup}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const group=createHistoryGroupIndex();
  const rows=Object.freeze(Array.from({length:2*rowsPerGroup+1},(_,n)=>Object.freeze({n})));
  const keys=group(rows);assert.equal(keys.length,2);
  const same=group(Object.freeze(rows.slice(0,-1)));
  assert.equal(keys[0],same[0]);assert.equal(keys[1],same[1]);
  const changed=rows.with(rowsPerGroup,Object.freeze({...rows[rowsPerGroup]}));
  const next=group(Object.freeze(changed));assert.equal(next[0],keys[0]);assert.notEqual(next[1],keys[1]);
  const moved=changed.with(0,changed[1]).with(1,changed[0]);
  const after=group(Object.freeze(moved));assert.notEqual(after[0],next[0]);assert.equal(after[1],next[1]);
});

test('switching the canonical cache allowance preserves fitting groups and releases an oversized generation',async()=>{
  const {historyTextCache}=await import('../../dist/workspace-commands/src/history-text-cache.js');
  const cost=64+2,encode=historyTextCache(cost);
  const a={},b={};
  let calls=0;
  const read=(...keys)=>encode(reuse=>keys.map(key=>reuse(key,item=>{calls++;return item===a?'a':'b';})).join(''));
  assert.equal(read(a),'a');
  encode.resize(2*cost);
  assert.equal(read(a,b),'ab');
  assert.equal(calls,2,'growing the allowance keeps the first row');
  assert.equal(read(b,a),'ba');
  assert.equal(calls,2);
  encode.resize(cost);
  assert.equal(read(b),'b');
  assert.equal(calls,3,'shrinking evicts a generation above the new cap');
  assert.equal(read(b),'b');
  assert.equal(calls,3);
});

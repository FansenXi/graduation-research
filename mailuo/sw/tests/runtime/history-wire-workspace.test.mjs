import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompactWriter} from '../../dist/workspace-commands/src/history-wire.js';

const freeze=value=>{
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);
  }
  return value;
};

// The predecessor is the exact private image from the previous publication.
// The public contract is the complete, ordered JSON string, not the layout of
// the writer's internal reuse tables.
test('compact history preserves JSON bytes across shared and changed workspace fields',()=>{
  const writer=createCompactWriter();
  const shared=freeze({arbitrary:{nested:['中文','\ud800','\\"\n',null,true]},'2':'two','1':'one'});
  const rows=freeze([{id:'a',fields:{title:'甲'}},{id:'b',roles:['source','target','witness']},shared]);
  const unknown=freeze(JSON.parse('{"__proto__":{"extra":"kept"},"unknown":[3,2,1]}'));
  const past=freeze([{action:{kind:'edit'},before:['same'],after:['set',shared]}]);
  const receipts=freeze([{requestId:'a',requestDigest:'00',committedRevision:1}]);
  const variants=[
    {schema:shared,records:rows,relations:freeze([unknown]),extension:'line\n\ud800',other:unknown},
    {schema:shared,records:freeze([rows[0],freeze({id:'b',roles:['source','target','witness','reviewer']}),shared]),relations:freeze([unknown]),extension:'line\n\ud800',other:unknown},
    {schema:shared,records:rows,relations:freeze([unknown,shared]),extension:'line\n\ud800',other:unknown},
    {records:rows,schema:shared,relations:freeze([shared,unknown]),extension:'line\n\ud800',other:unknown},
    {records:freeze([shared,...rows]),schema:shared,relations:freeze([]),other:unknown,newField:'a\\b'},
    {records:rows,schema:shared,relations:freeze([unknown]),other:unknown,newField:'a\\b'}
  ];
  let base={state:{},serialized:''};
  for(const workspace of [...variants,...variants.toReversed()]){
    const owner={};
    const state=freeze({workspaceId:'w',revision:1,workspace:freeze(workspace),past,future:freeze([]),receipts,untrustedRequestIds:freeze([])});
    const envelope=freeze({format:'mailuo-workspace-history-session',version:3,state,checksum:'123'});
    const text=writer(envelope,owner,base);
    assert.equal(text,JSON.stringify(envelope));
    assert.deepEqual(JSON.parse(text).state.workspace,workspace);
    base={state:owner,serialized:text};
  }
  // A modified predecessor string cannot supply cached spans.
  const owner={};
  const envelope=freeze({version:3,state:freeze({workspace:freeze(variants[0]),past,future:freeze([]),receipts})});
  assert.equal(writer(envelope,owner,{...base,serialized:base.serialized+' '}),JSON.stringify(envelope));
});

test('compact history falls back safely when the index budget is exhausted',()=>{
  const writer=createCompactWriter();
  const many=freeze(Array.from({length:9000},(_,i)=>freeze({id:i,unknown:i%2?'\ud800':'汉'})));
  const smaller=freeze(many.slice(0,20));
  let base={state:{},serialized:''};
  for(const workspace of [{many,smaller},{many,smaller:freeze([...smaller.slice(0,10),freeze({id:'changed'}),...smaller.slice(11)])},{many,smaller}]){
    const state=freeze({workspace:freeze(workspace),past:many,future:freeze([]),receipts:smaller});
    const envelope=freeze({version:3,state,checksum:'c'}),owner={};
    const text=writer(envelope,owner,base);
    assert.equal(text,JSON.stringify(envelope));
    base={state:owner,serialized:text};
  }
});

test('workspace spans are not reused when an inherited array serializer changes',()=>{
  const writer=createCompactWriter();
  const shared=freeze({nested:[1,2,3]});
  const workspace=freeze({extension:shared,records:freeze([{id:'a'}])});
  const state=freeze({workspace,past:freeze([]),future:freeze([]),receipts:freeze([])});
  const envelope=freeze({version:3,state,checksum:'x'});
  const owner={};
  const text=writer(envelope,owner,{state:{},serialized:''});
  assert.equal(text,JSON.stringify(envelope));
  Object.defineProperty(Array.prototype,'toJSON',{value(){return 'array override';},configurable:true});
  try{
    const nextOwner={};
    const next=writer(envelope,nextOwner,{state:owner,serialized:text});
    assert.equal(next,JSON.stringify(envelope));
  }finally{delete Array.prototype.toJSON;}
});

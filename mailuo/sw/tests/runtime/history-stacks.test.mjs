import test from 'node:test';
import assert from 'node:assert/strict';
import {transformHistoryStacks} from '../../dist/workspace-commands/src/history-stacks.js';

const display=JSON.parse('{"__proto__":{"allowed":true},"order":[1,2,3],"name":"光学"}');
display.nodes=Array.from({length:700},(_,i)=>({id:'n'+i,name:'名称'+i}));
const workspace={views:[{id:'v',authoredDisplay:display}]};
const setting=value=>({type:'view.setting',key:'authoredDisplay',value});
const intermediate={nodes:display.nodes,...display,name:'草稿'};
const action={kind:'edit',operations:[
  {type:'view.edit',viewId:'v',operations:[setting(intermediate),setting(display)]},
  {type:'view.edit',viewId:'removed',operations:[setting({removed:true})]},
]};
const entry={before:workspace,after:workspace,action,copyHistory:{opaque:'extension'}};
const history={workspace,past:[entry],future:[]};
const throughFile=value=>JSON.parse(JSON.stringify(value));

test('repeated full display settings preserve intermediate payloads, absent views and opaque extensions',()=>{
  const packed=transformHistoryStacks(history,true);
  assert.ok(JSON.stringify(packed.past).length<1000);
  assert.equal(JSON.stringify(transformHistoryStacks(throughFile(packed),false)),JSON.stringify(history));
  const legacy=transformHistoryStacks(history,true,false);
  assert.deepEqual(legacy.past[0].action,action);
  assert.equal(JSON.stringify(transformHistoryStacks(throughFile(legacy),false)),JSON.stringify(history));
  assert.equal(JSON.stringify(transformHistoryStacks(history,true)),JSON.stringify(packed));
});

test('copy-selection snapshots share unchanged state and accept complete copy payloads',()=>{
  const copy={before:workspace,after:workspace,action:{kind:'copy-selection'},copyHistory:{before:workspace,after:workspace}};
  const state={workspace,past:[],future:[copy]};
  const packed=throughFile(transformHistoryStacks(state,true));
  assert.deepEqual(packed.future[0].copyHistory,{before:['same'],after:['same']});
  assert.equal(JSON.stringify(transformHistoryStacks(packed,false)),JSON.stringify(state));
  packed.future[0].copyHistory=copy.copyHistory;
  assert.equal(JSON.stringify(transformHistoryStacks(packed,false)),JSON.stringify(state));
});

test('restored history shares equal update subtrees without normalizing earlier edits or unknown keys',()=>{
  const metadata=JSON.parse('{"__proto__":{"ok":true},"constructor":[{"text":"📚"}]}');
  for(const [kind,table,key] of [['record','records','value'],['source','sources','value'],
    ['relation','relations','value'],['context','contexts','document']]){
    const row={id:'n',revision:7,metadata,fields:{title:'终稿',notes:['甲','乙']}};
    const workspace={views:[],[table]:[{id:'other'},row]};
    const earlier={...row,fields:{...row.fields,title:'初稿'},revision:5};
    const ordered={...row,fields:{notes:row.fields.notes,title:row.fields.title},revision:6};
    const removed={id:'gone',metadata};
    const op=value=>({type:kind+'.upsert',[key]:value});
    const action={kind:'edit',operations:[op(earlier),op(ordered),op(row),op(removed)]};
    const history={workspace,past:[{before:workspace,after:workspace,action}],future:[]};
    const file=throughFile(transformHistoryStacks(history,true));
    const previous=JSON.stringify(file);
    const restored=transformHistoryStacks(file,false);
    const values=restored.past[0].action.operations.map(item=>item[key]),target=restored.workspace[table][1];
    assert.equal(JSON.stringify(restored),JSON.stringify(history));
    assert.equal(JSON.stringify(file),previous);
    assert.equal(values[0].metadata,target.metadata);
    assert.equal(values[0].fields.notes,target.fields.notes);
    assert.notEqual(values[0].fields,target.fields);
    assert.notEqual(values[1].fields,target.fields);
    assert.equal(values[2],target);
    assert.deepEqual(values[3],removed);
    assert.equal(JSON.stringify(transformHistoryStacks(restored,true)),previous);
  }
});

test('standalone packing never reuses a caller-owned result or stale changes to the same inputs',()=>{
  const before={title:'第一版'},after={title:'第二版'};
  const item={before,after,action:{kind:'edit',operations:[]}};
  const state={workspace:after,past:[item],future:[]};
  const packed=transformHistoryStacks(state,true);
  packed.past[0].before=null;
  const restored=()=>transformHistoryStacks(throughFile(transformHistoryStacks(state,true)),false);
  assert.deepEqual(restored(),state);
  before.title='修正的第一版';
  after.title='修正的第二版';
  assert.deepEqual(restored(),state);
  const different={title:'不同视图'};
  state.workspace=different;
  assert.deepEqual(restored(),state);
  different.title='同一个对象，新的内容';
  assert.deepEqual(restored(),state);
});

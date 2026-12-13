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

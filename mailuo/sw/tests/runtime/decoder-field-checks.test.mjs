import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeWorkspaceProjectionV3,decodeWorkspaceV3,validateWorkspaceV3Json} from '../../dist/package-io/src/index.js';

function fixture(){
  const field=(dataType)=>[{id:'ref',dataType}];
  const roles={from:{min:1,max:1},to:{min:1,max:1}};
  return {format:'mailuo-workspace',formatVersion:'0.5.3',id:'example',exchange:{format:'mailuo-exchange',version:1},
    schema:{
      recordTypes:[{id:'entry',version:1,fields:field('string')},{id:'entry',version:2,fields:field('record-reference')}],
      relationTypes:[{id:'jump',version:1,fields:field('string'),roles},{id:'jump',version:2,fields:field('source-reference'),roles}]
    },
    records:[{id:'a',typeId:'entry',schemaVersion:2,fields:{ref:'b'}},{id:'b',typeId:'entry',schemaVersion:2,fields:{}}],
    relations:[{id:'r',typeId:'jump',schemaVersion:2,roles:{from:['a'],to:['b']},fields:{ref:'book'}}],
    sources:[{id:'book',title:'书'}],views:[{id:'view',positions:{}}]};
}
test('display, validation and editor decoders check references against the registered latest field version',async()=>{
  for(const decode of [decodeWorkspaceProjectionV3,validateWorkspaceV3Json,decodeWorkspaceV3]){
    const raw=fixture();
    await decode(JSON.stringify(raw));
    raw.records[0].fields.ref='missing';
    await assert.rejects(decode(JSON.stringify(raw)),/dangling reference/);
    raw.records[0].fields.ref='b';
    raw.sources=[];
    await assert.rejects(decode(JSON.stringify(raw)),/找不到来源 book/);
    raw.sources=fixture().sources;
    raw.schema.relationTypes.reverse();
    await assert.rejects(decode(JSON.stringify(raw)),/version must increase/);
    raw.schema=fixture().schema;
    raw.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{defaults:{shape:'invalid'}}};
    await assert.rejects(decode(JSON.stringify(raw)),/shape/);
  }
});
test('editing one decoded schema or a display view cannot affect subsequent reads',async()=>{
  const text=JSON.stringify(fixture()),display=await decodeWorkspaceProjectionV3(text);
  display.schema.recordTypes[0].fields[0].dataType='string';
  display.views[0].positions.a={x:0,y:0};
  assert.deepEqual(display.raw,fixture());
  const again=await decodeWorkspaceProjectionV3(text);
  assert.equal(again.schema.recordTypes.find(t=>t.id==='entry').fields[0].dataType,'record-reference');
  assert.deepEqual(again.views[0].positions,{});
});

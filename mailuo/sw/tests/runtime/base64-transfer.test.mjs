import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ProjectSession} from '../../dist/project-files/src/index.js';
import {decodeExchangeBytes} from '../../dist/package-io/src/index.js';

const options={validate:async()=>{}};
const bytes=n=>Uint8Array.from({length:n},(_,i)=>(127*i+17)%256);
test('project drafts and exchange bytes use the same exact padded base64 at block boundaries',async()=>{
  for(const length of [0,1,2,3,19,256,49151,49152,49153,65536,98306]){
    const data=bytes(length),text=Buffer.from(data).toString('base64');
    const session=await ProjectSession.open(data,options);
    const draft=await session.exportDraft();
    assert.equal(draft.baselineBase64,text);
    assert.equal(draft.draftBase64,text);
    assert.deepEqual(decodeExchangeBytes(text),data);
    assert.deepEqual((await ProjectSession.recover(draft,options)).read().bytes,data);
  }
});
test('reject noncanonical padding bits, whitespace and invalid alphabet in both readers',async()=>{
  const draft=await (await ProjectSession.open(bytes(1),options)).exportDraft();
  for(const invalid of ['A','AQ','AAA','A===','AA=A','A=AA','====','AQ==AAAA','AQ==    ','\t\n\r AA==',
    'AA\u0000A','-_==','+/Ａ=','AB==','AAB=','////AB==','AABB\n','A💡=',null,42]){
    assert.throws(()=>decodeExchangeBytes(invalid,'input'),/base64: input/);
    await assert.rejects(ProjectSession.recover({...draft,draftBase64:invalid},options),/draft base64/);
  }
  assert.throws(()=>decodeExchangeBytes('AB=='),/non-canonical/);
});
test('large binary attachments survive exchange and recovery without growing the call stack',async()=>{
  const data=new Uint8Array(10*1024*1024).fill(0x8e);
  data[0]=0;
  data[data.length-1]=255;
  const text=Buffer.from(data).toString('base64');
  assert.deepEqual(decodeExchangeBytes(text),data);
  const source=await ProjectSession.open(bytes(9),options);
  await source.setDraft(data,0);
  const record=await source.exportDraft();
  assert.equal(record.draftBase64,text);
  const restored=await ProjectSession.recover(record,options);
  assert.deepEqual(restored.read().bytes,data);
  assert.deepEqual(restored.discard(1).bytes,bytes(9));
});

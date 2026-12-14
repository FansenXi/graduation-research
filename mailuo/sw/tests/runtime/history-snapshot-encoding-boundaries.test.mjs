import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {readFrame,writeFrame} from '../../tools/history-journal.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const sequence=16;
const previous={image:{},chain:[{sequence:15,digest:'0'.repeat(64)}]};
const opaque=JSON.parse('{"10":{"__proto__":{"a":"保留"}},"2":["\\ud800",null],"serialized":null}');

function makeRecord(target,fill){
  const envelope={format:'mailuo-workspace-history-session',version:3,state:{workspace:{payload:''},past:[],future:[],receipts:[],opaque},checksum:'1'.repeat(64)};
  const record={format:'mailuo-node-workspace-history',version:2,sequence,workspaceId:'w',documentId:'d',serialized:'',opaque};
  const size=Buffer.byteLength(JSON.stringify({...record,serialized:envelope}));
  assert.ok(size<target);
  envelope.state.workspace.payload=fill(target-size);
  record.serialized=JSON.stringify(envelope);
  const image={...record,serialized:envelope},bytes=Buffer.from(JSON.stringify(image));
  assert.equal(bytes.length,target);
  return {record,image,bytes};
}
function reference(record,image,bytes){
  const common={format:'mailuo-history-journal',version:1,sequence,sessionDigest:hash(record.serialized)};
  let body={...common,kind:'snapshot',image};
  if(bytes.length>=64*1024&&bytes.length<=4*1024*1024){
    const packed=deflateRawSync(bytes,{level:1});
    if(4*Math.ceil(packed.length/3)+128<bytes.length)
      body={...common,version:2,kind:'snapshot',codec:'deflate-raw',rawLength:bytes.length,data:packed.toString('base64')};
  }
  return Buffer.from(JSON.stringify({...body,checksum:hash(JSON.stringify(body))})+'\n');
}
const repeated=size=>'x'.repeat(size);
const unicode=size=>{
  assert.equal(size%3,0);
  return '汉'.repeat(size/3);
};
const random=size=>{
  let x=0x12345678;const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';let s='';
  for(let i=0;i<size;i++){x^=x<<13;x^=x>>>17;x^=x<<5;s+=chars[(x>>>0)&63];}
  return s;
};

for(const [description,target,fill] of [
  ['below minimum',64*1024-1,repeated],['at minimum',64*1024,repeated],
  ['incompressible image',128*1024,random],['at maximum',4*1024*1024,repeated],
  ['above maximum',4*1024*1024+1,repeated],
  ['UTF-8 expansion past maximum',4*1024*1024+3,size=>unicode(size-size%3)+'x'.repeat(size%3)],
])test(`snapshot encodes exact bytes and reopens at ${description}`,async()=>{
  const {record,image,bytes}=makeRecord(target,fill);
  const frame=writeFrame(record,previous,{digest:hash(record.serialized)});
  assert.deepEqual(frame.bytes,reference(record,image,bytes));
  assert.deepEqual(frame.chain,[{sequence,digest:hash(frame.bytes),size:frame.bytes.length}]);
  const saved=JSON.parse(frame.bytes.toString('utf8'));
  assert.equal(saved.version,['at minimum','at maximum'].includes(description)?2:1);
  if(saved.version===2)assert.deepEqual(inflateRawSync(Buffer.from(saved.data,'base64')),bytes);
  const opened=await readFrame(sequence,async()=>frame.bytes);
  assert.equal(opened.record.serialized,record.serialized);
  assert.deepEqual(opened.record.opaque,opaque);
});

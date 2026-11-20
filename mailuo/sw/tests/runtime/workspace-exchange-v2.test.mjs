import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {encodeZip,decodeZip} from '../../dist/archive-engine/src/index.js';
import {decodeWorkspaceV2,encodePackArchiveV2,decodePackArchiveV2,importPack,importPackArchive} from '../../dist/package-io/src/index.js';

const bytes=(path,contents)=>{const data=Buffer.from(contents);return {path,size:data.length,sha256:createHash('sha256').update(data).digest('hex'),base64:data.toString('base64')};};
const manifest=bytes('manifest.json','{"format":"mailuo-pack"}\n');
const binary=bytes('nested/evidence.bin',Buffer.from([0,1,127,128,255]));
const raw={format:'mailuo-workspace',formatVersion:'0.5.2',id:'synthetic:workspace',
  schema:{recordTypes:[],relationTypes:[],customSchema:{preserved:true}},records:[],relations:[],sources:[],views:[],
  contexts:[],contextVersions:[],extension:{nullValue:null,order:['b','a'],nested:{preserved:true}},
  sourceVersions:[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'甲乙来信'}]}],
  citations:[{id:'citation:1',target:{kind:'record',id:'a'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2}},history:[],status:'unverified'}],
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'directory',directories:['nested','empty'],files:[manifest,binary],manifestSha256:manifest.sha256}}};
const decoded=await decodeWorkspaceV2(JSON.stringify(raw));
assert.deepEqual(decoded.raw,raw);
assert.equal(decoded.editor.snapshot.records.size,0);
assert.equal(decoded.editor.schema.toJSON().customSchema,undefined,'runtime schema is separate from raw schema');
assert.equal(decoded.raw.schema.customSchema.preserved,true);
assert.throws(()=>importPack(raw),/unsupported package/,'existing workspace reader fails closed');
const archive=await encodePackArchiveV2(raw);
assert.throws(()=>importPackArchive(archive),/invalid archive|unsupported/,'existing ZIP1 reader fails closed');
const restored=await decodePackArchiveV2(archive);
assert.deepEqual(restored.raw,raw,'unknown root/schema fields, resource bytes and empty arrays survive ZIP2');
assert.deepEqual(restored.raw.sourceVersions,raw.sourceVersions,'immutable source versions survive ZIP2');
assert.deepEqual(restored.raw.citations,raw.citations,'citations survive ZIP2');
assert.deepEqual(Object.keys(decodeZip(archive)).sort(),['manifest.json','workspace.json']);
assert.equal(restored.raw.exchange.origin.files[1].base64,binary.base64);

for(const [mutate,expected] of [
  [value=>{value.exchange.origin.files[1].sha256='0'.repeat(64);},/checksum mismatch: nested\/evidence\.bin/],
  [value=>{value.exchange.origin.files[1].size++;},/size mismatch: nested\/evidence\.bin/],
  [value=>{value.exchange.origin.files[1].base64='!';},/invalid base64: nested\/evidence\.bin/],
  [value=>{value.exchange.origin.files[1].path='../escape';},/unsafe exchange path/],
  [value=>{value.exchange.origin.directories.push('NESTED');},/colliding exchange path/],
  [value=>{value.exchange.origin.files[0].sha256='0'.repeat(64);},/checksum mismatch: manifest\.json/],
  [value=>{value.exchange.origin.manifestSha256='0'.repeat(64);},/mismatched original manifest/],
]){
  const broken=structuredClone(raw);mutate(broken);
  await assert.rejects(()=>decodeWorkspaceV2(JSON.stringify(broken)),expected);
}
await assert.rejects(()=>decodeWorkspaceV2(JSON.stringify(raw).replace('"id":"synthetic:workspace"','"id":"synthetic:workspace","id":"other"')),/duplicate JSON key/);
await assert.rejects(()=>decodeWorkspaceV2(JSON.stringify(raw).replace('"id":"synthetic:workspace"','"precision":9007199254740993,"id":"synthetic:workspace"')),/number cannot be preserved/);
const invalidCitations=structuredClone(raw);invalidCitations.citations={};
await assert.rejects(()=>decodeWorkspaceV2(JSON.stringify(invalidCitations)),/workspace\.citations must be an array/);
const invalidValue=structuredClone(raw);invalidValue.extra=undefined;
await assert.rejects(()=>encodePackArchiveV2(invalidValue),/not a JSON value/);
const files=decodeZip(archive);
await assert.rejects(()=>decodePackArchiveV2(encodeZip({...files,'unknown.json':'{}'})),/unsupported archive resource: unknown\.json/);
const manifestMismatch=JSON.parse(files['manifest.json']);manifestMismatch.packId='other';
await assert.rejects(()=>decodePackArchiveV2(encodeZip({...files,'manifest.json':JSON.stringify(manifestMismatch)})),/packId does not match/);
console.log('PASS V2 workspace/ZIP raw preservation, independent editor, legacy rejection and resource validation');

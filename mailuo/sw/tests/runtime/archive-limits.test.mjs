import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {encodeZipBytes,decodeZipBytes,encodeZip,decodeZip} from '../../dist/archive-engine/src/index.js';
import {encodeProject,decodeProject,convertWorkspaceToCurrentProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
const dir=process.env.MAILUO_ARCHIVE_EVIDENCE;if(!dir)throw Error('MAILUO_ARCHIVE_EVIDENCE required');await mkdir(dir,{recursive:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
const start=performance.now(),memory=label=>console.log(label,JSON.stringify(process.memoryUsage()),'elapsedMs',Math.round(performance.now()-start));
const fixture=JSON.parse(await readFile('tests/fixtures/authored-view-two-layers.json','utf8'));fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};
const base=await decodeProject(await convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'容量合成项目',sourceName:'input.json'}));
for(const scenario of ['many','large']){
 const doc=structuredClone(base),spec=[];
 if(scenario==='many')for(let i=0;i<2001;i++){const path=`attachments/item-${String(i).padStart(4,'0')}.bin`,bytes=Buffer.from(`synthetic-${i}`);spec.push({path,bytes});}
 else {const bytes=Buffer.alloc(65*1024*1024,0x5a);bytes[0]=0;bytes[bytes.length-1]=255;spec.push({path:'attachments/large.bin',bytes});}
 for(const {path,bytes} of spec){doc.manifest.resources.push({kind:'attachment',path,size:bytes.length,sha256:hash(bytes)});doc.resources.set(path,bytes);}
 const expected=spec.map(({path,bytes})=>({path,size:bytes.length,sha256:hash(bytes)}));await writeFile(`${dir}/${scenario}-resources.json`,JSON.stringify(expected,null,2),{flag:'wx'});
 const encoded=await encodeProject(doc);await writeFile(`${dir}/${scenario}.mlproj`,encoded,{flag:'wx'});memory(`${scenario} encoded ${encoded.length} sha256=${hash(encoded)}`);
 let decoded=await decodeProject(encoded);for(const r of expected){const b=decoded.resources.get(r.path);assert.equal(b?.length,r.size);assert.equal(hash(b),r.sha256);}
 const changed=structuredClone(decoded.workspace);changed.records[0].fields.name='容量编辑';const saved=await encodeProject(await replaceProjectWorkspace(decoded,Buffer.from(JSON.stringify(changed))));decoded=await decodeProject(saved);assert.equal(decoded.workspace.records[0].fields.name,'容量编辑');for(const r of expected){const b=decoded.resources.get(r.path);assert.equal(b?.length,r.size);assert.equal(hash(b),r.sha256);}assert.equal(hash(await readFile(`${dir}/${scenario}.mlproj`)),hash(encoded));memory(`${scenario} saved ${saved.length}`);
}
assert.throws(()=>encodeZipBytes(new Map(Array.from({length:65536},(_,i)=>[`e${i}`,new Uint8Array()]))),/classic ZIP entry count exceeded/);
assert.throws(()=>encodeZipBytes(new Map([['x'.repeat(65536),new Uint8Array()]])),/classic ZIP entry field exceeded/);
const huge=new Uint8Array(64*1024*1024);assert.throws(()=>encodeZipBytes(new Map(Array.from({length:65},(_,i)=>[`e${i}`,huge]))),/classic ZIP directory size or offset exceeded/);
assert.throws(()=>encodeZipBytes(new Map([['../escape',new Uint8Array()]])),/unsafe/);
const z=encodeZipBytes(new Map([['a',Uint8Array.of(1)],['b',Uint8Array.of(2)]]));assert.throws(()=>decodeZipBytes(z,{maxEntries:1}),/budget/);assert.throws(()=>decodeZipBytes(z,{maxBytes:10}),/budget/);
const bad=z.slice();bad[31]^=1;assert.throws(()=>decodeZipBytes(bad),/CRC/);
const dup=z.slice(),d=new DataView(dup.buffer),e=dup.length-22,cd=d.getUint32(e+16,true);const second=cd+47;dup[second+46]=97;const local=d.getUint32(second+42,true);dup[local+30]=97;assert.throws(()=>decodeZipBytes(dup),/duplicate/);
const zip64=new Uint8Array(42),v=new DataView(zip64.buffer);v.setUint32(0,0x07064b50,true);v.setUint32(16,1,true);v.setUint32(20,0x06054b50,true);v.setUint16(28,0xffff,true);v.setUint16(30,0xffff,true);v.setUint32(32,0xffffffff,true);v.setUint32(36,0xffffffff,true);assert.throws(()=>decodeZipBytes(zip64),/ZIP64 archive is not supported/);
const text=Object.fromEntries(Array.from({length:2001},(_,i)=>[`t${i}`,`v${i}`]));assert.equal(Object.keys(decodeZip(encodeZip(text))).length,2001);assert.throws(()=>decodeZip(encodeZip(text),{maxEntries:2000}),/budget/);
const p=await decodeProject(await readFile(`${dir}/many.mlproj`));p.manifest.resources.find(x=>x.kind==='attachment').sha256='0'.repeat(64);const zip=decodeZipBytes(await readFile(`${dir}/many.mlproj`));zip.set('manifest.json',Buffer.from(JSON.stringify(p.manifest)));await assert.rejects(()=>decodeProject(encodeZipBytes(zip)),/checksum mismatch/);
console.log('all archive/project checks passed');memory('end');

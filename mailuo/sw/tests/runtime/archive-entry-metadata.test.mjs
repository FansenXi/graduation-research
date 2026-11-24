import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {encodeZipBytes,decodeZip,decodeZipBytes} from '../../dist/archive-engine/src/index.js';
import {encodePackArchiveV3,decodePackArchiveV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToCurrentProject,decodeProject} from '../../dist/project-files/src/index.js';
const dir=process.env.MAILUO_ARCHIVE_FIX_EVIDENCE;if(!dir)throw Error('evidence directory required');await mkdir(dir,{recursive:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
const fixture=JSON.parse(await readFile('tests/fixtures/authored-view-two-layers.json','utf8'));fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
const normal=Buffer.from(await encodePackArchiveV3(fixture));await writeFile(`${dir}/workspace.zip`,normal);
function variant(source,mode){
 const b=Buffer.from(source),e=b.length-22,cd=b.readUInt32LE(e+16),loc=b.readUInt32LE(cd+42),name=b.readUInt16LE(loc+26),cn=b.readUInt16LE(cd+28),extra=Buffer.from([0xfe,0xca,2,0,7,8]),comment=Buffer.from('合成注释');
 let local=Buffer.from(b.subarray(0,cd)),central=Buffer.from(b.subarray(cd,e));
 if(mode==='local'){const at=loc+30+name;local.writeUInt16LE(extra.length,loc+28);local=Buffer.concat([local.subarray(0,at),extra,local.subarray(at)]);for(let p=0;p<central.length;){let off=central.readUInt32LE(p+42);if(off>loc)central.writeUInt32LE(off+extra.length,p+42);p+=46+central.readUInt16LE(p+28)+central.readUInt16LE(p+30)+central.readUInt16LE(p+32);}}
 if(mode==='central'){central.writeUInt16LE(extra.length,30);const at=46+cn;central=Buffer.concat([central.subarray(0,at),extra,central.subarray(at)]);}
 if(mode==='comment'){central.writeUInt16LE(comment.length,32);const at=46+cn;central=Buffer.concat([central.subarray(0,at),comment,central.subarray(at)]);}
 const end=Buffer.from(b.subarray(e));end.writeUInt32LE(central.length,12);end.writeUInt32LE(local.length,16);return Buffer.concat([local,central,end]);
}
for(const mode of ['local','central','comment']){const bytes=variant(normal,mode);await writeFile(`${dir}/${mode}.zip`,bytes);assert.deepEqual((await decodePackArchiveV3(bytes)).raw,fixture);assert.deepEqual(decodeZip(bytes),decodeZip(normal));assert.throws(()=>decodeZipBytes(bytes),/unsupported|invalid/);const project=await decodeProject(await convertWorkspaceToCurrentProject(bytes,{name:mode,sourceName:mode+'.zip'}));assert.deepEqual(project.workspace,fixture);assert.deepEqual(Buffer.from(project.resources.get('original/input')),bytes);console.log(mode,hash(bytes));}
const orig=decodeZip(normal),badLocal=variant(normal,'local'),badLocalLength=Buffer.from(badLocal);badLocalLength.writeUInt16LE(65535,28);assert.throws(()=>decodeZip(badLocalLength));
const badLocalTlv=Buffer.from(badLocal);badLocalTlv.writeUInt16LE(65535,30+badLocalTlv.readUInt16LE(26)+2);assert.throws(()=>decodeZip(badLocalTlv),/extra/);
const badCentral=variant(normal,'central'),e=badCentral.length-22,cd=badCentral.readUInt32LE(e+16),badCentralLength=Buffer.from(badCentral);badCentralLength.writeUInt16LE(65535,cd+30);assert.throws(()=>decodeZip(badCentralLength));
const badComment=variant(normal,'comment'),bc=badComment.readUInt32LE(badComment.length-6);badComment.writeUInt16LE(65535,bc+32);assert.throws(()=>decodeZip(badComment));
const z64=Buffer.from(badCentral),firstExtra=cd+46+z64.readUInt16LE(cd+28);z64.writeUInt16LE(1,firstExtra);assert.throws(()=>decodeZip(z64),/ZIP64/);
const crc=Buffer.from(normal),nl=crc.readUInt16LE(26);crc[30+nl]^=1;assert.throws(()=>decodeZip(crc),/CRC/);
const z=Buffer.from(encodeZipBytes(new Map([['a',Uint8Array.of(1)],['b',Uint8Array.of(2)]]))),ze=z.length-22,zc=z.readUInt32LE(ze+16),second=zc+47;
const dup=Buffer.from(z);dup[second+46]=97;dup[dup.readUInt32LE(second+42)+30]=97;assert.throws(()=>decodeZip(dup),/duplicate/);
const overlap=Buffer.from(z);overlap.writeUInt32LE(0,second+42);assert.throws(()=>decodeZip(overlap));
const traversal=Buffer.from(encodeZipBytes(new Map([['ab/c',Uint8Array.of(1)]])));const tc=traversal.readUInt32LE(traversal.length-6);traversal.write('../x',30);traversal.write('../x',tc+46);assert.throws(()=>decodeZip(traversal),/unsafe/);
assert.throws(()=>decodeZip(normal,{maxEntries:1}),/budget/);assert.throws(()=>decodeZip(normal,{maxBytes:10}),/budget/);
for(const [name,data] of [['bad-length.zip',badLocalLength],['bad-extra.zip',badLocalTlv],['bad-central.zip',badCentralLength],['bad-comment.zip',badComment],['bad-crc.zip',crc],['bad-duplicate.zip',dup],['bad-overlap.zip',overlap],['bad-traversal.zip',traversal]])await writeFile(`${dir}/${name}`,data);
console.log('PASS independent bounds, extra fields, path, duplicate, overlap, CRC, ZIP64 and budgets',hash(normal),Object.keys(orig).length);

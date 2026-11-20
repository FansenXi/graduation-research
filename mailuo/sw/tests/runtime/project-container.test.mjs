import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodeZipBytes,decodeZipBytes} from '../../dist/archive-engine/src/index.js';
import {decodePackArchiveV2,encodePackArchiveV2,exportPackArchive,importPackArchive} from '../../dist/package-io/src/index.js';
import {encodeProject,decodeProject,previewProject,replaceProjectWorkspace,convertWorkspaceToProject,validateProjectForWrite,createEmptyProject} from '../../dist/project-files/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),encoder=new TextEncoder();
const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const workspace={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
  sourceVersions:[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'1',text:'原文'}]}],
  citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'1'},status:'unverified'}],
  extraWorkspace:{keep:[null,'扩展']}};
const workspaceBytes=encoder.encode(JSON.stringify(workspace));
const attachment=Uint8Array.of(0,255,128,13,10,42),extra=Uint8Array.of(0,254,65);
const snapshot=new Uint8Array(await readFile(join(root,'tests/runtime/fixtures/named-snapshot-gui.json')));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const resource=(kind,path,bytes,details={})=>({kind,path,size:bytes.length,sha256:hash(bytes),...details});
const manifest={format:'mailuo-project',formatVersion:1,projectId:'fixture:authored-layers',name:'两层研究',
  summary:'合成项目',tags:['证据'],defaultViewId:'view:layers',unknownMetadata:{keep:[0,null]},
  resources:[resource('workspace','workspace.json',workspaceBytes,{futureField:'preserve'}),
    resource('attachment','attachments/原件.bin',attachment),resource('vendor-data','extensions/x.bin',extra,{required:false,metadata:{keep:true}}),
    resource('snapshot','snapshots/001.json',snapshot,{required:false})]};
const resources=new Map([['workspace.json',workspaceBytes],['attachments/原件.bin',attachment],['extensions/x.bin',extra],['snapshots/001.json',snapshot]]);
// The original fixture was created and imported by the browser recovery code.
// This validator independently checks the exact browser-exported bytes.
const verifySnapshot=async(bytes,descriptor)=>{assert.equal(descriptor.path,'snapshots/001.json');assert.equal(hash(bytes),hash(snapshot));};

const emptyBytes=await createEmptyProject('空白项目'),firstEmpty=await decodeProject(emptyBytes);
const secondEmpty=await decodeProject(await createEmptyProject('空白项目'));
assert.match(firstEmpty.manifest.projectId,/^project:/);assert.notEqual(firstEmpty.manifest.projectId,secondEmpty.manifest.projectId);
assert.equal(firstEmpty.manifest.projectId,firstEmpty.workspace.id);
assert.deepEqual(firstEmpty.workspace.records,[]);assert.deepEqual(firstEmpty.workspace.relations,[]);
assert.deepEqual(firstEmpty.workspace.views,[]);assert.deepEqual(firstEmpty.workspace.schema,{recordTypes:[],relationTypes:[]});
assert.throws(()=>importPackArchive(emptyBytes),/invalid archive/);
await assert.rejects(()=>decodePackArchiveV2(emptyBytes),/unsupported V2 archive manifest/);

await assert.rejects(()=>encodeProject({manifest,resources}),/snapshot.*validator/i);
const archive=await encodeProject({manifest,resources},{verifySnapshot});
const preview=await previewProject(archive);
assert.equal(preview.manifest.name,'两层研究');assert.equal(preview.resourcesVerified,false);
const opened=await decodeProject(archive,{verifySnapshot});
assert.deepEqual(opened.manifest,manifest);assert.deepEqual(opened.workspace,workspace);
assert.deepEqual(opened.resources.get('attachments/原件.bin'),attachment);
assert.deepEqual(opened.resources.get('extensions/x.bin'),extra);
assert.deepEqual(opened.resources.get('snapshots/001.json'),snapshot);
assert.deepEqual(opened.originalBytes,archive);
assert.throws(()=>importPackArchive(archive));
await assert.rejects(()=>decodePackArchiveV2(archive));
const beforeWithoutValidator=await decodeProject(archive);
assert.deepEqual(beforeWithoutValidator.unverifiedResources,['snapshots/001.json']);
await assert.rejects(()=>encodeProject(beforeWithoutValidator),/snapshot.*validator/i);
await assert.rejects(()=>validateProjectForWrite(archive),/snapshot.*validator/i);
assert.deepEqual((await validateProjectForWrite(archive,{verifySnapshot})).workspace,workspace);

const changed=structuredClone(workspace);changed.records[0].fields.name='项目中的修改';
const updated=await replaceProjectWorkspace(opened,encoder.encode(JSON.stringify(changed)));
const saved=await encodeProject(updated,{verifySnapshot}),restored=await decodeProject(saved,{verifySnapshot});
assert.equal(restored.workspace.records[0].fields.name,'项目中的修改');
for(const path of ['attachments/原件.bin','extensions/x.bin','snapshots/001.json'])assert.deepEqual(restored.resources.get(path),resources.get(path),path);
assert.deepEqual(restored.manifest.unknownMetadata,manifest.unknownMetadata);
assert.equal(restored.manifest.resources[0].futureField,'preserve');
assert.deepEqual(restored.workspace.views,workspace.views);assert.deepEqual(restored.workspace.relations,workspace.relations);
assert.deepEqual(restored.workspace.citations,workspace.citations);
assert.deepEqual(opened.originalBytes,archive,'editing a project never mutates its original file bytes');

const bad=(fn)=>{const copy=structuredClone(manifest);fn(copy);return copy;};
for(const [corrupt,error] of [
  [bad(m=>m.resources[1].sha256='0'.repeat(64)),/checksum mismatch.*attachments/],
  [bad(m=>m.resources[1].size++),/size mismatch.*attachments/],
  [bad(m=>m.resources[1].path='../escape'),/unsafe/],
  [bad(m=>m.resources[1].path='attachments/CON.txt'),/unsafe/],
  [bad(m=>m.resources[2].path='ATTACHMENTS/原件.bin'),/collid|duplicate/],
  [bad(m=>m.resources[2].required=true),/unsupported required resource/],
  [bad(m=>m.requiredCapabilities=['future-feature']),/unsupported required capability/],
  [bad(m=>m.projectId='other'),/projectId.*workspace/],
  [bad(m=>m.defaultViewId='missing'),/defaultViewId/],
  [bad(m=>m.formatVersion=2),/unsupported project format version/],
]) await assert.rejects(()=>encodeProject({manifest:corrupt,resources},{verifySnapshot}),error);
const rawEntries=decodeZipBytes(archive),undeclared=new Map(rawEntries);undeclared.set('unknown.bin',Uint8Array.of(1));
await assert.rejects(()=>decodeProject(encodeZipBytes(undeclared),{verifySnapshot}),/undeclared.*unknown.bin/);
const damaged=new Map(rawEntries);damaged.set('attachments/原件.bin',Uint8Array.of(0,1,2));
await assert.rejects(()=>decodeProject(encodeZipBytes(damaged),{verifySnapshot}),/size mismatch.*attachments/);
const corruptedZip=archive.slice(),localOffset=Buffer.from(corruptedZip).indexOf(Buffer.from(attachment));
assert.ok(localOffset>0);corruptedZip[localOffset]^=1;
await assert.rejects(()=>decodeProject(corruptedZip,{verifySnapshot}),/CRC mismatch/);
const multiDisk=archive.slice();new DataView(multiDisk.buffer,multiDisk.byteOffset,multiDisk.byteLength).setUint16(multiDisk.length-18,1,true);
await assert.rejects(()=>decodeProject(multiDisk,{verifySnapshot}),/unsupported zip layout/);
const malformedManifest=new Map(rawEntries);
malformedManifest.set('manifest.json',encoder.encode(JSON.stringify(manifest).replace('"projectId":"fixture:authored-layers"','"projectId":"fixture:authored-layers","projectId":"other"')));
await assert.rejects(()=>decodeProject(encodeZipBytes(malformedManifest),{verifySnapshot}),/duplicate JSON key/);
const futureProject=new Map(rawEntries),futureManifest=structuredClone(manifest);futureManifest.formatVersion=2;
futureProject.set('manifest.json',encoder.encode(JSON.stringify(futureManifest)));
const futureBytes=encodeZipBytes(futureProject),untouchedFuture=futureBytes.slice();
await assert.rejects(()=>decodeProject(futureBytes,{verifySnapshot}),/unsupported project format version/);
assert.deepEqual(futureBytes,untouchedFuture);
const malformedRequired=new Map(rawEntries),requiredManifest=structuredClone(manifest);requiredManifest.requiredCapabilities=['future-feature'];
malformedRequired.set('manifest.json',encoder.encode(JSON.stringify(requiredManifest)));
await assert.rejects(()=>decodeProject(encodeZipBytes(malformedRequired),{verifySnapshot}),/unsupported required capability/);
const invalidLocal=archive.slice();new DataView(invalidLocal.buffer,invalidLocal.byteOffset,invalidLocal.byteLength).setUint16(8,8,true);
await assert.rejects(()=>decodeProject(invalidLocal,{verifySnapshot}),/invalid zip local entry/);

// Explicit old inputs become new project containers; the original input bytes
// are separately embedded and can be extracted without reconstructing them.
const legacyBytes=encoder.encode(JSON.stringify({...fixture,exchange:{legacy:'preserve'}}));
const converted=await convertWorkspaceToProject(legacyBytes,{name:'旧 JSON',sourceName:'old.json'});
const oldProject=await decodeProject(converted);
assert.equal(oldProject.workspace.formatVersion,'0.5.2');assert.equal(oldProject.workspace.records[0].id,'person:a');
assert.deepEqual(oldProject.workspace.exchange.displacedRoot,{exchange:{legacy:'preserve'}});
const original=oldProject.manifest.resources.find(item=>item.kind==='original');
assert.deepEqual(oldProject.resources.get(original.path),legacyBytes);
const oldZip=exportPackArchive(fixture),convertedZip=await convertWorkspaceToProject(oldZip,{name:'旧 ZIP',sourceName:'old.zip'});
const zipProject=await decodeProject(convertedZip);
const oldZipEntry=zipProject.manifest.resources.find(item=>item.kind==='original');
assert.deepEqual(zipProject.resources.get(oldZipEntry.path),oldZip);
assert.deepEqual(zipProject.workspace.relations,fixture.relations);assert.deepEqual(zipProject.workspace.sources,fixture.sources);
const v2Zip=await encodePackArchiveV2(workspace),v2Project=await decodeProject(await convertWorkspaceToProject(v2Zip,{name:'V2',sourceName:'v2.zip'}));
assert.deepEqual(v2Project.workspace,workspace);
assert.deepEqual(v2Project.resources.get(v2Project.manifest.resources.find(item=>item.kind==='original').path),v2Zip);
const v2Json=await decodeProject(await convertWorkspaceToProject(workspaceBytes,{name:'V2 JSON',sourceName:'v2.json'}));
assert.deepEqual(v2Json.workspace,workspace);assert.deepEqual(v2Json.resources.get('original/input'),workspaceBytes);
console.log('PASS versioned project manifest, binary resources, snapshots and explicit old input preservation');

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,exportPackArchive} from '../../dist/package-io/src/index.js';
import {decodeZipBytes,encodeZipBytes} from '../../dist/archive-engine/src/index.js';
import {convertWorkspaceToProject,convertWorkspaceToCurrentProject,decodeProject,encodeProject,migrateProjectToCurrent} from '../../dist/project-files/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

test('migrate workspace and project copies into current V3 while retaining every original byte',async()=>{
  const legacy={...fixture,unknownRoot:{nested:['原样']},exchange:{legacy:'不要覆盖'}};
  const input=Buffer.from(JSON.stringify(legacy,null,2)),before=Buffer.from(input);
  const current=await decodeProject(await convertWorkspaceToCurrentProject(input,{name:'旧工作区',sourceName:'旧.json'}));
  assert.equal(current.workspace.formatVersion,'0.5.3');
  assert.deepEqual(current.workspace.unknownRoot,legacy.unknownRoot);
  assert.deepEqual(current.workspace.exchange.displacedRoot,{exchange:legacy.exchange});
  assert.deepEqual(Buffer.from(current.resources.get('original/input')),input);
  assert.deepEqual(input,before);
  await assert.rejects(decodeWorkspaceV2(JSON.stringify(current.workspace)),/unsupported V2/);

  const oldProject=await decodeProject(await convertWorkspaceToProject(input,{name:'旧项目',sourceName:'旧.json'}));
  const attachment=Uint8Array.of(0,255,128,13,10),opaque=Uint8Array.of(0,254,42);
  for(const [kind,path,bytes] of [['attachment','attachments/证据.bin',attachment],['vendor-data','vendor/未知.bin',opaque]]){
    oldProject.manifest.resources.push({kind,path,size:bytes.length,sha256:hash(bytes),keep:{flag:true}});
    oldProject.resources.set(path,bytes);
  }
  oldProject.manifest.vendorManifest={keep:['a',2]};
  const original=await encodeProject(oldProject),snapshot=Uint8Array.from(original);
  const migratedBytes=await migrateProjectToCurrent(original,{sourceName:'旧项目.mlproj'});
  const migrated=await decodeProject(migratedBytes);
  assert.equal(migrated.workspace.formatVersion,'0.5.3');
  assert.deepEqual(migrated.workspace.unknownRoot,legacy.unknownRoot);
  assert.deepEqual(migrated.manifest.vendorManifest,oldProject.manifest.vendorManifest);
  assert.deepEqual(Buffer.from(migrated.resources.get('original/input')),input);
  assert.deepEqual(migrated.resources.get('attachments/证据.bin'),attachment);
  assert.deepEqual(migrated.resources.get('vendor/未知.bin'),opaque);
  const projectSource=migrated.manifest.resources.find(item=>item.kind==='original'&&item.sourceName==='旧项目.mlproj');
  assert.ok(projectSource);assert.deepEqual(migrated.resources.get(projectSource.path),original);
  assert.deepEqual(original,snapshot);
  assert.deepEqual(await migrateProjectToCurrent(original,{sourceName:'旧项目.mlproj'}),migratedBytes);
});

test('unverified snapshot or colliding V3 field blocks migration without modifying source',async()=>{
  const legacy={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  const project=await decodeProject(await convertWorkspaceToProject(Buffer.from(JSON.stringify(legacy)),{name:'项目',sourceName:'旧.json'}));
  const snapshot=await readFile(new URL('./fixtures/named-snapshot-gui.json',import.meta.url));
  project.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshot.length,sha256:hash(snapshot)});
  project.resources.set('snapshots/named.json',snapshot);
  const bytes=await encodeProject(project,{verifySnapshot:async()=>{}}),before=Uint8Array.from(bytes);
  await assert.rejects(migrateProjectToCurrent(bytes,{sourceName:'旧.mlproj'}),/snapshot|快照/i);
  assert.deepEqual(bytes,before);
  const occupied=structuredClone(legacy);occupied.relations[0].mailuoRelationCompletion={vendor:'旧数据'};
  const raw=Buffer.from(JSON.stringify(occupied)),rawBefore=Buffer.from(raw);
  await assert.rejects(convertWorkspaceToCurrentProject(raw,{name:'旧工作区',sourceName:'旧.json'}),/occupied/);
  assert.deepEqual(raw,rawBefore);
  const entries=decodeZipBytes(exportPackArchive(fixture)),manifest=JSON.parse(new TextDecoder().decode(entries.get('manifest.json')));
  manifest.unknownRequiredSemantics={mustUnderstand:true};entries.set('manifest.json',new TextEncoder().encode(JSON.stringify(manifest)));
  const zip=encodeZipBytes(entries),zipBefore=Uint8Array.from(zip);
  await assert.rejects(convertWorkspaceToCurrentProject(zip,{name:'旧压缩包',sourceName:'旧.zip'}),/manifest field cannot be safely migrated/);
  assert.deepEqual(zip,zipBefore);
});

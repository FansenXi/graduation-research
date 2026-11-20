import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,realpath,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as io from '../../dist/package-io/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),enc=new TextEncoder();
const env=['MAILUO_OLD_8B_SW','MAILUO_OLD_2BA_SW','MAILUO_OLD_V3_SW'];
const oldAvailable=env.every(key=>process.env[key]);
const realCases=['MAILUO_REAL_CASE_CLOCK','MAILUO_REAL_CASE_GREEK'];
const realAvailable=realCases.every(key=>process.env[key]);
async function cleanup(temp){
  const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());
  assert.ok(basename(actual).startsWith('mailuo-depth-compat-'));
  await rm(actual,{recursive:true,force:true});
}
const oldImport=(root,path)=>import(pathToFileURL(join(root,'dist',path,'src','index.js')).href);

test('actual older readers reject final V3, while internal V3 reader demonstrates its known flat-depth limitation',{skip:!oldAvailable},async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-depth-compat-'));
  try{
    const legacy={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
    const v3=await io.migrateWorkspaceV2ToV3(legacy);
    v3.views[0].authoredDisplay.layers[1].mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
    const bytes=enc.encode(JSON.stringify(v3)),source=join(temp,'v3-copy.workspace.json');
    await writeFile(source,bytes,{flag:'wx'});const before=hash(await readFile(source));
    const archive=await io.encodePackArchiveV3(v3);
    for(const key of env.slice(0,2)){
      const old=await oldImport(process.env[key],'package-io');
      assert.throws(()=>old.importPack(v3),/unsupported/i);
      await assert.rejects(old.decodeWorkspaceV2(JSON.stringify(v3)),/unsupported/i);
      await assert.rejects(old.decodePackArchiveV2(archive),/unsupported|missing/i);
      // These were internal builds: they accepted the old version and ignored its opaque field.
      const oldData=structuredClone(legacy);oldData.views[0].authoredDisplay.layers[1].mailuoLayerDepth=v3.views[0].authoredDisplay.layers[1].mailuoLayerDepth;
      const decoded=await old.decodeWorkspaceV2(JSON.stringify(oldData));
      const spatial=await oldImport(process.env[key],'spatial-engine');
      const prepared=await spatial.prepareAuthoredSpatial({view:decoded.raw.views[0],snapshot:decoded.editor.snapshot});
      assert.deepEqual(spatial.composePreparedAuthoredSpatial(prepared).projection.layers.map(item=>item.depth),[0,0],key);
    }
    const internal=await oldImport(process.env.MAILUO_OLD_V3_SW,'package-io');
    const decoded=await internal.decodeWorkspaceV3(JSON.stringify(v3));
    const spatial=await oldImport(process.env.MAILUO_OLD_V3_SW,'spatial-engine');
    const prepared=await spatial.prepareAuthoredSpatial({view:decoded.raw.views[0],snapshot:decoded.editor.snapshot});
    assert.deepEqual(spatial.composePreparedAuthoredSpatial(prepared).projection.layers.map(item=>item.depth),[0,0]);
    const current=await io.decodeWorkspaceV3(JSON.stringify(v3));
    const projected=await prepareAuthoredSpatial({view:current.raw.views[0],snapshot:current.editor.snapshot});
    assert.deepEqual(composePreparedAuthoredSpatial(projected,{useAuthoredLayerDepth:true}).projection.layers.map(item=>item.depth),[0,-8]);
    assert.equal(hash(await readFile(source)),before);
  }finally{await cleanup(temp);}
});

test('actual 0.5.1 case files migrate only in project copies, preserving original bytes and unknown data',{skip:!realAvailable},async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-depth-compat-'));
  try{
    for(const key of realCases){
      const source=process.env[key],original=await readFile(source),before=hash(original),raw=JSON.parse(original);
      assert.equal(raw.formatVersion,'0.5.1');
      const staged=join(temp,`${key}.json`);await writeFile(staged,original,{flag:'wx'});
      const imported=await decodeProject(await convertWorkspaceToProject(await readFile(staged),{name:key,sourceName:'case.json'}));
      assert.deepEqual(Buffer.from(imported.resources.get('original/input')),original);
      const migrated=await io.migrateWorkspaceV2ToV3(imported.workspace);
      assert.deepEqual(migrated.views,raw.views);assert.deepEqual(migrated.records,raw.records);
      assert.deepEqual(migrated.relations,raw.relations);assert.deepEqual(migrated.sources,raw.sources);
      const archive=await io.encodePackArchiveV3(migrated);
      assert.deepEqual((await io.decodePackArchiveV3(archive)).raw,migrated);
      const output=join(temp,`${key}.mlproj`);
      await writeFile(output,await encodeProject(await replaceProjectWorkspace(imported,enc.encode(JSON.stringify(migrated)))),{flag:'wx'});
      const reopened=await decodeProject(await readFile(output));
      assert.deepEqual(reopened.workspace,migrated);assert.deepEqual(Buffer.from(reopened.resources.get('original/input')),original);
      assert.equal(hash(await readFile(source)),before);assert.equal(hash(await readFile(staged)),before);
    }
  }finally{await cleanup(temp);}
});

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPackBundle,ShardedPackReader} from '../../dist/data-engine/src/index.js';
import {parseResearchContextDocuments} from '../../dist/context-engine/src/index.js';
import {prepareContextCommit,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

// Load the complete checked-in seed through the same checksum and index checks as the application.
const seed=new URL('../../domain-packs/history-seed/',import.meta.url);
const loader={text:path=>readFile(new URL(path,seed),'utf8')};
const bundle=await loadPackBundle(loader);
const reader=new ShardedPackReader(bundle.manifest,loader);
const [records,relations,sources]=await Promise.all([reader.getRecords(),reader.getRelations(),reader.getSources()]);
const contexts=structuredClone(bundle.contextDocuments);
const targetIndex=contexts.findIndex(document=>document.context.id==='context:timekeeping');
assert.ok(targetIndex>=0);
const target=contexts[targetIndex];
const other=contexts.find(document=>document.context.id!==target.context.id);
assert.ok(other);
const base={format:'mailuo-workspace',formatVersion:'0.5.1',id:'context-fixture',
  schema:bundle.schema,records,relations,sources,views:[bundle.view,{id:'other-view',positions:{},custom:null}],
  contexts,contextVersions:[structuredClone(other)],organization:{version:1,lineages:[]},extension:{value:null,items:[]}};
const original=structuredClone(base);
const newRecord={...structuredClone(records[0]),id:'fixture:new-record'};
const next=structuredClone(target);
next.context.version=target.context.version+1;
next.context.updatedAt='2026-11-19T00:00:00Z';
next.context.focusRecordIds.push(newRecord.id);
next.context.provenance=[...(next.context.provenance??[]),{kind:'editorial',note:'仅用于测试的专题变更'}];
next.context.revisionHistory.push({revision:next.context.version,author:'test',at:next.context.updatedAt,summary:'测试编排',ops:1});
next.extension={custom:'preserved',empty:[],value:null};
const graphOp={type:'record.upsert',expectedRevision:0,value:newRecord};
const viewOp={type:'view.edit',viewId:base.views[0].id,operations:[{type:'position.set',id:newRecord.id,x:45,y:60}]};
const contextOp={type:'context.upsert',document:next,expectedVersion:target.context.version};
const batch=[contextOp,viewOp,graphOp];
const refs={recordIds:new Set([...records.map(record=>record.id),newRecord.id]),
  relationIds:new Set(relations.map(relation=>relation.id)),sourceIds:new Set(sources.map(source=>source.id))};
const proposed=contexts.map(document=>document.context.id===target.context.id?next:document);
const parsedUnchanged=parseResearchContextDocuments(contexts,refs);
const normalizedNoop=prepareContextCommit(parsedUnchanged,contexts,base.contextVersions,refs);
assert.deepEqual(normalizedNoop.contextVersions,base.contextVersions,
  'parser-added undefined properties do not create version conflicts or unrelated archives');
const gui=prepareContextCommit(proposed,contexts,base.contextVersions,refs);
assert.deepEqual(gui.contexts,proposed);
assert.deepEqual(gui.contextVersions,[other,target,next]);
assert.deepEqual(base,original,'context preparation does not modify input');
assert.deepEqual(gui.contexts.filter(document=>document.context.id!==target.context.id),
  contexts.filter(document=>document.context.id!==target.context.id));

// The panel's undo/redo swaps complete sets; archived snapshots remain available in both directions.
const undone=prepareContextCommit(contexts,gui.contexts,gui.contextVersions,refs);
assert.deepEqual(undone.contexts,contexts);
assert.deepEqual(undone.contextVersions,gui.contextVersions);
const redone=prepareContextCommit(gui.contexts,undone.contexts,undone.contextVersions,refs);
assert.deepEqual(redone,gui);
const withoutTarget=contexts.filter(document=>document.context.id!==target.context.id);
const removed=prepareContextCommit(withoutTarget,contexts,base.contextVersions,refs);
assert.deepEqual(removed.contextVersions,[other,target]);
const restored=prepareContextCommit(contexts,removed.contexts,removed.contextVersions,refs);
assert.deepEqual(restored.contexts,contexts);
assert.deepEqual(restored.contextVersions,[other,target]);

const conflict=structuredClone(target);
conflict.context.label+='冲突';
assert.throws(()=>prepareContextCommit(contexts,contexts,[conflict],refs),/conflicting context version/);
for(const changed of [null,[]]){
  const distinct=structuredClone(target);distinct.extension=changed;
  assert.throws(()=>prepareContextCommit(contexts,contexts,[distinct],refs),/conflicting context version/,
    'missing, null and empty arrays remain distinct');
}
const duplicate=[structuredClone(other),structuredClone(other)];
assert.deepEqual(prepareContextCommit(contexts,contexts,duplicate,refs).contextVersions,duplicate,
  'unrelated existing archives keep their order and contents');
const historical=structuredClone(other);
historical.context.version+=20;
historical.context.focusRecordIds=['historical:missing'];
assert.deepEqual(prepareContextCommit(contexts,contexts,[historical],refs).contextVersions,[historical],
  'old versions are structurally checked without requiring current graph references');

const prepared=prepareWorkspaceBatch(base,batch);
assert.deepEqual(base,original);
assert.deepEqual(prepared.changes.map(({kind,id})=>[kind,id]),[
  ['record',newRecord.id],['view',base.views[0].id],['context',target.context.id],
]);
const change=prepared.changes.find(item=>item.kind==='context');
assert.deepEqual(change.before,{present:true,value:target});
assert.deepEqual(change.after,{present:true,value:next});
assert.deepEqual(change.versionsAdded,[target,next]);
assert.deepEqual(prepared.workspace.contexts,gui.contexts);
assert.deepEqual(prepared.workspace.contextVersions,gui.contextVersions);
assert.deepEqual(prepared.workspace.contexts.filter(document=>document.context.id!==target.context.id),
  contexts.filter(document=>document.context.id!==target.context.id));
assert.deepEqual(prepared.workspace.schema,base.schema);
assert.deepEqual(prepared.workspace.relations,base.relations);
assert.deepEqual(prepared.workspace.sources,base.sources);
assert.deepEqual(prepared.workspace.views[1],base.views[1]);
assert.deepEqual(prepared.workspace.organization,base.organization);
assert.deepEqual(prepared.workspace.extension,base.extension);
assert.deepEqual(prepared.workspace.contexts[targetIndex].claims,target.claims);
assert.deepEqual(prepared.workspace.contexts[targetIndex].context.provenance,next.context.provenance);
assert.deepEqual(prepared.workspace.contexts[targetIndex].context.revisionHistory,next.context.revisionHistory);
assert.deepEqual(prepared.workspace.contexts[targetIndex].extension,next.extension);
assert.deepEqual(prepared.workspace.views[0].positions[newRecord.id],{x:45,y:60});

const noop=prepareWorkspaceBatch(base,[{type:'context.upsert',document:target,expectedVersion:target.context.version}]);
assert.deepEqual(noop.changes,[]);
assert.deepEqual(noop.workspace,base);
assert.throws(()=>prepareWorkspaceBatch(base,[{...contextOp,expectedVersion:target.context.version+1}]),/stale context version/);
const sameVersion=structuredClone(target);sameVersion.context.label+='冲突';
assert.throws(()=>prepareWorkspaceBatch(base,[{type:'context.upsert',document:sameVersion,expectedVersion:target.context.version}]),/conflicting context version/);
const archivedConflict=structuredClone(next);archivedConflict.context.label+='冲突';
assert.throws(()=>prepareWorkspaceBatch({...base,contextVersions:[other,archivedConflict]},batch),/conflicting context version/);

const nextAgain=structuredClone(next);
nextAgain.context.version++;
nextAgain.context.label+='后续';
nextAgain.context.revisionHistory.push({revision:nextAgain.context.version,author:'test',at:next.context.updatedAt,summary:'第二次编辑',ops:1});
const sequential=prepareWorkspaceBatch(base,[contextOp,{type:'context.upsert',document:nextAgain,expectedVersion:next.context.version},graphOp]);
assert.deepEqual(sequential.workspace.contextVersions,[other,target,next,nextAgain]);
assert.deepEqual(sequential.changes.find(item=>item.kind==='context').versionsAdded,[target,next,nextAgain]);
const revert=prepareWorkspaceBatch(prepared.workspace,[{type:'context.upsert',document:target,expectedVersion:next.context.version}]);
assert.deepEqual(revert.workspace.contexts[targetIndex],target);
assert.deepEqual(revert.workspace.contextVersions,prepared.workspace.contextVersions);
assert.deepEqual(revert.changes[0].versionsAdded,[]);

const addedDocument={format:'mailuo-research-context',formatVersion:'0.1',context:{
  id:'fixture:context',typeId:'research.context',label:'测试专题',focusRecordIds:[],
  macroAnchorIds:[records[0].id,records[1].id],status:'draft',author:'test',version:1,
  createdAt:'2026-11-19T00:00:00Z',updatedAt:'2026-11-19T00:00:00Z',revisionHistory:[],
},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]};
const added=prepareWorkspaceBatch(base,[{type:'context.upsert',document:addedDocument,expectedVersion:0}]);
assert.deepEqual(added.changes[0].before,{present:false});
assert.deepEqual(added.workspace.contexts,[...contexts,addedDocument]);
assert.deepEqual(added.workspace.contextVersions,[other,addedDocument]);
for(const ids of [[],[records[0].id],[records[0].id,records[1].id]]){
  const candidate=structuredClone(addedDocument);candidate.context.macroAnchorIds=ids;
  const result=prepareWorkspaceBatch(base,[{type:'context.upsert',document:candidate,expectedVersion:0}]);
  assert.deepEqual(result.workspace.contexts.at(-1).context.macroAnchorIds,ids);
  assert.deepEqual(result.workspace.records,base.records);
  assert.deepEqual(result.workspace.relations,base.relations);
  assert.deepEqual(result.workspace.sources,base.sources);
}
const missingAnchor=structuredClone(addedDocument);missingAnchor.context.macroAnchorIds=['fixture:missing'];
assert.throws(()=>prepareWorkspaceBatch(base,[{type:'context.upsert',document:missingAnchor,expectedVersion:0}]),/missing record/);
const noContexts=structuredClone(base);
delete noContexts.contexts;delete noContexts.contextVersions;
const first=prepareWorkspaceBatch(noContexts,[{type:'context.upsert',document:addedDocument,expectedVersion:0}]);
assert.deepEqual(first.workspace.contexts,[addedDocument]);
assert.deepEqual(first.workspace.contextVersions,[addedDocument]);
assert.deepEqual(first.workspace.views,base.views);
const withoutExpected=prepareWorkspaceBatch(base,[{type:'context.upsert',document:next},graphOp]);
assert.deepEqual(withoutExpected.workspace.contexts[targetIndex],next);
const inactive={...base,contexts:withoutTarget,contextVersions:[other,target]};
const reactivated=prepareWorkspaceBatch(inactive,[{type:'context.upsert',document:target,expectedVersion:0}]);
assert.deepEqual(reactivated.workspace.contexts.at(-1),target);
assert.deepEqual(reactivated.workspace.contextVersions,[other,target]);
assert.throws(()=>prepareWorkspaceBatch(base,[{type:'context.upsert',document:target,expectedVersion:0}]),/stale context version/);
assert.throws(()=>prepareWorkspaceBatch(base,[{type:'context.upsert',document:next,expectedVersion:null}]),/expectedVersion/);
assert.throws(()=>prepareWorkspaceBatch(base,[{...contextOp,unexpected:true}]),/unexpected is not supported/);

const missing=structuredClone(next);
missing.context.focusRecordIds.push('fixture:missing');
const badBatch=[{...contextOp,document:missing},viewOp,graphOp];
assert.throws(()=>prepareWorkspaceBatch(base,badBatch),/references missing record fixture:missing/);
assert.deepEqual(base,original,'mixed validation failure leaves the source untouched');

const workdir=fileURLToPath(new URL('../..',import.meta.url));
const command=join(workdir,'tools','workspace-edit.mjs');
const tempBase=await realpath(tmpdir());
const temp=await mkdtemp(join(tempBase,'mailuo-context-commands-'));
const safeTemp=await realpath(temp);
assert.equal(dirname(safeTemp),tempBase);
assert.ok(basename(safeTemp).startsWith('mailuo-context-commands-'));
const baseFile=join(temp,'base.json'),opsFile=join(temp,'ops.json'),badFile=join(temp,'bad.json'),outFile=join(temp,'result.json');
const staleFile=join(temp,'stale.json'),conflictFile=join(temp,'conflict.json');
const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
try{
  await writeFile(baseFile,JSON.stringify(base,null,2),'utf8');
  await writeFile(opsFile,JSON.stringify(batch),'utf8');
  await writeFile(badFile,JSON.stringify(badBatch),'utf8');
  await writeFile(staleFile,JSON.stringify([{...contextOp,expectedVersion:target.context.version+1},viewOp,graphOp]),'utf8');
  await writeFile(conflictFile,JSON.stringify([{type:'context.upsert',document:sameVersion,expectedVersion:target.context.version},viewOp,graphOp]),'utf8');
  const beforeBytes=await readFile(baseFile,'utf8'),beforeNames=await readdir(temp);
  const preview=cli('preview','--workspace',baseFile,'--operations',opsFile);
  assert.equal(preview.status,0,preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:prepared.changes});
  assert.deepEqual(await readdir(temp),beforeNames);
  const apply=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout).changes,prepared.changes);
  assert.deepEqual(JSON.parse(await readFile(outFile,'utf8')),prepared.workspace);
  const outputBytes=await readFile(outFile,'utf8');
  const collision=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.notEqual(collision.status,0);
  assert.equal(await readFile(outFile,'utf8'),outputBytes);
  const badOutput=join(temp,'failed.json');
  const invalid=cli('apply','--workspace',baseFile,'--operations',badFile,'--output',badOutput);
  assert.notEqual(invalid.status,0);
  assert.match(invalid.stderr,/references missing record fixture:missing/);
  assert.equal((await readdir(temp)).includes('failed.json'),false);
  for(const [file,output,reason] of [
    [staleFile,'stale-output.json',/stale context version/],
    [conflictFile,'conflict-output.json',/conflicting context version/],
  ]){
    const rejected=cli('apply','--workspace',baseFile,'--operations',file,'--output',join(temp,output));
    assert.notEqual(rejected.status,0);
    assert.match(rejected.stderr,reason);
    assert.equal((await readdir(temp)).includes(output),false);
  }
  assert.equal((await readdir(temp)).some(name=>name.endsWith('.tmp')),false);
  assert.equal(await readFile(baseFile,'utf8'),beforeBytes);
}finally{
  for(const entry of await readdir(safeTemp)){
    const file=resolve(safeTemp,entry);
    assert.ok(file.startsWith(safeTemp+sep));
    await unlink(file);
  }
  await rmdir(safeTemp);
}
console.log('PASS seeded context commit, version preservation, mixed rollback and CLI');
